const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { assertArchiveWithin, fetch, pack } = require("../../scripts/ci-engine-builds.cjs");

const REPO = "owner/loqui";
const KEYS = { sherpa: "sherpa-websocket-macOS-ARM64-t-s1", qdrant: "qdrant-macOS-ARM64-t-q1" };

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A checkout whose engine build directories hold a stamp and an executable.
function builtCheckout(t) {
  const root = tempDir(t, "engine-root-");
  for (const [dir, file] of [
    [".cache/sherpa-websocket/darwin-arm64", "sherpa-onnx-ws"],
    [".cache/qdrant/darwin-arm64/out", "qdrant"],
  ]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "stamp.json"), `{"stamp":"${file}"}`);
    fs.writeFileSync(path.join(root, dir, file), "#!/bin/sh\n", { mode: 0o755 });
  }
  return root;
}

function fakeGh({
  caches = [],
  pulls = [],
  runs = [],
  commits = {},
  compares = {},
  artifacts = {},
  downloads = {},
}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === "run" && args[1] === "download") {
      const dir = args[args.indexOf("-D") + 1];
      for (const file of downloads[args[2]] || [])
        fs.copyFileSync(file, path.join(dir, path.basename(file)));
      return "";
    }
    const url = args[1];
    if (url.includes("/actions/caches?")) {
      const key = decodeURIComponent(/key=([^&]+)/.exec(url)[1]);
      assert.match(url, /ref=refs\/heads\/main/);
      return JSON.stringify({
        actions_caches: caches.filter((cache) => cache.key.startsWith(key)),
      });
    }
    if (url.includes("/pulls?state=closed&base=main")) return JSON.stringify(pulls);
    if (url.includes("/check-runs?")) {
      return JSON.stringify({
        check_runs: runs.map((run) => ({
          app: { slug: "github-actions" },
          details_url: `https://github.com/${REPO}/actions/runs/${run.id}/job/9`,
        })),
      });
    }
    const runById = /actions\/runs\/(\d+)$/.exec(url);
    if (runById) return JSON.stringify(runs.find((run) => String(run.id) === runById[1]));
    const commit = /commits\/(\w+)$/.exec(url);
    if (commit) return JSON.stringify({ parents: commits[commit[1]].map((sha) => ({ sha })) });
    const compare = /compare\/(\w+)\.\.\.(\w+)$/.exec(url);
    if (compare) return JSON.stringify({ status: compares[compare[1]] || "diverged" });
    const run = /actions\/runs\/(\d+)\/artifacts/.exec(url);
    if (run) return JSON.stringify({ artifacts: artifacts[run[1]] || [] });
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls };
}

test("a pull request packs only the engine builds main has no cache for", (t) => {
  const root = builtCheckout(t);
  const out = tempDir(t, "engine-out-");
  // main has a longer key with the same prefix, which is not the same build.
  const { gh } = fakeGh({
    caches: [{ key: KEYS.sherpa }, { key: `${KEYS.qdrant}0` }],
  });
  const packed = pack({ keys: KEYS, repo: REPO, outDir: out, root, gh, log: () => {} });
  assert.deepEqual(packed, [KEYS.qdrant]);
  assert.deepEqual(fs.readdirSync(out), [`${KEYS.qdrant}.tgz`]);
  const entries = execFileSync("tar", ["-tzf", path.join(out, `${KEYS.qdrant}.tgz`)], {
    encoding: "utf8",
  });
  assert.match(entries, /^\.cache\/qdrant\/darwin-arm64\/out\/qdrant$/m);
});

const HEAD = "h".repeat(40);
const MERGE = "m".repeat(40);
// The commit a pull request run checked out: GitHub's merge of the head into a base.
const builtOn = (number, sha) => ({
  ...ciRun,
  referenced_workflows: [
    {
      path: `${REPO}/.github/workflows/platform.yml@${sha}`,
      ref: `refs/pull/${number}/merge`,
      sha,
    },
  ],
});
const ciRun = {
  event: "pull_request",
  path: ".github/workflows/quality.yml",
  conclusion: "success",
  head_sha: HEAD,
  head_repository: { full_name: REPO },
};

function mergedSetup(t, { headRepo = REPO } = {}) {
  const built = builtCheckout(t);
  const archives = tempDir(t, "engine-archives-");
  pack({ keys: KEYS, repo: REPO, outDir: archives, root: built, gh: fakeGh({}).gh, log: () => {} });
  const files = fs.readdirSync(archives).map((file) => path.join(archives, file));
  const name = "engine-builds-macOS-ARM64";
  // Each run but #2 is newer and has the same artifact, so taking any of them fails the test.
  const runs = [
    { ...builtOn(7, "c".repeat(40)), id: 2 },
    { ...builtOn(7, "c".repeat(40)), id: 3, conclusion: "failure" },
    // The same head merged into a base main never had.
    { ...builtOn(7, "e".repeat(40)), id: 4 },
    // A fork can push the same commit.
    { ...builtOn(7, "c".repeat(40)), id: 5, head_repository: { full_name: "fork/loqui" } },
    // Another pull request with the same head.
    { ...builtOn(8, "c".repeat(40)), id: 6 },
  ];
  return fakeGh({
    pulls: [
      {
        number: 7,
        merged_at: "2026-12-02T00:00:00Z",
        merge_commit_sha: MERGE,
        head: { sha: HEAD, repo: { full_name: headRepo } },
      },
    ],
    runs,
    commits: { ["c".repeat(40)]: ["b".repeat(40), HEAD], ["e".repeat(40)]: ["x".repeat(40), HEAD] },
    compares: { ["b".repeat(40)]: "ahead" },
    artifacts: Object.fromEntries(runs.map((run) => [run.id, [{ name, expired: false }]])),
    downloads: Object.fromEntries(runs.map((run) => [run.id, files])),
  });
}

test("the push that merges a pull request restores the builds its cache missed", (t) => {
  const root = tempDir(t, "engine-main-");
  const { gh, calls } = mergedSetup(t);
  const restored = fetch({
    keys: KEYS,
    hits: { sherpa: "true", qdrant: "" },
    repo: REPO,
    sha: MERGE,
    name: "engine-builds-macOS-ARM64",
    root,
    gh,
    log: () => {},
  });
  assert.deepEqual(restored, ["qdrant"]);
  const binary = path.join(root, ".cache/qdrant/darwin-arm64/out/qdrant");
  assert.equal(fs.statSync(binary).mode & 0o111, 0o111, "stays executable");
  assert.equal(fs.existsSync(path.join(root, ".cache/sherpa-websocket")), false);
  const downloads = calls.filter((args) => args[0] === "run");
  assert.deepEqual(
    downloads.map((args) => args[2]),
    ["2"]
  );
});

test("nothing is fetched when every cache hit or the merge came from a fork", (t) => {
  const root = tempDir(t, "engine-main-");
  const hit = mergedSetup(t);
  const options = { keys: KEYS, repo: REPO, sha: MERGE, root, log: () => {} };
  assert.deepEqual(fetch({ ...options, hits: { sherpa: "true", qdrant: "true" }, gh: hit.gh }), []);
  assert.deepEqual(hit.calls, []);
  const fork = mergedSetup(t, { headRepo: "fork/loqui" });
  assert.deepEqual(fetch({ ...options, hits: {}, gh: fork.gh }), []);
  assert.equal(
    fork.calls.some((args) => args[0] === "run"),
    false
  );
});

test("an archive with entries outside its engine's directory is refused", (t) => {
  const dir = tempDir(t, "engine-bad-");
  fs.mkdirSync(path.join(dir, ".cache/qdrant/darwin-arm64/out"), { recursive: true });
  fs.writeFileSync(path.join(dir, "evil"), "x");
  const file = path.join(dir, "bad.tgz");
  execFileSync("tar", ["-czf", file, "-C", dir, ".cache/qdrant/darwin-arm64/out", "evil"]);
  assert.throws(
    () => assertArchiveWithin(file, ".cache/qdrant/darwin-arm64/out"),
    /entry outside .*: evil/
  );
});

test("an archive whose listing runs past a megabyte is still checked", (t) => {
  const dir = tempDir(t, "engine-big-");
  const engine = ".cache/sherpa-websocket";
  const files = path.join(dir, engine, "src", "x".repeat(100));
  fs.mkdirSync(files, { recursive: true });
  for (let i = 0; i < 9000; i++) fs.writeFileSync(path.join(files, `file-${i}.cc`), "");
  const file = path.join(dir, "big.tgz");
  execFileSync("tar", ["-czf", file, "-C", dir, engine]);
  assert.doesNotThrow(() => assertArchiveWithin(file, engine));
});
