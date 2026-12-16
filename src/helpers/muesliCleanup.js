// Muesli v12 was trained with one exact user turn and an empty thinking block.
// Supply the checkpoint's preset, without app, screen or dictionary context.
const { prompt } = require("../models/muesli-v12.json");

function muesliCleanup(input, scope, language) {
  const match =
    /^<transcript>\n([\s\S]+)\n<\/transcript>\n\nOutput only the cleaned transcript\.$/.exec(input);
  if (scope !== "dictationCleanup" || !/^en(?:[-_]|$)/i.test(language || "") || !match) {
    throw new Error("Muesli requires English dictation cleanup.");
  }
  const transcript = match[1];
  if (!transcript.trim() || /<\|(?:im_start|im_end|endoftext)\|>/.test(transcript)) {
    throw new Error("Unexpected Muesli transcript.");
  }
  const content = `${prompt}\n\n${transcript}`;
  return {
    content,
    rawPrompt: `<|im_start|>user\n${content}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`,
    validate(output) {
      if (!output.trim() || output.length > 3 * transcript.length)
        throw new Error("Unusable Muesli output.");
    },
  };
}

module.exports = { muesliCleanup };
