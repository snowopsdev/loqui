// Credentials main holds for its own requests: provider keys and the calendar
// client secret. They live here, in main's memory, and not in process.env.
// Every process main starts gets a copy of process.env as its starting
// environment, and on macOS any process of the same user, a sandboxed engine
// included, can read another process's starting environment
// (kern.procargs2). Values main was itself started with stay readable in its
// own starting environment; nothing here can change that.
const { BYOK_API_KEYS } = require("../config/secretKeys");

const SECRET_KEYS = [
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
];

// Held wherever they come from. CUSTOM_REASONING_API_KEY is the old name of
// CUSTOM_CLEANUP_API_KEY.
const HELD_KEYS = [...SECRET_KEYS, "CUSTOM_REASONING_API_KEY", "GOOGLE_CALENDAR_CLIENT_SECRET"];

const held = new Map();

function get(name) {
  return held.get(name) || "";
}

function set(name, value) {
  if (value) held.set(name, value);
  else held.delete(name);
}

// Moves `names` out of `env` into the store. With `override`, a value found in
// `env` replaces a held one; without it, it only fills a gap. An empty value
// is kept as present, so that, as in process.env before, it still keeps a
// later file from filling the gap.
function takeFrom(names = HELD_KEYS, env = process.env, { override = true } = {}) {
  for (const name of names) {
    if (!Object.hasOwn(env, name)) continue;
    const value = env[name];
    delete env[name];
    if (override || !held.has(name)) held.set(name, value);
  }
}

module.exports = { SECRET_KEYS, HELD_KEYS, get, set, takeFrom };
