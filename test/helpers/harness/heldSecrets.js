// Main keeps credentials in heldSecrets, out of process.env. Tests share the
// module instance the code under test uses (one require cache entry) and use
// these names to seed, check and clear it between cases.
const heldSecrets = require("../../../src/helpers/heldSecrets");
// The names main holds (HELD_KEYS in src/helpers/heldSecrets.js).
const { HELD_KEYS: HELD_NAMES } = heldSecrets;
const HELD_NAME_SET = new Set(HELD_NAMES);

function clearHeldSecrets(names = HELD_NAMES) {
  for (const name of names) heldSecrets.set(name, "");
}

module.exports = { heldSecrets, HELD_NAMES, HELD_NAME_SET, clearHeldSecrets };
