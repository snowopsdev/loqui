const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const heldSecrets = require("../../src/helpers/heldSecrets");

test("takeFrom moves values out of the environment; without override it only fills gaps", () => {
  const env = { A_KEY: "from-env", B_KEY: "from-file", OTHER: "kept" };
  heldSecrets.set("B_KEY", "held");
  try {
    heldSecrets.takeFrom(["A_KEY", "B_KEY", "MISSING_KEY"], env, { override: false });
    assert.deepEqual(env, { OTHER: "kept" });
    assert.equal(heldSecrets.get("A_KEY"), "from-env");
    assert.equal(heldSecrets.get("B_KEY"), "held");
    assert.equal(heldSecrets.get("MISSING_KEY"), "");

    env.B_KEY = "replacement";
    heldSecrets.takeFrom(["B_KEY"], env);
    assert.equal(heldSecrets.get("B_KEY"), "replacement");
    assert.equal(Object.hasOwn(env, "B_KEY"), false);

    heldSecrets.set("A_KEY", "");
    assert.equal(heldSecrets.get("A_KEY"), "");
  } finally {
    heldSecrets.set("A_KEY", "");
    heldSecrets.set("B_KEY", "");
  }
});

test("an empty value is kept as present, so a later file does not fill it", () => {
  const env = { E_KEY: "" };
  try {
    heldSecrets.takeFrom(["E_KEY"], env);
    env.E_KEY = "from-a-fallback-file";
    heldSecrets.takeFrom(["E_KEY"], env, { override: false });
    assert.equal(heldSecrets.get("E_KEY"), "");
    assert.deepEqual(env, {});
  } finally {
    heldSecrets.set("E_KEY", "");
  }
});

// Every .env load in main puts what it reads into process.env, so each one
// must be followed by taking the credentials back out.
test("every .env load in main is followed by taking the credentials out", () => {
  const fs = require("node:fs");
  const root = path.join(__dirname, "../..");
  const files = [
    "main.js",
    ...fs.readdirSync(path.join(root, "src/helpers")).map((f) => `src/helpers/${f}`),
  ];
  let loads = 0;
  for (const file of files.filter((f) => f.endsWith(".js"))) {
    const lines = fs.readFileSync(path.join(root, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!/dotenv"?\)?\.config\(/.test(line)) return;
      loads++;
      const after = lines.slice(index, index + 8).join("\n");
      assert.match(after, /takeFrom\(/, `${file}:${index + 1} loads a .env file without takeFrom`);
    });
  }
  assert.ok(loads >= 5, `expected main.js's and environment.js's .env loads, found ${loads}`);
});

// Runs with a synthetic profile and resources folder, and an inherited
// environment that holds only PATH and one launch credential. Never reads the
// developer's profile or credentials.
const fixture = String.raw`
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const Module = require("node:module");
  const { spawnSync } = require("node:child_process");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loqui-held-secrets-"));
  const profile = path.join(root, "profile");
  const resources = path.join(root, "resources");
  fs.mkdirSync(path.join(profile, "secure-keys"), { recursive: true });
  fs.mkdirSync(resources);
  process.resourcesPath = resources;
  fs.writeFileSync(path.join(profile, ".env"), "GROQ_API_KEY=fixture-profile-groq\nUI_LANGUAGE=fr\n");
  fs.writeFileSync(
    path.join(resources, ".env"),
    "GROQ_API_KEY=fixture-fallback-groq\nMISTRAL_API_KEY=fixture-fallback-mistral\n" +
      "GOOGLE_CALENDAR_CLIENT_SECRET=fixture-calendar-secret\n"
  );
  fs.writeFileSync(path.join(profile, "secure-keys", "ANTHROPIC_API_KEY.enc"), "fixture:fixture-stored-anthropic");
  fs.writeFileSync(path.join(profile, "secure-keys", ".migrated"), "");
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return { app: { getPath: () => profile }, net: {}, shell: {} };
    if (request === "./debugLogger") return { info() {}, error() {}, warn() {}, debug() {} };
    if (request === "./i18nMain") return { normalizeUiLanguage: (value) => value };
    if (request === "./secretCrypto")
      return {
        isAvailable: () => true,
        encrypt: (value) => Buffer.from("fixture:" + value),
        decrypt: (buffer) => ({ value: buffer.toString().slice(8), needsReencrypt: false }),
      };
    return originalLoad.call(this, request, parent, isMain);
  };
  // Only the synthetic .env files take part, even if a developer keeps a
  // repository .env next to this checkout.
  const exists = fs.existsSync;
  fs.existsSync = (file) => (file === path.join(process.cwd(), ".env") ? false : exists(file));

  const values = [
    "fixture-launch-openai",
    "fixture-profile-groq",
    "fixture-fallback-groq",
    "fixture-fallback-mistral",
    "fixture-calendar-secret",
    "fixture-stored-anthropic",
    "fixture-saved-groq",
  ];
  const names = ["OPENAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_CALENDAR_CLIENT_SECRET"];
  // What a process main starts now would be given.
  const childSees = () => {
    const result = spawnSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const assertNoneLeak = (when) => {
    for (const name of names) assert.equal(Object.hasOwn(process.env, name), false, when + ": " + name + " in process.env");
    const seen = childSees();
    for (const value of values) assert.equal(seen.includes(value), false, when + ": a child process got " + value);
  };

  (async () => {
    try {
      const EnvironmentManager = require("./src/helpers/environment");
      const manager = new EnvironmentManager();
      await manager.init();
      // Each source still reaches main, with the same precedence as before:
      // the profile .env over the launch environment over the fallback files.
      assert.equal(manager.getOpenAIKey(), "fixture-launch-openai");
      assert.equal(manager.getGroqKey(), "fixture-profile-groq");
      assert.equal(manager.getMistralKey(), "fixture-fallback-mistral");
      assert.equal(manager.getAnthropicKey(), "fixture-stored-anthropic");
      const GoogleCalendarOAuth = require("./src/helpers/googleCalendarOAuth");
      assert.equal(new GoogleCalendarOAuth({}).getClientSecret(), "fixture-calendar-secret");
      // Settings that are not credentials stay where they were.
      assert.equal(process.env.UI_LANGUAGE, "fr");
      assertNoneLeak("after loading");

      // A second manager (hotkeyManager makes its own) changes nothing.
      new EnvironmentManager();
      assert.equal(manager.getGroqKey(), "fixture-profile-groq");
      assertNoneLeak("after a second manager");

      await manager.saveGroqKey("fixture-saved-groq");
      assert.equal(manager.getGroqKey(), "fixture-saved-groq");
      await manager.saveAllKeysToEnvFile();
      assert.equal(manager.getGroqKey(), "fixture-saved-groq");
      assertNoneLeak("after saving");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  })().catch((error) => {
    process.stderr.write(error.stack);
    process.exitCode = 1;
  });
`;

test("credentials main loads never reach the environment of a process it starts", () => {
  const result = spawnSync(process.execPath, ["-e", fixture], {
    cwd: path.join(__dirname, "../.."),
    env: {
      PATH: process.env.PATH,
      NODE_OPTIONS: process.env.NODE_OPTIONS || "",
      OPENAI_API_KEY: "fixture-launch-openai",
    },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
});

// Every held name is taken out of the environment main was started with, and
// kept.
const everyNameFixture = String.raw`
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const Module = require("node:module");
  const { HELD_NAMES } = require("./test/helpers/harness/heldSecrets");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "loqui-held-names-"));
  process.resourcesPath = profile;
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return { app: { getPath: () => profile } };
    if (request === "./debugLogger") return { info() {}, error() {}, warn() {}, debug() {} };
    if (request === "./i18nMain") return { normalizeUiLanguage: (value) => value };
    return originalLoad.call(this, request, parent, isMain);
  };
  const exists = fs.existsSync;
  fs.existsSync = (file) => (file === path.join(process.cwd(), ".env") ? false : exists(file));
  try {
    const EnvironmentManager = require("./src/helpers/environment");
    new EnvironmentManager();
    const heldSecrets = require("./src/helpers/heldSecrets");
    for (const name of HELD_NAMES) {
      assert.equal(Object.hasOwn(process.env, name), false, name + " left in process.env");
      assert.equal(heldSecrets.get(name), "fixture-" + name, name + " not held");
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
`;

test("every held name is taken out of the environment main was started with", () => {
  const { HELD_NAMES } = require("./harness/heldSecrets");
  const result = spawnSync(process.execPath, ["-e", everyNameFixture], {
    cwd: path.join(__dirname, "../.."),
    env: {
      PATH: process.env.PATH,
      NODE_OPTIONS: process.env.NODE_OPTIONS || "",
      ...Object.fromEntries(HELD_NAMES.map((name) => [name, `fixture-${name}`])),
    },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
});
