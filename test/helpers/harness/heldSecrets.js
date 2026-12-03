// Main keeps credentials in heldSecrets, out of process.env. Tests share the
// module instance the code under test uses (one require cache entry) and use
// these names to seed, check and clear it between cases.
const heldSecrets = require("../../../src/helpers/heldSecrets");
const { BYOK_API_KEYS } = require("../../../src/config/secretKeys");

// A copy of HELD_KEYS in environment.js (every secret, the legacy cleanup key
// name and the calendar client secret). heldSecrets.test.js checks that main
// takes each of these out of its environment.
const HELD_NAMES = [
  ...BYOK_API_KEYS.map((k) => k.env),
  "CORTI_CLIENT_ID",
  "CORTI_CLIENT_SECRET",
  "CUSTOM_TRANSCRIPTION_API_KEY",
  "CUSTOM_CLEANUP_API_KEY",
  "BEDROCK_ACCESS_KEY_ID",
  "BEDROCK_SECRET_ACCESS_KEY",
  "BEDROCK_SESSION_TOKEN",
  "AZURE_OPENAI_API_KEY",
  "VERTEX_API_KEY",
  "CUSTOM_REASONING_API_KEY",
  "GOOGLE_CALENDAR_CLIENT_SECRET",
];
const HELD_NAME_SET = new Set(HELD_NAMES);

function clearHeldSecrets(names = HELD_NAMES) {
  for (const name of names) heldSecrets.set(name, "");
}

module.exports = { heldSecrets, HELD_NAMES, HELD_NAME_SET, clearHeldSecrets };
