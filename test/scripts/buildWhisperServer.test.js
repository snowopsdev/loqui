const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  PATCH_PATH,
  SOURCE_COMMITS,
  SOURCE_URL,
  cmakeConfigureArgs,
  computeBuildStamp,
} = require("../../scripts/build-whisper-server");
const { verifyMacWhisperServer } = require("../../scripts/afterPack");
const { verifyStandaloneMacImage: verifyImage } = require("../../scripts/lib/native-image");
const {
  WHISPER_CPP_TAG,
  WHISPER_UNIX_SOCKET_MARKER,
  isUnixSocketWhisperBinary,
} = require("../../src/helpers/whisperCppRelease");
const { fatMachOImage, machOImage } = require("./nativeImageFixtures");
const manifest = require("../../runtime-assets.json");
const builderConfig = require("../../electron-builder.json");

test("the pinned OpenWhispr tag's source archive is checksummed in runtime-assets.json", () => {
  assert.ok(SOURCE_URL.endsWith(`/archive/${SOURCE_COMMITS[WHISPER_CPP_TAG]}.tar.gz`));
  const asset = manifest.assets.find((entry) => entry.url === SOURCE_URL);
  assert.ok(asset, SOURCE_URL);
  assert.equal(asset.hashKind, "tar-contents-v1");
  assert.equal(asset.revision, SOURCE_COMMITS[WHISPER_CPP_TAG]);
  assert.equal(asset.license, "MIT");
  // macOS no longer ships OpenWhispr's TCP-only release build.
  assert.ok(
    !manifest.assets.some((entry) => entry.url.endsWith("whisper-server-darwin-arm64.zip"))
  );
});

test("configure arguments are OpenWhispr's arm64 flags, for any Apple silicon Mac", () => {
  const args = cmakeConfigureArgs("/src", "/build");
  for (const arg of [
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    "-DGGML_BLAS=OFF",
    "-DWHISPER_METAL=ON",
    "-DGGML_METAL=ON",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DGGML_NATIVE=OFF",
    "-DGGML_OPENMP=OFF",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${builderConfig.mac.minimumSystemVersion}`,
  ])
    assert.ok(args.includes(arg), arg);
  assert.ok(args.some((arg) => arg.includes("-ffile-prefix-map=/src=whisper.cpp")));
});

test("the patch adds the Unix socket listener to whisper-server only", () => {
  const patch = fs.readFileSync(PATCH_PATH, "utf8");
  const files = [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(files, ["examples/server/server.cpp"]);
  assert.ok(patch.includes("set_address_family(AF_UNIX)"));
  assert.ok(patch.includes(`"\\n${WHISPER_UNIX_SOCKET_MARKER}%s\\n\\n"`));
});

test("the build stamp changes with the patch, the builder, the pin and the flags", () => {
  const base = {
    configureArgs: ["-S", "/src"],
    patch: Buffer.from("patch"),
    builder: Buffer.from("builder"),
    sourceAsset: { url: SOURCE_URL, sha256: "a".repeat(64) },
  };
  const stamp = computeBuildStamp(base);
  assert.equal(computeBuildStamp({ ...base }), stamp);
  for (const change of [
    { patch: Buffer.from("patch2") },
    { builder: Buffer.from("builder2") },
    { sourceAsset: { url: SOURCE_URL, sha256: "b".repeat(64) } },
    { configureArgs: ["-S", "/other"] },
  ])
    assert.notEqual(computeBuildStamp({ ...base, ...change }), stamp, JSON.stringify(change));
});

test("the built server may load only macOS's own libraries, as one arm64 image", () => {
  const system = [
    "/usr/lib/libc++.1.dylib",
    "/usr/lib/libSystem.B.dylib",
    "/System/Library/Frameworks/Metal.framework/Versions/A/Metal",
    "/System/Library/Frameworks/Accelerate.framework/Versions/A/Accelerate",
  ];
  assert.doesNotThrow(() => verifyImage(machOImage({ dylibs: system })));
  assert.throws(
    () =>
      verifyImage(machOImage({ dylibs: [...system, "/opt/homebrew/opt/libomp/lib/libomp.dylib"] })),
    /loads \/opt\/homebrew\/opt\/libomp\/lib\/libomp.dylib, which is not part of macOS/
  );
  assert.throws(
    () => verifyImage(machOImage({ dylibs: ["@rpath/libwhisper.1.dylib"] })),
    /not part of macOS/
  );
  assert.throws(
    () => verifyImage(machOImage({ dylibs: system, rpath: ["@loader_path"] })),
    /has search paths @loader_path/
  );
  assert.throws(
    () =>
      verifyImage(fatMachOImage([machOImage({ arch: "x86_64" }), machOImage({ arch: "arm64" })])),
    /has architectures x86_64, arm64/
  );
  assert.throws(() => verifyImage(Buffer.from("not an image")), /not a Mach-O image/);
});

test("afterPack refuses a macOS whisper-server without the Unix socket patch", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterpack-whisper-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "whisper-server-darwin-arm64");
  assert.throws(
    () => verifyMacWhisperServer(dir, "darwin-arm64"),
    /is missing or not the Unix socket build/
  );
  fs.writeFileSync(
    binary,
    machOImage({ appendix: Buffer.from("\0whisper server listening at http://%s:%d\0") })
  );
  assert.equal(isUnixSocketWhisperBinary(binary), false);
  assert.throws(() => verifyMacWhisperServer(dir, "darwin-arm64"), /not the Unix socket build/);
  fs.writeFileSync(
    binary,
    machOImage({ appendix: Buffer.from(`\0\n${WHISPER_UNIX_SOCKET_MARKER}%s\n\n\0`) })
  );
  assert.doesNotThrow(() => verifyMacWhisperServer(dir, "darwin-arm64"));
});
