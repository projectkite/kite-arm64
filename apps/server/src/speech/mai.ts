import * as NodeURL from "node:url";
import type { SpeechModel } from "./model.ts";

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
export type SelectedModel = SpeechModel | typeof mai;
export const isMai = (model: SelectedModel): model is typeof mai => model === mai;
