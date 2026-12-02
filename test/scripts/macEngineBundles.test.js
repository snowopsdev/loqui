const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  buildMacEngineBundle,
  engineInfoPlist,
  rpathLibraryClosure,
  sealMacEngineBundle,
} = require("../../scripts/lib/mac-engine-bundles");
const { verifyBundledSearchPaths } = require("../../scripts/afterPack");
const { machOImage } = require("./nativeImageFixtures");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mac-engine-bundles-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SYSTEM = ["/usr/lib/libSystem.B.dylib", "/usr/lib/libc++.1.dylib"];
const dylib = (name, deps = []) =>
  machOImage({
    filetype: 6,
    id: `@rpath/${name}`,
    dylibs: [...deps.map((d) => `@rpath/${d}`), ...SYSTEM],
    rpath: ["@loader_path"],
  });

// resources/bin as the macOS download leaves it: llama-server and its split
// libraries side by side with whisper-server (static) and sherpa's ONNX Runtime.
function writeBin(binDir) {
  const write = (name, image) => fs.writeFileSync(path.join(binDir, name), image);
  write(
    "llama-server-darwin-arm64",
    machOImage({
      dylibs: ["@rpath/libllama-server-impl.dylib", "@rpath/libllama.0.dylib", ...SYSTEM],
      rpath: ["@loader_path"],
    })
  );
  write("libllama-server-impl.dylib", dylib("libllama-server-impl.dylib", ["libllama.0.dylib"]));
  write("libllama.0.dylib", dylib("libllama.0.dylib", ["libggml-metal.0.dylib"]));
  write("libggml-metal.0.dylib", dylib("libggml-metal.0.dylib"));
  // An alias copy and a tool library llama-server never loads.
  write("libllama.dylib", dylib("libllama.0.dylib", ["libggml-metal.0.dylib"]));
  write("libllama-bench-impl.dylib", dylib("libllama-bench-impl.dylib", ["libllama.0.dylib"]));
  write(
    "whisper-server-darwin-arm64",
    machOImage({
      dylibs: ["/System/Library/Frameworks/Metal.framework/Versions/A/Metal", ...SYSTEM],
    })
  );
  write("libonnxruntime.dylib", dylib("libonnxruntime.dylib"));
}

test("an engine takes the libraries it loads through @rpath, and theirs", (t) => {
  const binDir = tempDir(t);
  writeBin(binDir);
  assert.deepEqual(rpathLibraryClosure(binDir, "llama-server-darwin-arm64"), [
    "libggml-metal.0.dylib",
    "libllama-server-impl.dylib",
    "libllama.0.dylib",
  ]);
  assert.deepEqual(rpathLibraryClosure(binDir, "whisper-server-darwin-arm64"), []);
});

test("a library the engine loads but that did not ship fails the build", (t) => {
  const binDir = tempDir(t);
  writeBin(binDir);
  fs.rmSync(path.join(binDir, "libggml-metal.0.dylib"));
  assert.throws(
    () => rpathLibraryClosure(binDir, "llama-server-darwin-arm64"),
    /libllama\.0\.dylib loads @rpath\/libggml-metal\.0\.dylib, which is not in/
  );
});

test("each engine moves into its own bundle with its own identifier", (t) => {
  const binDir = tempDir(t);
  writeBin(binDir);
  const appId = "io.github.snowopsdev.loqui";
  const llama = buildMacEngineBundle(binDir, {
    engine: "llama-server",
    executable: "llama-server-darwin-arm64",
    appId,
  });
  const whisper = buildMacEngineBundle(binDir, {
    engine: "whisper-server",
    executable: "whisper-server-darwin-arm64",
    appId,
  });

  assert.equal(llama.bundleId, "io.github.snowopsdev.loqui.llama-server");
  assert.equal(whisper.bundleId, "io.github.snowopsdev.loqui.whisper-server");
  assert.deepEqual(fs.readdirSync(path.join(binDir, "llama-server.app/Contents/MacOS")).sort(), [
    "libggml-metal.0.dylib",
    "libllama-server-impl.dylib",
    "libllama.0.dylib",
    "llama-server-darwin-arm64",
  ]);
  assert.deepEqual(fs.readdirSync(path.join(binDir, "whisper-server.app/Contents/MacOS")), [
    "whisper-server-darwin-arm64",
  ]);
  assert.equal(
    llama.executable,
    path.join(binDir, "llama-server.app/Contents/MacOS/llama-server-darwin-arm64")
  );

  const plist = fs.readFileSync(path.join(binDir, "llama-server.app/Contents/Info.plist"), "utf8");
  assert.match(
    plist,
    /<key>CFBundleIdentifier<\/key><string>io\.github\.snowopsdev\.loqui\.llama-server<\/string>/
  );
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>llama-server-darwin-arm64<\/string>/);
  assert.match(plist, /<key>LSBackgroundOnly<\/key><true\/>/);

  // What nothing in the closure loads stays loose; the engines are gone from bin.
  assert.deepEqual(fs.readdirSync(binDir).sort(), [
    "libllama-bench-impl.dylib",
    "libllama.dylib",
    "libonnxruntime.dylib",
    "llama-server.app",
    "whisper-server.app",
  ]);

  // @loader_path still resolves inside the bundle.
  assert.doesNotThrow(() =>
    verifyBundledSearchPaths(binDir, ["llama-server.app", "whisper-server.app"])
  );
});

test("a missing engine fails the build", (t) => {
  const binDir = tempDir(t);
  writeBin(binDir);
  fs.rmSync(path.join(binDir, "whisper-server-darwin-arm64"));
  assert.throws(
    () =>
      buildMacEngineBundle(binDir, {
        engine: "whisper-server",
        executable: "whisper-server-darwin-arm64",
        appId: "x",
      }),
    /the whisper-server engine did not ship/
  );
});

test("the bundle is sealed after its libraries, then verified", () => {
  const calls = [];
  sealMacEngineBundle(
    { bundle: "/b/llama-server.app", libraries: ["libA.dylib", "libB.dylib"] },
    (command, args) => calls.push([command, ...args].join(" "))
  );
  assert.deepEqual(calls, [
    "codesign --force --sign - /b/llama-server.app/Contents/MacOS/libA.dylib",
    "codesign --force --sign - /b/llama-server.app/Contents/MacOS/libB.dylib",
    "codesign --force --sign - /b/llama-server.app",
    "codesign --verify --strict /b/llama-server.app",
  ]);
});

test("Info.plist values are escaped", () => {
  assert.match(
    engineInfoPlist({ bundleId: "a.b", executable: "x<&>", name: "n" }),
    /<string>x&lt;&amp;&gt;<\/string>/
  );
});
