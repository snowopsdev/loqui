// Puts each Metal engine in Resources/bin into its own app bundle at packaging
// time (afterPack), so it gets a Metal shader cache of its own. See
// src/helpers/macEngineBundles.js.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { readNativeImage } = require("./native-image");
const { MAC_ENGINE_BUNDLES, macEngineBundleId } = require("../../src/helpers/macEngineBundles");

// The libraries `fileName` loads through @rpath, all found beside it in
// `binDir`, and the ones those load in turn. The bundled engines find them
// through LC_RPATH @loader_path, so they move into the bundle with it.
function rpathLibraryClosure(binDir, fileName) {
  const found = new Set();
  const queue = [fileName];
  while (queue.length > 0) {
    const name = queue.pop();
    const image = readNativeImage(fs.readFileSync(path.join(binDir, name)));
    if (image?.format !== "macho") throw new Error(`${name} is not a Mach-O image`);
    for (const slice of image.slices) {
      for (const { name: dependency } of slice.dylibs) {
        if (!dependency.startsWith("@rpath/")) continue;
        const library = dependency.slice("@rpath/".length);
        if (found.has(library)) continue;
        if (!fs.existsSync(path.join(binDir, library))) {
          throw new Error(`${name} loads ${dependency}, which is not in ${binDir}`);
        }
        found.add(library);
        queue.push(library);
      }
    }
  }
  return [...found].sort();
}

function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function engineInfoPlist({ bundleId, executable, name }) {
  const entry = (key, value) => `  <key>${key}</key><string>${escapeXml(value)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    entry("CFBundleIdentifier", bundleId),
    entry("CFBundleExecutable", executable),
    entry("CFBundleName", name),
    entry("CFBundlePackageType", "APPL"),
    entry("CFBundleInfoDictionaryVersion", "6.0"),
    // A server with no UI: never a Dock icon or menu bar.
    "  <key>LSBackgroundOnly</key><true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

// Moves `binDir/<executable>` and its @rpath libraries into
// `binDir/<engine>.app/Contents/MacOS`, with an Info.plist naming the bundle
// `<appId>.<engine>`. Libraries nothing else in the closure loads stay where
// they are.
function buildMacEngineBundle(binDir, { engine, executable, appId }) {
  const bundleName = MAC_ENGINE_BUNDLES[engine];
  if (!bundleName) throw new Error(`unknown engine ${engine}`);
  if (!fs.existsSync(path.join(binDir, executable))) {
    throw new Error(`missing ${path.join(binDir, executable)}; the ${engine} engine did not ship`);
  }
  const libraries = rpathLibraryClosure(binDir, executable);
  const bundle = path.join(binDir, bundleName);
  const macosDir = path.join(bundle, "Contents", "MacOS");
  fs.rmSync(bundle, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  const bundleId = macEngineBundleId(appId, engine);
  fs.writeFileSync(
    path.join(bundle, "Contents", "Info.plist"),
    engineInfoPlist({ bundleId, executable, name: engine })
  );
  for (const name of [executable, ...libraries]) {
    fs.renameSync(path.join(binDir, name), path.join(macosDir, name));
  }
  return { bundle, bundleId, executable: path.join(macosDir, executable), libraries };
}

// Seals the bundle ad hoc, libraries first, so it runs even from an unsigned
// build: macOS kills a bundle whose executable is signed alone rather than
// with the bundle. Developer ID signing later replaces these signatures.
function sealMacEngineBundle({ bundle, libraries }, run = execFileSync) {
  const macosDir = path.join(bundle, "Contents", "MacOS");
  for (const library of libraries) {
    run("codesign", ["--force", "--sign", "-", path.join(macosDir, library)]);
  }
  run("codesign", ["--force", "--sign", "-", bundle]);
  run("codesign", ["--verify", "--strict", bundle]);
}

module.exports = {
  buildMacEngineBundle,
  engineInfoPlist,
  rpathLibraryClosure,
  sealMacEngineBundle,
};
