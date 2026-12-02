// Stand-ins for the macOS engine sandbox, for tests that run on any platform.
// LAUNCHER follows the real launcher's protocol on fd 3 and CHECK prints a
// sandbox report; FAKE_LAUNCHER and FAKE_CHECK pick how each misbehaves.
// Every launch appends its arguments to $FAKE_LOG.launcher.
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
echo "sandboxed=yes"
if [ "$FAKE_CHECK" = loose ]; then echo "network-outbound(no filter)=allowed"; else echo "network-outbound(no filter)=denied"; fi
echo "network-bind(no filter)=denied"
echo "network-inbound(no filter)=denied"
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

module.exports = { CHECK, LAUNCHER, launchParams };
