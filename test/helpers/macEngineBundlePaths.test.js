const test = require("node:test");
require("./harness/inertElectron").install(test, [
  "llamaServer",
  "whisperServer",
  "sidecarPidFile",
  "gpuBinaryManager",
  "downloadUtils",
  "modelDirUtils",
]);
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LlamaServerManager = require("../../src/helpers/llamaServer.js");
const WhisperServerManager = require("../../src/helpers/whisperServer.js");

// A packaged Resources/bin on macOS, with or without the engine bundles.
function withMacResources(t, { bundled }) {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "loqui-mac-resources-"));
  const bin = path.join(resources, "bin");
  const engines = ["llama-server", "whisper-server"];
  for (const engine of engines) {
    const dir = bundled ? path.join(bin, `${engine}.app`, "Contents", "MacOS") : bin;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${engine}-darwin-${process.arch}`), "");
  }
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const resourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    if (resourcesPath) Object.defineProperty(process, "resourcesPath", resourcesPath);
    else delete process.resourcesPath;
    fs.rmSync(resources, { recursive: true, force: true });
  });
  return bin;
}

test("packaged macOS builds run llama-server and whisper-server from their bundles", (t) => {
  const bin = withMacResources(t, { bundled: true });
  const arch = process.arch;
  assert.equal(
    new LlamaServerManager().getServerBinaryPaths().default,
    path.join(bin, "llama-server.app", "Contents", "MacOS", `llama-server-darwin-${arch}`)
  );
  assert.equal(
    new WhisperServerManager().getServerBinaryPath(),
    path.join(bin, "whisper-server.app", "Contents", "MacOS", `whisper-server-darwin-${arch}`)
  );
});

test("a build without the bundles still finds the bare engines", (t) => {
  const bin = withMacResources(t, { bundled: false });
  const arch = process.arch;
  assert.equal(
    new LlamaServerManager().getServerBinaryPaths().default,
    path.join(bin, `llama-server-darwin-${arch}`)
  );
  assert.equal(
    new WhisperServerManager().getServerBinaryPath(),
    path.join(bin, `whisper-server-darwin-${arch}`)
  );
});
