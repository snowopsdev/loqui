import { getLocalModel } from "../../../models/ModelRegistry";
import type { InferenceProvider } from "./types";
import type { ReasoningConfig } from "../../BaseReasoningService";
import { wrapCleanupTranscript } from "../../../config/prompts";
import logger from "../../../utils/logger";
import { buildLocalInferenceError } from "../../../utils/localInferenceError";

// Route configs also hold non-cloneable store actions, credential references
// and screen context. Keep IPC limited to the plain options the local engine
// consumes. Captured operations have a separate, token-bound execution path.
function localReasoningOptions(config: ReasoningConfig, systemPrompt: string) {
  const options: ReasoningConfig = { systemPrompt };
  for (const key of [
    "maxTokens",
    "temperature",
    "topK",
    "topP",
    "repeatPenalty",
    "contextSize",
  ] as const) {
    const value = config[key];
    if (typeof value === "number" && Number.isFinite(value)) options[key] = value;
  }
  for (const key of ["disableThinking", "requireCompleteOutput"] as const) {
    if (typeof config[key] === "boolean") options[key] = config[key];
  }
  return options;
}

export const localProvider: InferenceProvider = {
  id: "local",
  async call({ text, model, agentName, config, ctx }) {
    if (typeof window === "undefined" || !window.electronAPI) {
      throw new Error("Local reasoning is not available in this environment");
    }

    logger.logReasoning("LOCAL_START", { model, agentName, environment: "browser" });
    const startTime = Date.now();

    logger.logReasoning("LOCAL_IPC_CALL", { model, textLength: text.length });

    const systemPrompt = config.systemPrompt || ctx.getSystemPrompt(agentName);
    const userContent = config.systemPrompt ? text : wrapCleanupTranscript(text);
    const options = localReasoningOptions(config, systemPrompt);
    if (
      !config.systemPrompt &&
      (!config.inferenceScope || config.inferenceScope === "dictationCleanup") &&
      getLocalModel(model)?.cleanupOnly
    ) {
      options.inferenceScope = "dictationCleanup";
      options.language = config.language ?? ctx.getPreferredLanguage();
    }
    const result = await window.electronAPI.processLocalReasoning(
      userContent,
      model,
      agentName,
      options
    );

    const processingTimeMs = Date.now() - startTime;

    if (!result.success) {
      logger.logReasoning("LOCAL_ERROR", { model, processingTimeMs, error: result.error });
      throw buildLocalInferenceError({
        ...result,
        details: { modelName: model, ...result.details },
      });
    }

    logger.logReasoning("LOCAL_SUCCESS", {
      model,
      processingTimeMs,
      resultLength: result.text.length,
    });
    return result.text;
  },
};
