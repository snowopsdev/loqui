// Lets the push that merges a pull request reuse the engines its CI compiled.
//
// GitHub keeps a pull request's caches to that pull request, so main used to
// compile Qdrant (about 55 minutes on the macOS runner), whisper-server and the
// sherpa-onnx servers again from the same inputs after every merge that changed
// them. Now a pull request from this repository uploads the engine builds that
// main has no cache for. The push that merges it restores the builds its cache
// lacks from that pull request's CI run for the merged commit, and its cache
// then keeps them for later runs. Each build script still checks its stamp
// against the current inputs, rebuilding on any difference, and verifies the
// binary as it does for a cached build.
//
//   pack   DIR   (pull request) tar each engine build main has no cache for into DIR
//   fetch        (push to main) restore missing engine builds from the merged pull request
//
// ENGINE_KEYS is a JSON object of engine id to cache key (the engines this
// platform builds); fetch also reads ENGINE_HITS, the cache-hit output of each.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
// The cached directory of each engine, as platform.yml caches it.
const ENGINE_DIRS = {
  sherpa: ".cache/sherpa-websocket",
  whisper: ".cache/whisper-server",
  qdrant: ".cache/qdrant/darwin-arm64/out",
};
const MAIN_REF = "refs/heads/main";
const WORKFLOW = "quality.yml";

const runGh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const ghJson = (gh, args) => JSON.parse(gh(["api", ...args]));

function artifactName(env = process.env) {
  return `engine-builds-${env.RUNNER_OS}-${env.RUNNER_ARCH}`;
}

function engineDir(id) {
  const dir = ENGINE_DIRS[id];
  if (!dir) throw new Error(`Unknown engine: ${id}`);
  return dir;
}

// Whether main's cache already holds this exact key (the API matches prefixes).
function mainHasCache(gh, repo, key) {
  const query = `repos/${repo}/actions/caches?key=${encodeURIComponent(key)}&ref=${MAIN_REF}`;
  return ghJson(gh, [query]).actions_caches.some((cache) => cache.key === key);
}

function pack({ keys, repo, outDir, root = ROOT, gh = runGh, log = console.log }) {
  fs.mkdirSync(outDir, { recursive: true });
  const packed = [];
  for (const [id, key] of Object.entries(keys)) {
    const dir = engineDir(id);
    if (!fs.existsSync(path.join(root, dir))) continue;
    let onMain = false;
    try {
      onMain = mainHasCache(gh, repo, key);
    } catch (error) {
      log(`Could not check main's cache for ${key}; packing it: ${error.message}`);
    }
    if (onMain) {
      log(`main already caches ${key}`);
      continue;
    }
    execFileSync("tar", ["-czf", path.join(outDir, `${key}.tgz`), "-C", root, dir]);
    log(`Packed ${dir} as ${key}`);
    packed.push(key);
  }
  return packed;
}

// The pull request this push to main merged, if it came from this repository.
// GitHub indexes a merge commit's pull requests only after a delay, so this
// reads the recently closed ones, which carry their merge commit at once.
function mergedPullRequest(gh, repo, sha) {
  const query = `repos/${repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=30`;
  return (
    ghJson(gh, [query]).find(
      (pull) =>
        pull.merged_at && pull.merge_commit_sha === sha && pull.head?.repo?.full_name === repo
    ) || null
  );
}

// Whether this run built the merged pull request on a base already in main.
// A pull_request run builds GitHub's merge of the head into the base as the
// base was then; GitHub records that commit as the run's platform.yml ref. A
// run for the same head against another base, or for another pull request,
// built a tree main never had, so it does not count.
function builtFromMain(gh, repo, run, pull, mergeSha) {
  const workflow = (run.referenced_workflows || []).find((ref) =>
    ref.path?.startsWith(`${repo}/.github/workflows/platform.yml@`)
  );
  if (workflow?.ref !== `refs/pull/${pull.number}/merge` || !workflow.sha) return false;
  const parents = ghJson(gh, [`repos/${repo}/commits/${workflow.sha}`]).parents.map((p) => p.sha);
  if (parents.length !== 2 || parents[1] !== pull.head.sha) return false;
  const compare = ghJson(gh, [`repos/${repo}/compare/${parents[0]}...${mergeSha}`]);
  return compare.status === "ahead" || compare.status === "identical";
}

// Successful CI runs of the merged pull request's head that built it on main,
// newest first. They are found through the commit's check runs: the run list's
// filters lag behind new runs. A fork can open a pull request with the same
// commit, so only runs from this repository count.
function pullRequestRuns(gh, repo, pull, mergeSha) {
  const headSha = pull.head.sha;
  const checks = ghJson(gh, [`repos/${repo}/commits/${headSha}/check-runs?per_page=100`]);
  const ids = new Set(
    checks.check_runs
      .filter((check) => check.app?.slug === "github-actions")
      .map((check) => /\/actions\/runs\/(\d+)\//.exec(check.details_url || "")?.[1])
      .filter(Boolean)
  );
  return [...ids]
    .map((id) => ghJson(gh, [`repos/${repo}/actions/runs/${id}`]))
    .filter(
      (run) =>
        run.event === "pull_request" &&
        run.path === `.github/workflows/${WORKFLOW}` &&
        run.conclusion === "success" &&
        run.head_sha === headSha &&
        run.head_repository?.full_name === repo &&
        builtFromMain(gh, repo, run, pull, mergeSha)
    )
    .sort((a, b) => b.id - a.id);
}

// Every entry of the archive must be the engine's directory or inside it.
// sherpa's cache keeps its source tree, so its listing runs to megabytes.
function assertArchiveWithin(file, dir) {
  const entries = execFileSync("tar", ["-tzf", file], { encoding: "utf8", maxBuffer: 256 << 20 })
    .split("\n")
    .filter(Boolean);
  for (const entry of entries) {
    const name = path.posix.normalize(entry.replace(/^\.\//, ""));
    if (name !== dir && name !== `${dir}/` && !name.startsWith(`${dir}/`)) {
      throw new Error(`${path.basename(file)} has an entry outside ${dir}: ${entry}`);
    }
  }
}

function restore({ keys, ids, downloaded, root = ROOT, log = console.log }) {
  const restored = [];
  for (const id of ids) {
    const file = path.join(downloaded, `${keys[id]}.tgz`);
    if (!fs.existsSync(file)) {
      log(`The pull request did not build ${keys[id]}`);
      continue;
    }
    const dir = engineDir(id);
    assertArchiveWithin(file, dir);
    fs.rmSync(path.join(root, dir), { recursive: true, force: true });
    try {
      execFileSync("tar", ["-xzf", file, "-C", root]);
    } catch (error) {
      // A partial directory could hold a stamp without its binaries.
      fs.rmSync(path.join(root, dir), { recursive: true, force: true });
      throw error;
    }
    log(`Restored ${dir} from the pull request's build`);
    restored.push(id);
  }
  return restored;
}

function fetch({
  keys,
  hits,
  repo,
  sha,
  name = artifactName(),
  root = ROOT,
  gh = runGh,
  log = console.log,
}) {
  const ids = Object.keys(keys).filter((id) => hits[id] !== "true");
  if (ids.length === 0) return [];
  const pull = mergedPullRequest(gh, repo, sha);
  if (!pull) {
    log(`${sha} did not merge a pull request from ${repo}; nothing to reuse`);
    return [];
  }
  for (const run of pullRequestRuns(gh, repo, pull, sha)) {
    const artifacts = ghJson(gh, [
      `repos/${repo}/actions/runs/${run.id}/artifacts?name=${encodeURIComponent(name)}`,
    ]).artifacts.filter((artifact) => artifact.name === name && !artifact.expired);
    if (artifacts.length === 0) continue;
    const downloaded = fs.mkdtempSync(path.join(os.tmpdir(), "engine-builds-"));
    try {
      gh(["run", "download", String(run.id), "-R", repo, "-n", name, "-D", downloaded]);
      log(`Using the engine builds of #${pull.number}'s run ${run.id}`);
      return restore({ keys, ids, downloaded, root, log });
    } finally {
      fs.rmSync(downloaded, { recursive: true, force: true });
    }
  }
  log(`No run of #${pull.number} that built it on main uploaded engine builds; compiling`);
  return [];
}

if (require.main === module) {
  const [command, outDir] = process.argv.slice(2);
  const keys = JSON.parse(process.env.ENGINE_KEYS || "{}");
  const repo = process.env.GITHUB_REPOSITORY;
  try {
    if (command === "pack") {
      const packed = pack({ keys, repo, outDir });
      if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, `count=${packed.length}\n`);
      }
    } else if (command === "fetch") {
      const hits = JSON.parse(process.env.ENGINE_HITS || "{}");
      fetch({ keys, hits, repo, sha: process.env.GITHUB_SHA });
    } else {
      throw new Error("usage: ci-engine-builds.cjs pack DIR | fetch");
    }
  } catch (error) {
    // Reuse only saves time: without it the engines compile as before.
    console.log(`::warning::Engine build reuse skipped: ${error.message}`);
  }
}

module.exports = {
  ENGINE_DIRS,
  artifactName,
  assertArchiveWithin,
  builtFromMain,
  fetch,
  mainHasCache,
  mergedPullRequest,
  pack,
  pullRequestRuns,
  restore,
};
