const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  PATCH_PATH,
  PROTOC_URL,
  QDRANT_TAG,
  SOURCE_COMMITS,
  SOURCE_URL,
  buildEnvironment,
  buildQdrant,
  cargoBuildArgs,
  computeBuildStamp,
} = require("../../scripts/build-qdrant");
const { verifyMacQdrant } = require("../../scripts/afterPack");
const {
  QDRANT_UNIX_SOCKET_MARKER,
  isUnixSocketQdrantBinary,
} = require("../../src/helpers/qdrantRelease");
const { machOImage } = require("./nativeImageFixtures");
const manifest = require("../../runtime-assets.json");

test("the pinned Qdrant tag's source archive and protoc are checksummed in runtime-assets.json", () => {
  assert.equal(QDRANT_TAG, manifest.releases["qdrant/qdrant"].tag);
  assert.ok(SOURCE_URL.endsWith(`/archive/${SOURCE_COMMITS[QDRANT_TAG]}.tar.gz`));
  const source = manifest.assets.find((entry) => entry.url === SOURCE_URL);
  assert.ok(source, SOURCE_URL);
  assert.equal(source.hashKind, "tar-contents-v1");
  assert.equal(source.revision, SOURCE_COMMITS[QDRANT_TAG]);
  assert.equal(source.license, "Apache-2.0");
  const protoc = manifest.assets.find((entry) => entry.url === PROTOC_URL);
  assert.ok(protoc, PROTOC_URL);
  assert.match(protoc.sha256, /^[0-9a-f]{64}$/);
  // macOS no longer ships the upstream TCP-only release build.
  assert.ok(!JSON.stringify(manifest).includes("qdrant-aarch64-apple-darwin"));
});

test("cargo builds upstream's release binary for Apple silicon with Cargo.lock enforced", () => {
  assert.deepEqual(cargoBuildArgs(3), [
    "build",
    "--release",
    "--locked",
    "--bin",
    "qdrant",
    "--target",
    "aarch64-apple-darwin",
    "--jobs",
    "3",
  ]);
  const environment = buildEnvironment({ sourceDir: "/w/src", cargoHome: "/w/cargo" });
  // Rust's default minimum macOS, as upstream's: setting it breaks the proc-macro builds.
  assert.ok(!("MACOSX_DEPLOYMENT_TARGET" in environment));
  assert.deepEqual(environment.CARGO_ENCODED_RUSTFLAGS.split("\x1f"), [
    "--remap-path-prefix=/w/src=qdrant",
    "--remap-path-prefix=/w/cargo=cargo",
  ]);
});

test("the patch adds the Unix socket listener to Qdrant's REST server only", () => {
  const patch = fs.readFileSync(PATCH_PATH, "utf8");
  const files = [...patch.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(files, ["src/actix/mod.rs", "src/settings.rs"]);
  assert.ok(patch.includes("server.bind_uds(socket_path)"));
  assert.ok(patch.includes(`log::info!("${QDRANT_UNIX_SOCKET_MARKER}{socket_path}")`));
  assert.ok(patch.includes("pub unix_socket_path: Option<String>"));
  assert.ok(!/^-(?!--)/m.test(patch), "the patch removes nothing");
});

test("the build stamp changes with the patch, the builder, the pins, the flags and the environment", () => {
  const base = {
    cargoArgs: ["build", "--release"],
    environment: { CARGO_ENCODED_RUSTFLAGS: "--remap-path-prefix=/a=qdrant" },
    patch: Buffer.from("patch"),
    builder: Buffer.from("builder"),
    sourceAsset: { url: SOURCE_URL, sha256: "a".repeat(64) },
    protocAsset: { url: PROTOC_URL, sha256: "c".repeat(64) },
  };
  const stamp = computeBuildStamp(base);
  assert.equal(computeBuildStamp({ ...base }), stamp);
  for (const change of [
    { patch: Buffer.from("patch2") },
    { builder: Buffer.from("builder2") },
    { sourceAsset: { url: SOURCE_URL, sha256: "b".repeat(64) } },
    { protocAsset: { url: PROTOC_URL, sha256: "d".repeat(64) } },
    { cargoArgs: ["build"] },
    { environment: { CARGO_ENCODED_RUSTFLAGS: "--remap-path-prefix=/b=qdrant" } },
  ])
    assert.notEqual(computeBuildStamp({ ...base, ...change }), stamp, JSON.stringify(change));
});

test("Qdrant is built from source for Apple silicon Macs only", async () => {
  await assert.rejects(buildQdrant({ platformArch: "linux-x64" }), /for darwin-arm64 only/);
});

test("afterPack refuses a macOS Qdrant without the Unix socket patch", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterpack-qdrant-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "qdrant-darwin-arm64");
  assert.throws(
    () => verifyMacQdrant(dir, "darwin-arm64"),
    /is missing or not the Unix socket build/
  );
  fs.writeFileSync(binary, machOImage({ appendix: Buffer.from("Qdrant HTTP listening on ") }));
  assert.equal(isUnixSocketQdrantBinary(binary), false);
  assert.throws(() => verifyMacQdrant(dir, "darwin-arm64"), /not the Unix socket build/);
  fs.writeFileSync(binary, machOImage({ appendix: Buffer.from(QDRANT_UNIX_SOCKET_MARKER) }));
  assert.doesNotThrow(() => verifyMacQdrant(dir, "darwin-arm64"));
});
