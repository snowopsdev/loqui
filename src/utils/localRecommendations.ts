import type { LocalModel } from "../components/LocalModelPicker";
import type { SystemProfile } from "../types/electron";

export function availableForTask(model: LocalModel, task: string, language: string) {
  if (!model.cleanupOnly) return true;
  return (
    task === "dictationCleanup" &&
    !!model.supportedLanguages?.includes(language.toLowerCase().split(/[-_]/)[0])
  );
}

const small = "lfm2.5-1.2b-instruct-q4_k_m";
const liquid = "lfm2.5-2.6b-q4_k_m";
const q2 = "qwen3.5-2b-q4_k_m";
const q4 = "qwen3.5-4b-q4_k_m";
const q9 = "qwen3.5-9b-q4_k_m";
const gemma = "gemma-4-e4b-it-qat-q4_0";
const long = "gemma-4-12b-it-qat-q4_0";
const muesli = "muesli-2b-v12-q4_k_m";

// Advisory starting points. A GPU detected by the OS may lack a usable backend
// or enough VRAM, so it only affects ordering within the system memory budget.
export function recommendLocalModels(
  candidates: LocalModel[],
  task: string,
  profile: SystemProfile | null,
  selectedId: string
): LocalModel[] {
  const gib = (profile?.totalMemoryBytes ?? 0) / 2 ** 30;
  const accelerated = profile?.gpu.kind === "apple-silicon" || profile?.gpu.kind === "nvidia";
  const cleanup = task === "dictationCleanup";
  // OS-reserved memory can put a nominal 8/16 GiB machine slightly below
  // the physical capacity. Keep a margin for that difference.
  const compact = gib > 0 && gib < 7.5;
  let choices: string[];
  if (compact) choices = [small, q2, ...(cleanup ? [muesli] : [liquid])];
  else if (cleanup) choices = [q2, muesli, small, q4];
  else if (task === "translation" || task === "voiceAssistant")
    choices = [q4, q2, gemma, liquid, small];
  else if (gib >= 15) choices = accelerated ? [q9, long, q4, gemma, q2] : [q4, q9, q2, long, gemma];
  else choices = [q2, q4, liquid, gemma, small];

  const models = choices
    .flatMap((id) => {
      const entry = candidates.find((model) => model.id === id);
      if (!entry || (gib < 12 && id === gemma)) return [];
      return [entry];
    })
    .slice(0, 4);
  // Keep a saved choice accessible even when it's an import or a larger model.
  const selected = candidates.find((model) => model.id === selectedId);
  if (selected && !models.includes(selected)) models.push(selected);
  return models.map((model, i) => ({
    ...model,
    recommended: i === 0 && choices.includes(model.id),
  }));
}
