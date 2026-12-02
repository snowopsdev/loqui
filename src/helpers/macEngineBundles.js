const path = require("path");

// On macOS each Metal engine ships in its own small app bundle under
// Resources/bin. Metal keeps compiled shaders per bundle identifier, in
// DARWIN_USER_CACHE_DIR/<bundle id>/com.apple.metal, so a bundled engine gets a
// shader cache no other program uses. A bare executable shares one cache with
// every unbundled program on the account, which the D16 sandbox can't open to
// an engine safely. See "The Metal startup decision" in
// docs/security/native-isolation-spike.md.
const MAC_ENGINE_BUNDLES = Object.freeze({
  "llama-server": "llama-server.app",
  "whisper-server": "whisper-server.app",
});

// The executable's path inside its bundle, relative to the bin directory.
function macEngineBundleExecutable(engine, executable) {
  return path.join(MAC_ENGINE_BUNDLES[engine], "Contents", "MacOS", executable);
}

function macEngineBundleId(appId, engine) {
  return `${appId}.${engine}`;
}

module.exports = { MAC_ENGINE_BUNDLES, macEngineBundleExecutable, macEngineBundleId };
