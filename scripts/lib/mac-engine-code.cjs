// The code of the macOS engine sandbox (D16) inside Loqui.app, and the
// entitlements each file is signed with. Everything else in the app keeps
// resources/mac/entitlements.mac.plist. afterPack (ad hoc), sign-mac.sh and
// sign-mac-local.sh (Developer ID) sign from this table; package-smoke.cjs
// checks the result.
//
// An engine has only what it needs: llama-server and the sherpa-onnx servers
// load their own dylibs, which an ad hoc build signs without a Team ID, so
// they keep disable-library-validation; whisper-server (static), Qdrant, the
// launcher, the check and the dylibs need nothing.
//
// CLI: node scripts/lib/mac-engine-code.cjs <Loqui.app> [platformArch]
// prints "<path>\t<entitlements file or ->" per entry, in signing order, with
// paths under the app path as given.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { rpathLibraryClosure } = require("./mac-engine-bundles");
const { MAC_ENGINE_BUNDLES } = require("../../src/helpers/macEngineBundles");

const ENGINE_ENTITLEMENTS = path.resolve(
  __dirname,
  "..",
  "..",
  "resources",
  "mac",
  "entitlements.engine.plist"
);

// In signing order. A bundle row covers its executable and the dylibs beside
// it; `loads` adds the dylibs in bin/ the executable loads through @rpath.
// The dylibs get no entitlements: they have no use for them.
const MAC_ENGINE_CODE = Object.freeze([
  { bundle: "llama-server", entitlements: ENGINE_ENTITLEMENTS },
  { bundle: "whisper-server", entitlements: null },
  { executable: "sherpa-onnx-ws-{arch}", entitlements: ENGINE_ENTITLEMENTS, loads: true },
  { executable: "sherpa-onnx-online-ws-{arch}", entitlements: ENGINE_ENTITLEMENTS, loads: true },
  { executable: "qdrant-{arch}", entitlements: null },
  { executable: "macos-engine-launcher", entitlements: null },
  { executable: "macos-sandbox-check", entitlements: null },
]);

function requireFile(file, kind = "file") {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!(kind === "bundle" ? stat?.isDirectory() : stat?.isFile())) {
    throw new Error(`missing ${file}; the macOS engine sandbox did not ship whole`);
  }
}

// A dylib in bin/ the engine loads through a symlink is signed under its real
// name; `links` are the names that point to it.
function libraryEntry(binDir, name) {
  const file = path.join(binDir, name);
  requireFile(file);
  if (!fs.lstatSync(file).isSymbolicLink()) return { path: file, links: [] };
  const real = fs.realpathSync(file);
  if (path.dirname(real) !== fs.realpathSync(binDir)) {
    throw new Error(`${file} points outside ${binDir}`);
  }
  return { path: path.join(binDir, path.basename(real)), links: [file] };
}

// The entries of the table that `appPath` holds, with absolute paths:
// { path, kind: "library" | "executable" | "bundle", entitlements, links? }.
// A missing file is an error.
function macEngineCode(appPath, { platformArch = "darwin-arm64" } = {}) {
  const binDir = path.join(path.resolve(appPath), "Contents", "Resources", "bin");
  const entries = [];
  const byPath = new Map();
  const add = (entry) => {
    const known = byPath.get(entry.path);
    if (known) {
      known.links = [...new Set([...(known.links ?? []), ...(entry.links ?? [])])];
      return;
    }
    byPath.set(entry.path, entry);
    entries.push(entry);
  };
  for (const row of MAC_ENGINE_CODE) {
    if (row.bundle) {
      const bundle = path.join(binDir, MAC_ENGINE_BUNDLES[row.bundle]);
      requireFile(bundle, "bundle");
      const macosDir = path.join(bundle, "Contents", "MacOS");
      const executable = `${row.bundle}-${platformArch}`;
      requireFile(path.join(macosDir, executable));
      for (const name of fs.readdirSync(macosDir).sort()) {
        if (name === executable || !fs.lstatSync(path.join(macosDir, name)).isFile()) continue;
        add({ path: path.join(macosDir, name), kind: "library", entitlements: null });
      }
      add({
        path: path.join(macosDir, executable),
        kind: "executable",
        entitlements: row.entitlements,
      });
      add({ path: bundle, kind: "bundle", entitlements: row.entitlements });
      continue;
    }
    const name = row.executable.replace("{arch}", platformArch);
    const file = path.join(binDir, name);
    requireFile(file);
    if (row.loads) {
      for (const library of rpathLibraryClosure(binDir, name)) {
        add({ ...libraryEntry(binDir, library), kind: "library", entitlements: null });
      }
    }
    add({ path: file, kind: "executable", entitlements: row.entitlements });
  }
  return entries;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// mac.signIgnore for electron-builder: regular expressions tested against the
// absolute path of each file and bundle it would sign (app-builder-lib
// MacTargetHelper buildSignOptions `ignore`). A bundle is skipped whole.
function macEngineSignIgnore(entries) {
  return entries.flatMap(({ path: file, kind, links = [] }) =>
    kind === "bundle"
      ? [`^${escapeRegExp(file)}(/|$)`]
      : [file, ...links].map((name) => `^${escapeRegExp(name)}$`)
  );
}

// Ad hoc signing for packages built without a Developer ID, inside out, so
// each engine runs from an unsigned build too: macOS kills a bundle whose
// executable is signed alone rather than with the bundle.
function signMacEngineCodeAdHoc(entries, run = execFileSync) {
  for (const { path: file, entitlements } of entries) {
    run("codesign", [
      "--force",
      "--options",
      "runtime",
      "--sign",
      "-",
      ...(entitlements ? ["--entitlements", entitlements] : []),
      file,
    ]);
  }
  for (const { path: bundle, kind } of entries) {
    if (kind === "bundle") run("codesign", ["--verify", "--strict", bundle]);
  }
}

module.exports = {
  ENGINE_ENTITLEMENTS,
  MAC_ENGINE_CODE,
  macEngineCode,
  macEngineSignIgnore,
  signMacEngineCodeAdHoc,
};

if (require.main === module) {
  const [appArg, platformArch] = process.argv.slice(2);
  if (!appArg) {
    console.error("usage: node scripts/lib/mac-engine-code.cjs <Loqui.app> [platformArch]");
    process.exit(2);
  }
  try {
    const app = path.resolve(appArg);
    for (const { path: file, entitlements } of macEngineCode(app, { platformArch })) {
      console.log(`${path.join(appArg, path.relative(app, file))}\t${entitlements ?? "-"}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
