const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// The managers reach for electron at load time; stub what they touch.
require.cache[require.resolve("electron")] = {
  exports: {
    app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isPackaged: false },
    net: {},
  },
};

const ParakeetManager = require("../../src/helpers/parakeet.js");
const DiarizationManager = require("../../src/helpers/diarization.js");

// Windows never hands bzip2 archives to system tar, so these JS fallbacks are its only path.
const fallbacks = [
  ["parakeet", ParakeetManager, "_runTarExtract"],
  ["diarization", DiarizationManager, "_extractTarBz2"],
];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar-bz2-fallback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const model = path.join(dir, "src", "model");
  fs.mkdirSync(model, { recursive: true });
  fs.writeFileSync(path.join(model, "tokens.txt"), "tokens\n");
  fs.writeFileSync(path.join(model, "model.onnx"), Buffer.alloc(256 * 1024, 7));
  const archive = path.join(dir, "model.tar.bz2");
  try {
    execFileSync("tar", ["-cjf", archive, "-C", path.join(dir, "src"), "model"]);
  } catch {
    return null;
  }
  return { dir, archive };
}

const noSystemTar = {
  _runSystemTar: async () => {
    throw new Error("system tar unavailable");
  },
};

for (const [name, Manager, method] of fallbacks) {
  test(`${name} JS bzip2 fallback extracts every file`, async (t) => {
    const f = fixture(t);
    if (!f) return t.skip("system tar cannot write bzip2 here");
    const dest = fs.mkdtempSync(path.join(f.dir, "out-"));
    await Manager.prototype[method].call(noSystemTar, f.archive, dest);
    assert.equal(fs.readFileSync(path.join(dest, "model", "tokens.txt"), "utf8"), "tokens\n");
    assert.equal(fs.statSync(path.join(dest, "model", "model.onnx")).size, 256 * 1024);
  });

  test(`${name} JS bzip2 fallback rejects a truncated archive`, async (t) => {
    const f = fixture(t);
    if (!f) return t.skip("system tar cannot write bzip2 here");
    const bytes = fs.readFileSync(f.archive);
    fs.writeFileSync(f.archive, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const dest = fs.mkdtempSync(path.join(f.dir, "out-"));
    await assert.rejects(Manager.prototype[method].call(noSystemTar, f.archive, dest));
  });
}
