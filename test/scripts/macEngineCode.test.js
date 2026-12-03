const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
  ENGINE_ENTITLEMENTS,
  macEngineCode,
  macEngineSignIgnore,
  signMacEngineCodeAdHoc,
} = require("../../scripts/lib/mac-engine-code.cjs");
const { registerMacResourceBinariesForSigning } = require("../../scripts/afterPack");
const { machOImage } = require("./nativeImageFixtures");

const SYSTEM = ["/usr/lib/libSystem.B.dylib", "/usr/lib/libc++.1.dylib"];
const dylib = (name, deps = []) =>
  machOImage({
    filetype: 6,
    id: `@rpath/${name}`,
    dylibs: [...deps.map((d) => `@rpath/${d}`), ...SYSTEM],
    rpath: ["@loader_path"],
  });
const executable = (deps = []) =>
  machOImage({ dylibs: [...deps.map((d) => `@rpath/${d}`), ...SYSTEM], rpath: ["@loader_path"] });

// A packaged Loqui.app as afterPack leaves it after bundling the Metal engines,
// with code outside the engine sandbox around it.
function writeApp(t, { versionedOnnxRuntime = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mac-engine-code-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "Loqui.app");
  const write = (relative, data) => {
    const file = path.join(app, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const bin = "Contents/Resources/bin";
  write("Contents/MacOS/Loqui", executable());
  write(`${bin}/llama-server.app/Contents/Info.plist`, "<plist/>");
  write(
    `${bin}/llama-server.app/Contents/MacOS/llama-server-darwin-arm64`,
    executable(["libllama.0.dylib"])
  );
  write(
    `${bin}/llama-server.app/Contents/MacOS/libllama.0.dylib`,
    dylib("libllama.0.dylib", ["libggml-metal.0.dylib"])
  );
  write(
    `${bin}/llama-server.app/Contents/MacOS/libggml-metal.0.dylib`,
    dylib("libggml-metal.0.dylib")
  );
  write(`${bin}/whisper-server.app/Contents/Info.plist`, "<plist/>");
  write(`${bin}/whisper-server.app/Contents/MacOS/whisper-server-darwin-arm64`, executable());
  write(`${bin}/sherpa-onnx-ws-darwin-arm64`, executable(["libonnxruntime.dylib"]));
  write(`${bin}/sherpa-onnx-online-ws-darwin-arm64`, executable(["libonnxruntime.dylib"]));
  if (versionedOnnxRuntime) {
    write(`${bin}/libonnxruntime.1.28.2.dylib`, dylib("libonnxruntime.dylib"));
    fs.symlinkSync("libonnxruntime.1.28.2.dylib", path.join(app, bin, "libonnxruntime.dylib"));
  } else {
    write(`${bin}/libonnxruntime.dylib`, dylib("libonnxruntime.dylib"));
  }
  write(`${bin}/qdrant-darwin-arm64`, executable());
  write(`${bin}/macos-engine-launcher`, executable());
  write(`${bin}/macos-sandbox-check`, executable());
  // Outside the engine sandbox: they keep the app's entitlements.
  write(`${bin}/libsherpa-onnx-c-api.dylib`, dylib("libsherpa-onnx-c-api.dylib"));
  write(`${bin}/sherpa-onnx-diarize-darwin-arm64`, executable(["libonnxruntime.dylib"]));
  write(`${bin}/macos-globe-listener`, executable());
  write(`${bin}/meeting-aec-helper-darwin-arm64`, executable());
  write(`${bin}/MediaRemoteAdapter.framework/Versions/A/MediaRemoteAdapter`, dylib("x"));
  write(`${bin}/qdrant-darwin-arm64.txt`, "not code");
  write("Contents/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg", executable());
  return { app, bin: path.join(app, bin) };
}

const relative = (app, entries) =>
  entries.map(({ path: file, kind, entitlements }) => [
    path.relative(app, file),
    kind,
    entitlements && path.basename(entitlements),
  ]);

const ENGINE = "entitlements.engine.plist";

test("lists every file of the engine sandbox, inside out, with its entitlements", (t) => {
  const { app } = writeApp(t);
  const b = "Contents/Resources/bin";
  assert.deepEqual(relative(app, macEngineCode(app)), [
    [`${b}/llama-server.app/Contents/MacOS/libggml-metal.0.dylib`, "library", null],
    [`${b}/llama-server.app/Contents/MacOS/libllama.0.dylib`, "library", null],
    [`${b}/llama-server.app/Contents/MacOS/llama-server-darwin-arm64`, "executable", ENGINE],
    [`${b}/llama-server.app`, "bundle", ENGINE],
    [`${b}/whisper-server.app/Contents/MacOS/whisper-server-darwin-arm64`, "executable", null],
    [`${b}/whisper-server.app`, "bundle", null],
    [`${b}/libonnxruntime.dylib`, "library", null],
    [`${b}/sherpa-onnx-ws-darwin-arm64`, "executable", ENGINE],
    [`${b}/sherpa-onnx-online-ws-darwin-arm64`, "executable", ENGINE],
    [`${b}/qdrant-darwin-arm64`, "executable", null],
    [`${b}/macos-engine-launcher`, "executable", null],
    [`${b}/macos-sandbox-check`, "executable", null],
  ]);
  for (const entry of macEngineCode(app)) assert.ok(path.isAbsolute(entry.path));
});

test("the engine entitlements are disable-library-validation alone", () => {
  const plist = fs.readFileSync(ENGINE_ENTITLEMENTS, "utf8");
  assert.deepEqual(
    [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]),
    ["com.apple.security.cs.disable-library-validation"]
  );
  assert.equal([...plist.matchAll(/<key>/g)].length, 1);
});

test("a library the sherpa servers load through a symlink is listed under its real name", (t) => {
  const { app, bin } = writeApp(t, { versionedOnnxRuntime: true });
  const library = macEngineCode(app).find(({ path: file }) =>
    file.startsWith(path.join(bin, "libonnxruntime"))
  );
  assert.equal(library.path, path.join(bin, "libonnxruntime.1.28.2.dylib"));
  assert.deepEqual(library.links, [path.join(bin, "libonnxruntime.dylib")]);
  assert.equal(library.kind, "library");
});

test("a missing file of the engine sandbox is an error, not a gap", (t) => {
  for (const [missing, message] of [
    ["llama-server.app", /llama-server\.app/],
    [
      "whisper-server.app/Contents/MacOS/whisper-server-darwin-arm64",
      /whisper-server-darwin-arm64/,
    ],
    ["sherpa-onnx-online-ws-darwin-arm64", /sherpa-onnx-online-ws-darwin-arm64/],
    ["libonnxruntime.dylib", /libonnxruntime\.dylib/],
    ["qdrant-darwin-arm64", /qdrant-darwin-arm64/],
    ["macos-engine-launcher", /macos-engine-launcher/],
    ["macos-sandbox-check", /macos-sandbox-check/],
  ]) {
    const { app, bin } = writeApp(t);
    fs.rmSync(path.join(bin, missing), { recursive: true });
    assert.throws(() => macEngineCode(app), message, missing);
  }
});

// What @electron/osx-sign would sign: every binary file under Contents, and
// every .app and .framework directory (dist/cjs/util.js walkAsync), by
// absolute path.
function osxSignCandidates(app) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(file);
        if (/\.(app|framework)$/.test(entry.name)) out.push(file);
      } else out.push(file);
    }
  };
  walk(path.join(app, "Contents"));
  return out;
}

test("signIgnore matches the engine sandbox's code and nothing else", (t) => {
  for (const versionedOnnxRuntime of [false, true]) {
    const { app, bin } = writeApp(t, { versionedOnnxRuntime });
    const entries = macEngineCode(app);
    const patterns = macEngineSignIgnore(entries).map((pattern) => new RegExp(pattern));
    const ignored = osxSignCandidates(app).filter((file) => patterns.some((re) => re.test(file)));
    const bundles = entries.filter(({ kind }) => kind === "bundle").map(({ path: p }) => p);
    const expected = [
      ...entries.flatMap(({ path: file, links = [] }) => [file, ...links]),
      // Files in an engine bundle that are not code; osx-sign never signs them.
      ...bundles.map((bundle) => path.join(bundle, "Contents", "Info.plist")),
    ];
    assert.deepEqual(ignored.sort(), [...new Set(expected)].sort());
    assert.ok(!ignored.includes(path.join(bin, "qdrant-darwin-arm64.txt")));
  }
});

test("ad hoc signing gives each entry the hardened runtime and its entitlements, inside out", (t) => {
  const { app } = writeApp(t);
  const entries = macEngineCode(app);
  const calls = [];
  signMacEngineCodeAdHoc(entries, (command, args) => calls.push([command, ...args]));
  const signs = calls.filter((call) => call.includes("--sign"));
  assert.deepEqual(
    signs.map((call) => call.at(-1)),
    entries.map(({ path: file }) => file)
  );
  for (const [index, call] of signs.entries()) {
    const { entitlements } = entries[index];
    assert.deepEqual(
      call.slice(0, -1),
      [
        "codesign",
        "--force",
        "--options",
        "runtime",
        "--sign",
        "-",
        ...(entitlements ? ["--entitlements", entitlements] : []),
      ],
      call.at(-1)
    );
  }
  // Each engine bundle is checked once sealed.
  const verifies = calls.filter((call) => call.includes("--verify"));
  assert.deepEqual(
    verifies.map((call) => path.basename(call.at(-1))),
    ["llama-server.app", "whisper-server.app"]
  );
});

test("afterPack leaves the engine sandbox's code out of what electron-builder signs", (t) => {
  const { app, bin } = writeApp(t, { versionedOnnxRuntime: true });
  const entries = macEngineCode(app);
  const macConfig = { binaries: ["Contents/MacOS/extra"], signIgnore: "existing-pattern" };
  registerMacResourceBinariesForSigning(
    {
      electronPlatformName: "darwin",
      appOutDir: app,
      packager: { platformSpecificBuildOptions: macConfig },
    },
    entries
  );
  const code = new Set(entries.flatMap(({ path: file, links = [] }) => [file, ...links]));
  const bundles = entries.filter(({ kind }) => kind === "bundle").map(({ path: p }) => p);
  for (const file of macConfig.binaries) {
    assert.ok(!code.has(file), `${file} is engine code`);
    assert.ok(!bundles.some((b) => file.startsWith(`${b}/`)), `${file} is in an engine bundle`);
  }
  for (const file of [
    "Contents/MacOS/extra",
    path.join(bin, "MediaRemoteAdapter.framework"),
    path.join(bin, "macos-globe-listener"),
    path.join(bin, "sherpa-onnx-diarize-darwin-arm64"),
    path.join(bin, "libsherpa-onnx-c-api.dylib"),
    path.join(app, "Contents/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg"),
  ]) {
    assert.ok(macConfig.binaries.includes(file), `${file} is not registered`);
  }
  assert.deepEqual(macConfig.signIgnore, ["existing-pattern", ...macEngineSignIgnore(entries)]);
});

test("the CLI prints each entry with its entitlements, under the app path it was given", (t) => {
  const { app } = writeApp(t);
  const cwd = path.dirname(app);
  const output = execFileSync(
    process.execPath,
    [path.resolve(__dirname, "../../scripts/lib/mac-engine-code.cjs"), "Loqui.app"],
    { cwd, encoding: "utf8" }
  );
  const lines = output.trimEnd().split("\n");
  assert.deepEqual(
    lines,
    macEngineCode(app).map(
      ({ path: file, entitlements }) =>
        `${path.join("Loqui.app", path.relative(app, file))}\t${entitlements ?? "-"}`
    )
  );
  fs.rmSync(path.join(app, "Contents/Resources/bin/macos-sandbox-check"));
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [path.resolve(__dirname, "../../scripts/lib/mac-engine-code.cjs"), "Loqui.app"],
        { cwd, stdio: "pipe" }
      ),
    /macos-sandbox-check/
  );
});
