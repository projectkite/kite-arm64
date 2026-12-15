import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as Cleanup from "./cleanup/CleanupTagger.ts";
import { mai } from "./mai.ts";
import * as Store from "./SpeechModelStore.ts";
import * as Speech from "./SpeechService.ts";

const layer = Speech.layer.pipe(
  Layer.provide(
    Layer.succeed(Store.SpeechModelStore, {
      installedPath: () => Effect.undefined,
      download: () => Effect.die("unexpected download"),
      link: () => Effect.succeed([]),
      remove: () => Effect.void,
      isReady: () => Effect.succeed(false),
      linkedFrom: () => Effect.undefined,
    }),
  ),
  Layer.provide(
    Layer.succeed(Cleanup.SpeechCleanupTagger, {
      clean: () => Effect.undefined,
      release: Effect.void,
    }),
  ),
  Layer.provide(ServerSettings.layerTest({})),
  Layer.provide(NodeServices.layer),
);

it.effect.each([false, true])("MAI is selectable only with host opt-in (%s)", (configured) =>
  Effect.gen(function* () {
    vi.stubEnv("MAI_WORKER_FILE", configured ? "/fixture/worker.js" : undefined);
    try {
      yield* Effect.gen(function* () {
        const service = yield* Speech.SpeechService;
        const models = (yield* service.models(true)).models;
        expect(models.some((model) => model.id === mai.id)).toBe(configured);
        expect(yield* Effect.isSuccess(service.selectModel(mai.id))).toBe(configured);
      }).pipe(Effect.provide(layer));
    } finally {
      vi.unstubAllEnvs();
    }
  }),
);
