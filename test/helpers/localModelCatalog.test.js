const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const registry = require("../../src/models/modelRegistryData.json");
const { muesliCleanup } = require("../../src/helpers/muesliCleanup");
const {
  getModelArgs,
  getRequiredModelFiles,
  resolveModelLanguage,
  getSherpaModelType,
} = require("../../src/helpers/parakeetModelInfo");
const texts = registry.localProviders.flatMap((provider) => provider.models);

test("every built-in text, draft and speech download has exact bytes and a digest", () => {
  const sha = /^[a-f0-9]{64}$/;
  const revision = /^[a-f0-9]{40}$/;
  for (const m of texts) {
    assert.match(m.revision, revision, m.id);
    assert.match(m.sha256, sha, m.id);
    assert.ok(Number.isSafeInteger(m.sizeBytes) && m.sizeBytes > 1e6);
    if (m.draftFileName) {
      assert.match(m.draftRevision, revision, m.id);
      assert.match(m.draftSha256, sha, m.id);
    }
  }
  for (const m of Object.values({ ...registry.whisperModels, ...registry.parakeetModels })) {
    assert.ok(Number.isSafeInteger(m.expectedSizeBytes) && m.expectedSizeBytes > 1e6);
    assert.match(m.sha256, sha, m.name);
    if (m.downloadUrl.includes("huggingface.co/"))
      assert.match(m.downloadUrl, /\/resolve\/[a-f0-9]{40}\//);
  }
});

test("recommendations respect task, explicit language and memory without losing installed choices", async () => {
  const { availableForTask, recommendLocalModels } =
    await import("../../src/utils/localRecommendations.ts");
  const { toLocalProviders } = await import("../../src/utils/localProviders.ts");
  const entries = toLocalProviders(registry.localProviders).flatMap((p) => p.models);
  const m = entries.find((m) => m.id.startsWith("muesli-"));
  for (const task of ["chat", "voiceAssistant", "translation", "noteFormatting", ""])
    assert.equal(availableForTask(m, task, "en-US"), false);
  for (const lang of ["fr", "auto", ""])
    assert.equal(availableForTask(m, "dictationCleanup", lang), false);
  assert.equal(availableForTask(m, "dictationCleanup", "en-GB"), true);
  const pick = (task, ram, kind, selected = "") =>
    recommendLocalModels(
      entries.filter((model) => availableForTask(model, task, "en")),
      task,
      { totalMemoryBytes: ram * 2 ** 30, gpu: { kind } },
      selected
    ).map((m) => m.id);
  const compact = pick("dictationCleanup", 6, "unknown");
  assert.match(compact[0], /lfm2.5-1.2b/);
  assert.ok(compact.includes(m.id));
  const selected = "mistral-nemo-12b-instruct-q4_k_m";
  const editing = pick("noteFormatting", 32, "apple-silicon", selected);
  assert.match(editing[0], /qwen3.5-9b/);
  assert.ok(editing.includes(selected));
  assert.ok(editing.includes("gemma-4-12b-it-qat-q4_0"));
  assert.match(pick("chat", 32, "unknown")[0], /qwen3.5-4b/);
  assert.ok(!pick("chat", 6, "unknown").includes("gemma-4-12b-it-qat-q4_0"));
});

test("Muesli uses one raw turn only for English cleanup and refuses invalid output", async () => {
  const { wrapCleanupTranscript } = await import("../../src/config/prompts/index.ts");
  const input = wrapCleanupTranscript("um send 472");
  for (const [task, lang] of [
    ["chat", "en"],
    ["dictationCleanup", "de"],
    ["dictationCleanup", "auto"],
  ])
    assert.throws(() => muesliCleanup(input, task, lang));
  assert.throws(() => muesliCleanup("hello", "dictationCleanup", "en"));
  const adapter = muesliCleanup(input, "dictationCleanup", "en-US");
  assert.match(adapter.rawPrompt, /^<\|im_start\|>user\n/);
  assert.match(
    adapter.rawPrompt,
    /\n\num send 472<\|im_end\|>\n<\|im_start\|>assistant\n<think>\n\n<\/think>\n\n$/
  );
  assert.doesNotMatch(adapter.rawPrompt, /<transcript>|<\|im_start\|>system/);
  assert.throws(() => adapter.validate(" "));
  assert.throws(() => adapter.validate("x".repeat(100)));
  adapter.validate("Send 472.");
});

test("sherpa launch arguments match the extracted packages and preserve legacy language behavior", () => {
  const qwen = "qwen3-asr-0.6b";
  const nano = "cohere-transcribe-2-nano";
  const old = "cohere-transcribe-03-2026";
  const dir = path.resolve("speech");
  const args = getModelArgs(qwen, dir, null);
  assert.ok(args.includes(`--qwen3-asr-tokenizer=${path.join(dir, "tokenizer")}`));
  assert.ok(!args.some((arg) => arg.startsWith("--tokens=")));
  assert.ok(getRequiredModelFiles(qwen).includes("tokenizer/merges.txt"));
  assert.equal(resolveModelLanguage(old, "auto"), "en");
  assert.equal(resolveModelLanguage(nano, "auto"), null);
  assert.equal(resolveModelLanguage(nano, "ja-JP"), "ja");
  assert.ok(getRequiredModelFiles(old).includes("encoder.int8.onnx.data"));
  assert.ok(!getRequiredModelFiles(nano).includes("encoder.int8.onnx.data"));
  assert.ok(getModelArgs(nano, dir, null).some((a) => a.endsWith("cohere-decoder.int8.onnx")));
  assert.equal(getSherpaModelType("parakeet-ultra-0.6b"), "nemo_transducer");
});
