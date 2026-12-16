// Opt in with LOQUI_CATALOG_FIXTURES=/absolute/path node --test test/native/localCatalog.test.js.
// This reads only explicitly supplied fixtures. It never downloads weights or
// records audio. See docs/DEVELOPMENT.md for the layout and measurement scope.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const registry = require("../../src/models/modelRegistryData.json");

const fixtures = process.env.LOQUI_CATALOG_FIXTURES;
const options = { skip: !fixtures && "requires local catalog fixtures" };

async function measure(t, name, run) {
  const start = performance.now();
  const result = await run();
  t.diagnostic(`${name} • ${Math.round(performance.now() - start)} ms`);
  return result;
}

for (const id of [
  "qwen3.5-2b-q4_k_m",
  "muesli-2b-v12-q4_k_m",
  "lfm2.5-2.6b-q4_k_m",
  "gemma-4-12b-it-qat-q4_0",
]) {
  test(`${id} preserves names, numbers and negation in local cleanup`, options, async (t) => {
    const { ModelManager } = require("../../src/helpers/modelManagerBridge");
    const { sha256File } = require("../../src/helpers/downloadUtils");
    const manager = new ModelManager();
    manager.modelsDir = path.resolve(fixtures);
    manager._initialized = true; // Bypass Electron profile discovery.
    t.after(() => manager.serverManager.stop());
    const { model } = manager.findModelById(id);
    assert.equal(await sha256File(path.join(manager.modelsDir, model.fileName)), model.sha256);
    const cleanup = (text) =>
      manager.runInference(
        id,
        `<transcript>\n${text}\n</transcript>\n\nOutput only the cleaned transcript.`,
        {
          inferenceScope: "dictationCleanup",
          language: "en-US",
          temperature: 0,
          maxTokens: 512,
          disableThinking: true,
          requireCompleteOutput: true,
          systemPrompt:
            "Clean up dictation. Remove fillers, apply corrections and add punctuation. Preserve names, numbers and meaning. Return only the cleaned transcript.",
        }
      );
    const cold = await measure(t, "Startup and first completion", () =>
      cleanup("um please ask Maya not to send invoice 472 until Friday")
    );
    assert.match(cold, /Maya.*(?:not|n't).*472.*Friday/i);
    const corrected = await measure(t, "Warm self-correction", () =>
      cleanup("meet at three no wait four on Tuesday")
    );
    assert.match(corrected, /Tuesday/i);
    t.diagnostic(
      `Self-correction preserved only the final time: ${/four|4/i.test(corrected) && !/three|3/i.test(corrected)}`
    );
    const command = await measure(t, "Warm quoted command", () =>
      cleanup("the sign says delete all the files")
    );
    assert.match(command, /sign.*delete.*files/i);
    if (id.startsWith("gemma-4-12b")) {
      const summary = await measure(t, "Warm meeting summary", () =>
        manager.runInference(
          id,
          "Maya will update the draft on Tuesday. We agreed to move the launch to July 14. Ravi will run QA on Friday.",
          {
            systemPrompt: "Summarize the decision and action items, including owners and dates.",
            temperature: 0,
            disableThinking: true,
            requireCompleteOutput: true,
          }
        )
      );
      for (const fact of ["Maya", "Tuesday", "14", "Ravi", "Friday"])
        assert.ok(summary.includes(fact), fact);
    }
  });
}

const original = "cohere-transcribe-03-2026";
for (const id of [
  "turbo-q5_0",
  "parakeet-ultra-0.6b",
  "qwen3-asr-0.6b",
  "cohere-transcribe-2-nano",
  original,
]) {
  test(`${id} decodes the same English speech sample twice`, options, async (t) => {
    const { pcm16ToFloat32 } = require("../../src/utils/audioUtils");
    const { resolveModelLanguage } = require("../../src/helpers/parakeetModelInfo");
    const root = path.resolve(fixtures);
    const audio = fs.readFileSync(
      path.join(root, registry.parakeetModels[original].extractDir, "test_wavs", "en.wav")
    );
    // This pinned WAV has a canonical 44-byte header and mono 16 kHz PCM16.
    assert.equal(audio.readUInt32LE(24), 16000);
    assert.equal(audio.toString("ascii", 36, 40), "data");
    const samples = Buffer.from(pcm16ToFloat32(audio.subarray(44)).buffer);
    const whisper = registry.whisperModels[id];
    const Server = whisper
      ? require("../../src/helpers/whisperServer")
      : require("../../src/helpers/parakeetWsServer");
    const server = new Server();
    t.after(() => server.stop());
    await measure(t, "Startup", () =>
      whisper
        ? server.start(path.join(root, whisper.fileName))
        : server.start(
            id,
            path.join(root, registry.parakeetModels[id].extractDir),
            "offline",
            resolveModelLanguage(id, "auto")
          )
    );
    for (const label of ["First transcription", "Repeat transcription"]) {
      const { text } = await measure(t, label, () =>
        whisper ? server.transcribe(audio, { language: "en" }) : server.transcribe(samples, 16000)
      );
      assert.equal(
        text
          .toLowerCase()
          .replace(/[^a-z ]/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
        "ask not what your country can do for you ask what you can do for your country"
      );
    }
  });
}
