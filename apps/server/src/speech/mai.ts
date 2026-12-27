import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import type { ModelFile, SpeechModelStore } from "./SpeechModelStore.ts";

export const maiWorkerUrl = () => {
  const file = process.env.MAI_WORKER_FILE;
  return file?.startsWith("/") ? NodeURL.pathToFileURL(file).href : undefined;
};

export const mai = {
  id: "azure/mai-transcribe-2.5",
  name: "Azure MAI-Transcribe-2.5 (cloud)",
  description: "Sends audio and vocabulary to Microsoft Azure during dictation.",
  languages:
    "ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh".split(
      " ",
    ),
  supportsStreaming: false,
  supportsLanguageDetection: true,
  supportsTranslation: false,
  recommended: false,
  size: 0,
  accuracy: 0,
  speed: 0,
} as const;
export const isMai = (model: ModelFile | typeof mai): model is typeof mai => model === mai;

// A host-provided model has no local model file to install or link.
export const withMai = (store: SpeechModelStore["Service"]) => ({
  ...store,
  isReady: (model: ModelFile | typeof mai) =>
    isMai(model) ? Effect.succeed(true) : store.isReady(model),
  installedPath: (model: ModelFile | typeof mai) =>
    isMai(model) ? Effect.succeed(model.id) : store.installedPath(model),
});
