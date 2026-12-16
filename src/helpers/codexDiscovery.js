const fs = require("node:fs/promises");
const { readFileSync, writeFileSync, renameSync, rmSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { MIN_CODEX_VERSION, parseVersion, supportedVersion } = require("./codexCli");

// The native picker can select an extensionless CLI, an npm launcher or an
// official release with its target triple. Never probe an unrelated program.
function isCodexPath(file) {
  return (
    typeof file === "string" &&
    path.isAbsolute(file) &&
    !file.includes("\0") &&
    /^codex(?:\.js|\.cmd|\.exe|-(?:aarch64|x86_64)-(?:apple-darwin|unknown-linux-musl|pc-windows-msvc\.exe))?$/.test(
      path.basename(file)
    )
  );
}

function readCliPreference(file) {
  try {
    const { executable } = JSON.parse(readFileSync(file, "utf8"));
    return isCodexPath(executable) ? executable : null;
  } catch {
    return null;
  }
}

// Save the chosen launcher (which may be a stable symlink), never a trust
// decision. Startup resolves and verifies the native file again after upgrades.
function saveCliPreference(file, executable) {
  if (!executable) return rmSync(file, { force: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ executable }), { mode: 0o600, flag: "wx" });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// Desktop launches need not inherit a login shell's PATH. Search fixed locations
// and one level of installed versions only. Never source a user's shell config.
async function codexLocations(env, home, platform) {
  const locations = new Map();
  const pathDirs = new Set();
  function add(source, dir, ...parts) {
    if (!dir || !path.isAbsolute(dir)) return;
    const bin = path.join(dir, ...parts);
    if (!locations.has(bin)) locations.set(bin, source);
    return bin;
  }
  // Only the existing PATH and common tool directories are needed for
  // package managers. Keep profile and version-specific paths out of PATH.
  function addBin(...args) {
    const bin = add(...args);
    if (bin) pathDirs.add(bin);
  }
  for (const dir of (env.PATH || "").split(path.delimiter)) addBin("PATH", dir);
  add("OpenAI", env.CODEX_INSTALL_DIR);
  addBin("~/.local/bin", home, ".local", "bin");
  add(
    "OpenAI",
    env.CODEX_HOME || path.join(home, ".codex"),
    "packages",
    "standalone",
    "current",
    "bin"
  );
  addBin("npm", env.NPM_CONFIG_PREFIX || env.npm_config_prefix, "bin");
  addBin("npm", home, ".npm-global", "bin");
  addBin("npm", home, ".npm", "bin");
  addBin("npm", home, ".npm-packages", "bin");
  add("~/bin", home, "bin");
  addBin("Volta", env.VOLTA_HOME || path.join(home, ".volta"), "bin");
  const data = env.XDG_DATA_HOME || path.join(home, ".local", "share");
  const mise = env.MISE_DATA_DIR || path.join(data, "mise");
  addBin("mise", mise, "shims");
  addBin("Hermes", home, ".hermes", "node", "bin");
  add("Bun", env.BUN_INSTALL || path.join(home, ".bun"), "bin");
  const pnpm =
    env.PNPM_HOME ||
    (platform === "darwin" ? path.join(home, "Library", "pnpm") : path.join(data, "pnpm"));
  add("pnpm", pnpm);
  add("pnpm", pnpm, "bin");
  add("pnpm", data, "pnpm");
  add("pnpm", data, "pnpm", "bin");
  if (platform === "darwin") {
    addBin("Homebrew", "/opt/homebrew/bin");
    addBin("Homebrew", "/opt/homebrew/opt/node@24/bin");
    addBin("Homebrew", "/usr/local/opt/node@24/bin");
  }

  // Re-read on every explicit check so an install or upgrade works without a restart.
  const nvm = env.NVM_DIR || path.join(home, ".nvm");
  const fnm = new Set([env.FNM_DIR, path.join(data, "fnm"), path.join(home, ".fnm")]);
  if (platform === "darwin") fnm.add(path.join(home, "Library", "Application Support", "fnm"));
  const asdf = env.ASDF_DATA_DIR || path.join(home, ".asdf");
  add("nvm", env.NVM_BIN);
  for (const [source, root, subdir] of [
    ["nvm", path.join(nvm, "versions", "node"), "bin"],
    ...[...fnm]
      .filter(Boolean)
      .map((dir) => ["fnm", path.join(dir, "node-versions"), "installation/bin"]),
    ["mise", path.join(mise, "installs", "node"), "bin"],
    ["mise", path.join(mise, "installs", "codex"), "bin"],
    ["asdf", path.join(asdf, "installs", "nodejs"), "bin"],
  ]) {
    if (!path.isAbsolute(root)) continue;
    const versions = await fs.readdir(root).catch(() => []);
    versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const version of versions) {
      if (/^v?\d+(?:\.\d+){1,3}$/.test(version)) add(source, root, version, subdir);
    }
  }
  addBin("/usr/local/bin", "/usr/local/bin");
  addBin("/usr/bin", "/usr/bin");
  // Some Linux packages put a shell wrapper in /usr/bin. Never execute it.
  if (platform === "linux") add("openai-codex", "/usr/lib/openai-codex/bin");
  return { locations, searchPath: [...pathDirs].join(path.delimiter) };
}

function probeError(error, resolved) {
  if (error.killed || error.code === "ETIMEDOUT") return "timeout";
  if (["EACCES", "EPERM"].includes(error.code)) return "permissions";
  if (error.code === "CODEX_UNVERIFIED") return "launcher";
  if (!resolved && ["ENOENT", "ENOTDIR"].includes(error.code)) return "missing";
  return "failed";
}

// The same selection and --version check serve diagnostics and real startup.
// A wrapper or obsolete install can shadow a usable native release later in PATH.
// Release verification is a separate, mandatory step before starting app-server.
async function probeCodex({
  locations,
  executable,
  env,
  platform,
  cwd,
  timeoutMs,
  resolveExecutable,
  runFile,
}) {
  const explicit = /[/\\]/.test(executable);
  const candidates = explicit ? new Map([[path.dirname(executable), "manual"]]) : locations;
  const seen = new Set();
  const searched = new Set();
  let best = { outcome: "missing" };
  const priority = ["missing", "launcher", "permissions", "failed", "version", "timeout"];
  for (const [dir, source] of candidates) {
    searched.add(source);
    const file = explicit ? executable : path.join(dir, executable);
    let native;
    let result;
    try {
      native = await resolveExecutable({ executable: file, env, platform, runFile, cwd });
      if (explicit && !isCodexPath(native))
        return { outcome: "launcher", source, file, searched: [...searched] };
      if (seen.has(native)) continue;
      seen.add(native);
      const { stdout } = await runFile(native, ["--version"], {
        timeout: Math.min(timeoutMs, 10000),
        killSignal: "SIGKILL",
        maxBuffer: 4096,
        env,
        cwd,
        windowsHide: true,
      });
      // Never put untrusted process output in an error, report or IPC response.
      const version =
        parseVersion(stdout) ??
        /^codex-cli (\d+\.\d+\.\d+-(?:alpha|beta|rc)\.?\d*)$/.exec(String(stdout).trim())?.[1];
      result = { outcome: supportedVersion(stdout) ? "compatible" : "version", version };
    } catch (error) {
      result = { outcome: probeError(error, native) };
    }
    const found = { ...result, source, file: native || file };
    if (result.outcome === "compatible") {
      best = found;
      break;
    }
    if (explicit || priority.indexOf(result.outcome) > priority.indexOf(best.outcome)) best = found;
    if (result.outcome === "timeout") break;
  }
  return { ...best, searched: [...searched] };
}

function discoveryError({ outcome, version }) {
  const minimum = `an official stable Codex CLI release ${MIN_CODEX_VERSION} or newer`;
  const [code, message] = {
    missing: [
      "CODEX_MISSING",
      "Loqui couldn’t find Codex CLI. Run CLI diagnostics to check where Loqui looked.",
    ],
    version: [
      "CODEX_VERSION",
      `${version ? `Found Codex CLI ${version}. ` : ""}Loqui requires ${minimum}.`,
    ],
    launcher: [
      "CODEX_UNVERIFIED",
      "Loqui found a launcher but couldn’t locate the native Codex CLI. Run CLI diagnostics.",
    ],
    permissions: [
      "CODEX_PROCESS",
      "Loqui couldn’t run Codex CLI. Check its executable permissions.",
    ],
    timeout: ["CODEX_TIMEOUT", "Codex CLI did not respond to the version check."],
    failed: ["CODEX_PROCESS", "Loqui couldn’t run Codex CLI. Run CLI diagnostics."],
  }[outcome];
  return Object.assign(new Error(message), { code });
}

module.exports = {
  codexLocations,
  probeCodex,
  discoveryError,
  isCodexPath,
  readCliPreference,
  saveCliPreference,
};
