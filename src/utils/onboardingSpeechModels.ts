import registry from "../config/languageRegistry.json";
import { WHISPER_MODEL_INFO, PARAKEET_MODEL_INFO } from "../models/ModelRegistry";
import { getASRModelOrganization } from "../helpers/localASROrganization";

export const WHISPER_FALLBACK = "turbo-q5_0";
const sherpa = Object.entries(PARAKEET_MODEL_INFO)
  .filter(([id]) => ["oruk", "nvidia"].includes(getASRModelOrganization(id)))
  .map(([id, info]) => ({ id, ...info, organization: getASRModelOrganization(id) }))
  .sort((a, b) => Number(b.organization === "oruk") - Number(a.organization === "oruk"));

export const ONBOARDING_SPEECH_MODELS = [
  ...sherpa,
  {
    ...WHISPER_MODEL_INFO[WHISPER_FALLBACK],
    id: WHISPER_FALLBACK,
    organization: "whisper",
    runtime: "offline",
    supportedLanguages: [
      ...new Set(registry.languages.filter((l) => l.whisper).map((l) => l.code.split("-")[0])),
    ],
  },
];

export function availableVoices(sherpaSupported = true) {
  return ONBOARDING_SPEECH_MODELS.filter(
    (model) => sherpaSupported || model.id === WHISPER_FALLBACK
  );
}

export const DEFAULT_ONBOARDING_SPEECH_MODEL_ID = "parakeet-unified-en-0.6b";

export function supportsSpeechLanguage(modelId: string, language: string): boolean {
  const model = ONBOARDING_SPEECH_MODELS.find((entry) => entry.id === modelId);
  return Boolean(model?.supportedLanguages.includes(language.split("-")[0].toLowerCase()));
}

export function firstCompatibleSpeechModel(language: string): string | undefined {
  return ONBOARDING_SPEECH_MODELS.find((model) => supportsSpeechLanguage(model.id, language))?.id;
}
