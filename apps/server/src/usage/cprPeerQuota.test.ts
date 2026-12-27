import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerConfigStreamEvent, type ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import {
  collectLimitAccounts,
  collectLimitNotices,
  collectLimitPools,
} from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";
import { cprPeerToAccounts } from "./cprPeerQuota.ts";

const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);

it.effect("pools CPR peer-link quota accounts in a dedicated CPR pool separate from Codex", () => {
  const payload = {
    object: "cpr.peer" as const,
    schema_version: 3,
    observed_at: "2024-01-14T21:13:21.410810858+00:00",
    quota: {
      accounts: [
        {
          id: "constructor",
          observed_at: "2024-01-14T20:39:38.171713+00:00",
          windows: [
            {
              key: "codex:18000s",
              limit_id: "codex",
              role: "primary",
              window_seconds: 18000,
              used_percent: 30,
              reset_at: "2024-01-15T00:00:38+00:00",
            },
            {
              key: "codex:604800s",
              limit_id: "codex",
              role: "secondary",
              window_seconds: 604800,
              used_percent: 40,
              reset_at: "2024-01-19T22:30:48+00:00",
            },
          ],
        },
        {
          id: "acct-a",
          observed_at: "2024-01-14T20:38:04.181344+00:00",
          windows: [
            {
              key: "codex:18000s",
              limit_id: "codex",
              role: "primary",
              window_seconds: 18000,
              used_percent: 10,
              reset_at: "2024-01-15T00:55:15+00:00",
            },
            {
              key: "codex:604800s",
              limit_id: "codex",
              role: "secondary",
              window_seconds: 604800,
              used_percent: 20,
              reset_at: "2024-01-19T22:22:36+00:00",
            },
            {
              key: "other:18000s",
              limit_id: "gpt-other",
              role: "primary",
              window_seconds: 18000,
              used_percent: 99,
            },
          ],
        },
      ],
    },
  };
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      expect(url.href).toBe("https://example.invalid/quota");
      expect(request.headers.authorization).toBe("Bearer cpr-key");
      return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(payload)));
    }),
  );
  return Effect.gen(function* () {
    const mapped = cprPeerToAccounts(payload, "2024-01-14T21:14:00.000Z", "CPR", {
      "acct-a": "Example",
    });
    expect(mapped.map((account) => account.id)).toEqual(["Example", "CPR 2"]);

    const sources = yield* UsageLimitSources.make;
    yield* sources.refresh;
    const snapshots = yield* sources.current;
    const [snapshot] = snapshots;
    expect(snapshot?.kind).toBe("cliproxy");
    expect(snapshot?.quotaAccounts).toBeUndefined();
    expect(snapshot?.accounts).toHaveLength(2);
    expect(snapshot?.accounts.map((account) => account.id)).toEqual(["CPR 1", "CPR 2"]);
    expect(snapshot?.accounts.map((account) => account.driver)).toEqual(["CPR", "CPR"]);
    expect(snapshot?.accounts[0]?.usageLimits.windows).toEqual([
      {
        id: "session",
        kind: "session",
        label: "Session",
        usedPercent: 10,
        windowDurationMins: 300,
        resetsAt: "2024-01-15T00:55:15.000Z",
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 20,
        windowDurationMins: 10080,
        resetsAt: "2024-01-19T22:22:36.000Z",
      },
    ]);
    expect(() =>
      encodeConfigEvent({
        version: 1,
        type: "usageLimitSourcesUpdated",
        payload: { sources: snapshots },
      }),
    ).not.toThrow();

    const codexProvider = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      usageLimits: {
        checkedAt: "2024-01-14T21:13:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 5,
            windowDurationMins: 300,
            resetsAt: "2024-01-15T01:00:00.000Z",
          },
        ],
      },
    } as unknown as ServerProvider;
    const presentations = new Map([
      [
        EnvironmentId.make("env-local"),
        {
          entry: { target: { label: "Local" } },
          serverConfig: { providers: [codexProvider], usageLimitSources: snapshots },
        },
      ],
    ]);
    expect(collectLimitNotices(presentations as Parameters<typeof collectLimitNotices>[0])).toEqual(
      [],
    );
    const pooled = collectLimitPools(
      collectLimitAccounts(presentations as Parameters<typeof collectLimitAccounts>[0]),
      Date.parse("2024-01-14T21:14:00.000Z"),
    );
    expect(pooled.map((pool) => pool.driver)).toEqual(["codex", "CPR"]);
    const cprPool = pooled.find((pool) => pool.driver === "CPR");
    expect(cprPool?.accounts).toHaveLength(2);
    expect(
      cprPool?.windows.map((window) => [window.kind, window.usedPercent, window.members.length]),
    ).toEqual([
      ["session", 20, 2],
      ["weekly", 30, 2],
    ]);
  }).pipe(
    Effect.provide([
      Layer.succeed(SecretResolver.SecretResolver, {
        label: (provider) => Effect.succeed(provider),
        read: (references) => Effect.succeed(references.map(() => undefined)),
        invalidate: () => Effect.void,
      }),
      BackgroundPolicy.layer.pipe(
        Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
        Layer.provideMerge(
          ServerSettings.layerTest({
            usageLimitSources: {
              [UsageLimitSourceId.make("cpr")]: {
                kind: "http",
                url: "https://example.invalid/quota",
                label: "CPR",
                managementKey: "cpr-key",
                enabled: true,
              },
            },
          }),
        ),
      ),
      Layer.succeed(HttpClient.HttpClient, client),
      NodeCrypto.layer,
    ]),
  );
});
