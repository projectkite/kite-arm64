// oxlint-disable-next-line effecttsgo/node-builtin-import -- optional host-local label map read synchronously outside Effect
import * as NodeFS from "node:fs";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  type ServerProviderUsageWindow,
  type UsageLimitSourceAccount,
} from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  codexRateLimitsToLimits,
  type CodexRateLimitSnapshot,
} from "../provider/codexUsageLimits.ts";

const CprPeerQuotaWindow = Schema.Struct({
  key: Schema.String,
  limit_id: Schema.optional(Schema.NullOr(Schema.String)),
  role: Schema.optional(Schema.NullOr(Schema.String)),
  window_seconds: Schema.optional(Schema.NullOr(Schema.Number)),
  used_percent: Schema.optional(Schema.NullOr(Schema.Number)),
  reset_at: Schema.optional(Schema.NullOr(Schema.String)),
  limit_reached: Schema.optional(Schema.Boolean),
});

const CprPeerQuotaAccount = Schema.Struct({
  id: Schema.String,
  observed_at: Schema.optional(Schema.NullOr(Schema.String)),
  windows: Schema.Array(CprPeerQuotaWindow),
});

export const CprPeerQuotaResponse = Schema.Struct({
  object: Schema.Literal("cpr.peer"),
  observed_at: Schema.optional(Schema.NullOr(Schema.String)),
  quota: Schema.Struct({
    accounts: Schema.optional(Schema.Array(CprPeerQuotaAccount)),
  }),
});

export type CprPeerQuotaResponseValue = typeof CprPeerQuotaResponse.Type;
type CprPeerQuotaWindowValue = typeof CprPeerQuotaWindow.Type;

const CPR_DRIVER = ProviderDriverKind.make("CPR");
const decodeAccountLabels = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

function readAccountLabels(): Readonly<Record<string, string>> {
  const filePath = process.env.CPR_ACCOUNT_LABELS_FILE?.trim();
  if (!filePath) return {};
  try {
    const parsed = decodeAccountLabels(NodeFS.readFileSync(filePath, "utf8"));
    return Option.isSome(parsed) ? parsed.value : {};
  } catch {
    return {};
  }
}

function normalizeIsoTimestamp(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  const dt = DateTime.make(ms);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
}

function parseEpochSeconds(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : undefined;
}

function cprWindowToCodex(
  window: CprPeerQuotaWindowValue | undefined,
): CodexRateLimitSnapshot["primary"] {
  if (!window) return null;
  const usedPercent =
    typeof window.used_percent === "number" && Number.isFinite(window.used_percent)
      ? window.used_percent
      : window.limit_reached
        ? 100
        : undefined;
  if (usedPercent === undefined) return null;
  const resetsAt = parseEpochSeconds(window.reset_at);
  const windowDurationMins =
    typeof window.window_seconds === "number" &&
    Number.isFinite(window.window_seconds) &&
    window.window_seconds > 0
      ? Math.round(window.window_seconds / 60)
      : undefined;
  return {
    usedPercent,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  };
}

/** Custom drivers pool by kind + id, so normalize window ids to kind to keep rows unified. */
function normalizeWindowIds(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  const byKind = new Map<ServerProviderUsageWindow["kind"], ServerProviderUsageWindow>();
  for (const window of windows) {
    if (!byKind.has(window.kind)) {
      byKind.set(window.kind, { ...window, id: window.kind });
    }
  }
  return [...byKind.values()];
}

export function cprPeerToAccounts(
  payload: CprPeerQuotaResponseValue,
  fallbackCheckedAt: string,
  labelPrefix: string,
  accountLabels: Readonly<Record<string, string>> = readAccountLabels(),
): ReadonlyArray<UsageLimitSourceAccount> {
  const payloadObservedAt = normalizeIsoTimestamp(payload.observed_at);
  const prefix = labelPrefix.trim() || "CPR";
  const labels = accountLabels;
  const usedIds = new Set<string>();
  const sortedAccounts = [...(payload.quota.accounts ?? [])]
    .filter((account) => account.id.trim().length > 0)
    .sort((left, right) => left.id.trim().localeCompare(right.id.trim()));
  const accounts: UsageLimitSourceAccount[] = [];
  for (const account of sortedAccounts) {
    const mainWindows = account.windows.filter(
      (window) =>
        (!window.limit_id || window.limit_id === "codex") &&
        ((typeof window.used_percent === "number" && Number.isFinite(window.used_percent)) ||
          window.limit_reached === true),
    );
    const primary =
      mainWindows.find((window) => window.role === "primary") ??
      mainWindows.find(
        (window) =>
          !window.role &&
          typeof window.window_seconds === "number" &&
          window.window_seconds < 7 * 24 * 60 * 60,
      );
    const secondary =
      mainWindows.find((window) => window.role === "secondary") ??
      mainWindows.find(
        (window) =>
          !window.role &&
          typeof window.window_seconds === "number" &&
          window.window_seconds >= 7 * 24 * 60 * 60,
      );
    const checkedAt =
      normalizeIsoTimestamp(account.observed_at) ?? payloadObservedAt ?? fallbackCheckedAt;
    const rawLimits = codexRateLimitsToLimits({
      snapshot: {
        primary: cprWindowToCodex(primary) ?? null,
        secondary: cprWindowToCodex(secondary) ?? null,
      },
      checkedAt,
    });
    const hash = account.id.trim();
    const mapped = Object.hasOwn(labels, hash) ? labels[hash]?.trim() : undefined;
    const baseId = mapped && mapped.length > 0 ? mapped : `${prefix} ${accounts.length + 1}`;
    let id = baseId;
    for (let suffix = 2; usedIds.has(id); suffix += 1) {
      id = `${baseId} (${suffix})`;
    }
    usedIds.add(id);
    accounts.push({
      id,
      driver: CPR_DRIVER,
      usageLimits: {
        ...rawLimits,
        windows: normalizeWindowIds(rawLimits.windows),
      },
    });
  }
  return accounts;
}
