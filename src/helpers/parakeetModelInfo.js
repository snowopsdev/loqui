const path = require("path");
const modelRegistryData = require("../models/modelRegistryData.json");

const TRANSDUCER_MODEL_FILES = [
  "encoder.int8.onnx",
  "decoder.int8.onnx",
  "joiner.int8.onnx",
  "tokens.txt",
];

const COHERE_TRANSCRIBE_MODEL_FILES = [
  "encoder.int8.onnx",
  "encoder.int8.onnx.data",
  "decoder.int8.onnx",
  "tokens.txt",
];

function getModelInfo(modelName) {
  return modelRegistryData.parakeetModels?.[modelName];
}

function getModelRuntime(modelName) {
  return getModelInfo(modelName)?.runtime === "online" ? "online" : "offline";
}

function getModelType(modelName) {
  return getModelInfo(modelName)?.modelType || "transducer";
}

function getSherpaModelType(modelName) {
  // NeMo and stateless transducers use different sherpa decoders. Unverified
  // models must retain metadata detection rather than inherit a decoder type.
  return getModelRuntime(modelName) === "offline" &&
    getModelType(modelName) === "transducer" &&
    getModelInfo(modelName)?.sherpaModelType === "nemo_transducer"
    ? "nemo_transducer"
    : null;
}

function getRequiredModelFiles(modelName) {
  if (getModelType(modelName) === "qwen3-asr") {
    return [
      "conv_frontend.onnx",
      "encoder.int8.onnx",
      "decoder.int8.onnx",
      "tokenizer/vocab.json",
      "tokenizer/merges.txt",
      "tokenizer/tokenizer_config.json",
    ];
  }
  if (getModelType(modelName) === "cohere-transcribe") {
    return getModelInfo(modelName).autoDetect
      ? ["cohere-encoder.int8.onnx", "cohere-decoder.int8.onnx", "tokens.txt"]
      : COHERE_TRANSCRIBE_MODEL_FILES;
  }
  return TRANSDUCER_MODEL_FILES;
}

function getModelArgs(modelName, modelDir, language) {
  const file = (name) => path.join(modelDir, name);
  const type = getModelType(modelName);
  if (type === "qwen3-asr") {
    return [
      `--qwen3-asr-conv-frontend=${file("conv_frontend.onnx")}`,
      `--qwen3-asr-encoder=${file("encoder.int8.onnx")}`,
      `--qwen3-asr-decoder=${file("decoder.int8.onnx")}`,
      `--qwen3-asr-tokenizer=${file("tokenizer")}`,
    ];
  }
  const tokens = `--tokens=${file("tokens.txt")}`;
  if (type === "cohere-transcribe") {
    const prefix = getModelInfo(modelName).autoDetect ? "cohere-" : "";
    return [
      tokens,
      `--cohere-transcribe-encoder=${file(prefix + "encoder.int8.onnx")}`,
      `--cohere-transcribe-decoder=${file(prefix + "decoder.int8.onnx")}`,
      ...(language ? [`--cohere-transcribe-language=${language}`] : []),
    ];
  }
  return [
    tokens,
    `--encoder=${file("encoder.int8.onnx")}`,
    `--decoder=${file("decoder.int8.onnx")}`,
    `--joiner=${file("joiner.int8.onnx")}`,
  ];
}

// Both providers route to the parakeet/sherpa-onnx stack; only whisper differs.
function isSherpaLocalProvider(provider) {
  return provider === "nvidia" || provider === "cohere";
}

// Only the original Cohere checkpoint requires an explicit language.
function resolveModelLanguage(modelName, language) {
  if (getModelType(modelName) !== "cohere-transcribe") return null;
  const base =
    typeof language === "string"
      ? language.trim().replace(/_/g, "-").split("-")[0].toLowerCase()
      : "";
  const supported = getModelInfo(modelName)?.supportedLanguages || [];
  return supported.includes(base) ? base : getModelInfo(modelName)?.autoDetect ? null : "en";
}

module.exports = {
  getModelArgs,
  getModelRuntime,
  getModelType,
  getSherpaModelType,
  getRequiredModelFiles,
  isSherpaLocalProvider,
  resolveModelLanguage,
};
