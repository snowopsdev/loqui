// Stand-ins for the macOS engine sandbox, for tests that run on any platform.
// LAUNCHER follows the real launcher's protocol on fd 3 and CHECK prints a
// sandbox report; FAKE_LAUNCHER and FAKE_CHECK pick how each misbehaves.
// Every launch appends its arguments to $FAKE_LOG.launcher.
const fs = require("node:fs");
const path = require("node:path");

const LAUNCHER = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG.launcher"
cd "$2" || exit 70
shift 3
while [ "$1" != "--" ]; do shift; done
shift
case "$FAKE_LAUNCHER" in
  no-sandbox) echo "launcher: sandbox_init_with_parameters failed: denied" >&2; exit 70 ;;
  wrong-pid) echo "sandboxed 1" >&3 ;;
  *) echo "sandboxed $$" >&3 ;;
esac
read -r line <&3 || exit 71
[ "$line" = exec ] || exit 71
if [ "$FAKE_LAUNCHER" = exec-fail ]; then echo "exec-failed No such file or directory" >&3; exit 72; fi
exec 3>&-
exec "$@"
`;

const CHECK = `#!/bin/sh
if [ "$FAKE_CHECK" = slow ]; then sleep 1; fi
if [ "$FAKE_CHECK" = fail ]; then echo "no such process: $1" >&2; exit 2; fi
echo "sandboxed=yes"
if [ "$FAKE_CHECK" = loose ]; then echo "network-outbound(no filter)=allowed"; else echo "network-outbound(no filter)=denied"; fi
echo "network-bind(no filter)=denied"
echo "network-inbound(no filter)=denied"
echo "mach-lookup(no filter)=denied"
echo "file-read-data(no filter)=denied"
echo "file-write-data(no filter)=denied"
echo "process-fork(no filter)=denied"
`;

// The NAME=value parameters of one logged launch.
function launchParams(launch) {
  return Object.fromEntries(
    launch
      .split(" -- ")[0]
      .split(" ")
      .filter((arg) => /^[A-Z]+=/.test(arg))
      .map((arg) => arg.split(/=(.*)/s).slice(0, 2))
  );
}

// resolveBundledBinary prefers the checkout's resources/bin to the packaged
// Resources folder, so on a Mac checkout with the real launcher and check built
// it would find those instead of the stand-ins. Call this before engineSandbox
// loads (it keeps the function it was given) so that both come only from
// process.resourcesPath, where the tests put the stand-ins.
function resolveSandboxToolsFromResources() {
  const engineSandbox = path.join(__dirname, "../../../src/helpers/engineSandbox.js");
  if (require.cache[engineSandbox]) throw new Error("engineSandbox is already loaded");
  const binaryResolver = require("../../../src/helpers/binaryResolver");
  const resolve = binaryResolver.resolveBundledBinary;
  binaryResolver.resolveBundledBinary = (name, ...rest) => {
    if (name !== "macos-engine-launcher" && name !== "macos-sandbox-check") {
      return resolve(name, ...rest);
    }
    const file = process.resourcesPath && path.join(process.resourcesPath, "bin", name);
    return file && fs.existsSync(file) ? file : null;
  };
}

// A sandboxed engine gets only an allowlist of the environment; the stand-ins
// take their settings from it, so add those.
function passFakeSettings(engineSandbox) {
  for (const name of ["FAKE_LOG", "FAKE_LAUNCHER", "FAKE_ENGINE"]) {
    engineSandbox.SANDBOXED_ENV.add(name);
  }
}

// Records each socket directory the manager opens, to show none is left behind.
function watchSocketDirs(manager) {
  const dirs = [];
  const open = manager._openListener.bind(manager);
  manager._openListener = async (...args) => {
    await open(...args);
    if (manager.socketDir) dirs.push(manager.socketDir);
  };
  return dirs;
}

module.exports = {
  CHECK,
  LAUNCHER,
  launchParams,
  passFakeSettings,
  resolveSandboxToolsFromResources,
  watchSocketDirs,
};
