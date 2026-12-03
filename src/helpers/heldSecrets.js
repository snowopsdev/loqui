// Credentials main holds for its own requests: provider keys and the calendar
// client secret. They live here, in main's memory, and not in process.env.
// Every process main starts gets a copy of process.env as its starting
// environment, and on macOS any process of the same user, a sandboxed engine
// included, can read another process's starting environment
// (kern.procargs2). Values main was itself started with stay readable in its
// own starting environment; nothing here can change that.
const held = new Map();

function get(name) {
  return held.get(name) || "";
}

function set(name, value) {
  if (value) held.set(name, value);
  else held.delete(name);
}

// Moves `names` out of `env` into the store. With `override`, a value found in
// `env` replaces a held one; without it, it only fills a gap.
function takeFrom(names, env = process.env, { override = true } = {}) {
  for (const name of names) {
    if (!Object.hasOwn(env, name)) continue;
    const value = env[name];
    delete env[name];
    if (override || !held.has(name)) set(name, value);
  }
}

module.exports = { get, set, takeFrom };
