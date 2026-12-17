// Exercise the packaged server's external model interface without a network or credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

export const TranscribeModel = {
  async load() {
    return {
      backend: "cpu",
      capabilities: { supportsStreaming: true, supportsTranslate: false, languages: [] },
      supports: (feature) => feature === "long_form",
      createSession() {
        return {
          dispose() {},
          run: (pcm) => ({ text: String(pcm.length) }),
          stream() {
            let samples = 0;
            return {
              text: { full: "" },
              feed(pcm) {
                samples += pcm.length;
                return { committedChanged: false, tentativeChanged: false };
              },
              finalize() {
                this.text.full = String(samples);
              },
              reset() {},
            };
          },
        };
      },
    };
  },
};

if (import.meta.main) {
  const child = spawn(process.argv[2], ["__speech-worker", "model"], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    serialization: "advanced",
    timeout: 30000,
  });
  const exited = once(child, "exit").then(([code, signal]) => ({
    error: `Speech worker exited early (${signal ?? code})`,
  }));
  async function send(kind, fields = {}) {
    const reply = once(child, "message").then(([message]) => message);
    child.send({ kind, ...fields });
    const message = await Promise.race([reply, exited]);
    assert.ok(message.ok, message.error);
    assert.equal(message.type, "t3-speech-reply");
    return message;
  }

  try {
    const loaded = await send("load", {
      moduleUrl: import.meta.url,
      path: "external/fixture",
      acceleration: "cpu",
      nThreads: 1,
    });
    assert.ok(loaded.supportsStreaming);
    const options = { language: "en" };
    const pcm = new Float32Array(16000 * 301).fill(0.1);
    assert.equal((await send("transcribe", { pcm, options })).text, String(pcm.length));
    await send("begin", { options });
    await send("feed", { pcm: pcm.subarray(0, 16000) });
    await send("feed", { pcm: pcm.subarray(0, 16000) });
    assert.equal((await send("finish")).text, "32000");
  } finally {
    child.kill();
    await exited;
  }
}
