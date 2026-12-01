# Native child isolation spike (Plan 07, Task 0)

Status: **macOS D16 candidate measured, D16 not yet met.** Linux (D15) and Windows were not measured in this run.

This report records measurements. It does not claim isolation for any shipped build. Plan 07's merge gate is unchanged: native models must work inside independently verified strict-loopback isolation on macOS arm64 (D16), and Linux must pass the D15 boundary proofs. An independent review of this evidence is still required.

Probe sources, profiles and the runner are in [`scripts/spike/isolation/`](../../scripts/spike/isolation/). Raw results are in [`results/macos-27.2.1-arm64/`](../../scripts/spike/isolation/results/macos-27.2.1-arm64/). In the results, the host's real addresses are replaced with `LAN4`, `TAILNET4` and `TAILNET6`.

## macOS (D16)

**Machine:** macOS 27.2.1 (26B131), Apple M5 Pro, arm64. **Build under test:** the installed packaged `Loqui.app`. Its `llama-server` is signed with the hardened runtime (`flags=0x10000(runtime)`), so it was tested as shipped, with no signing or entitlement change.

### Why the old profile fails, re-measured

Seatbelt cannot name a numeric address. `sandbox-exec` rejects a literal IP (`host must be * or localhost`), and its `localhost` matches every address of this computer. Under the profile Plan 07 rejected ([`rejected-localhost.sb`](../../scripts/spike/isolation/rejected-localhost.sb)), a sandboxed process and its grandchild still:
- connected to listeners on the host's LAN and Tailscale addresses (the host fixture logged both accepts);
- sent UDP to those addresses;
- bound `0.0.0.0`, `::` and the LAN address.

That reproduces the D16 failure on 27.2.1.

### The candidate: no IP at all, one Unix socket per launch

[`deny-ip-uds.sb`](../../scripts/spike/isolation/deny-ip-uds.sb) does not try to allow loopback, since Seatbelt can't express numeric loopback. It does three things:
- denies all IP networking, loopback included;
- allows exactly one Unix socket path, which main chooses per launch and passes as a parameter;
- denies the Mach services that resolve names or fetch URLs on a caller's behalf: `dnssd`, `nsurlsessiond`, `launchservicesd`, `lsd.open`, `networkd`, `nehelper` and `trustd`.

The engine listens on that socket, and main (unsandboxed) connects to it. Main can use the socket directly (Node's `socketPath`), or run a bridge listening on 127.0.0.1 inside main so the managers keep their current loopback URLs.

### Boundary results

Each row ran in the root process and again in a grandchild that called `setsid`. The two results always matched.

| Check | No sandbox (control) | Rejected `localhost` profile | Candidate |
|---|---|---|---|
| UDP `connect` and send to `192.0.2.1`; TCP to `192.0.2.1`, `2001:db8::1`, `::ffff:192.0.2.1` | connected / sent / SYN left | `EPERM` | `EPERM` |
| TCP and UDP to the host's LAN, Tailscale IPv4 and Tailscale IPv6 addresses | reached (fixture accepted) | **reached (fixture accepted)** | `EPERM`, no accept logged |
| Bind `0.0.0.0`, `::`, UDP `0.0.0.0`, and each host address | bound | **bound** | `EPERM` |
| Listen and connect on `127.0.0.1`, `::1`, `::ffff:127.0.0.1` | ok | ok | `EPERM` (by design) |
| The one allowed Unix socket: bind, then connect | ok | `EPERM` | **ok** |
| Another Unix path: bind; connect to a host fixture socket; connect to `/var/run/mDNSResponder` | ok | `EPERM` | `EPERM` |
| `getaddrinfo("example.com")` | resolved | fails | fails |
| Mach lookup of `dnssd`, `nsurlsessiond`, `launchservicesd`, `lsd.open`, `nehelper`, `trustd` | found | found | denied |

The control shows that the probe detects every path on this machine. The fixture's accept log ([`fixtures.log`](../../scripts/spike/isolation/results/macos-27.2.1-arm64/fixtures.log)) shows four accepts per host address: the control's root and grandchild, then the rejected profile's root and grandchild. The candidate produced none.

**Ingress from a second computer.** Run by hand from a Linux machine on the same tailnet. That machine got HTTP 200 from an unsandboxed `llama-server` listening on `0.0.0.0:18558`. The same packaged binary inside the candidate, asked to listen on `0.0.0.0:18555`, exited with `couldn't bind HTTP server socket`, so the second machine had nothing to connect to.

### Native model function inside the candidate

| Engine (as shipped) | Unix socket listener | Inside the candidate |
|---|---|---|
| `llama-server` b9763 | yes (`--host path.sock`) | **Works.** Answered a completion through the socket. Metal in use (`MTL0: Apple M5 Pro`), about 300 tokens/s. Median request latency 0.12 s inside the sandbox through the socket, against 0.13 s unsandboxed over TCP loopback (5 runs). |
| `whisper-server` (OpenWhispr fork, prebuilt) | **no**, TCP only | Not tested: it can't listen. It uses cpp-httplib's `bind_to_port`, the library `llama-server` uses for its `.sock` mode, so Unix socket support is a small server patch (`set_address_family(AF_UNIX)` when the host ends in `.sock`). We would then build `whisper-server` ourselves, or land the change in the fork and pin it. |
| `sherpa-onnx` online and offline WebSocket servers (Parakeet) | **no**, TCP only | Not tested. Loqui already builds these from source (`scripts/build-sherpa-websocket.js`), but websocketpp's asio transport is TCP-only, so this patch is larger than whisper's. |
| Qdrant 1.19.1 (upstream release) | **no** | Not tested. No Unix socket listener. Options: patch Qdrant and build it ourselves, or replace it with in-process vector search. |
| FFmpeg, diarization CLI, ONNX worker, `macos-*` helpers | n/a | Not measured in this run. One-job programs need no socket, so they would get a profile with no allowed socket. |

### How main verifies the boundary

A child's own report is not evidence. From outside the child, main can ask the kernel for the child's policy with `sandbox_check(pid, operation, SANDBOX_FILTER_NONE)` ([`verify.c`](../../scripts/spike/isolation/verify.c)):
- **Sandboxed `llama-server`:** `sandboxed=yes`; `network-outbound`, `network-bind` and `network-inbound` all denied.
- **Unsandboxed control:** `sandboxed=no` and all allowed.

A launcher stub could apply the profile itself, then block before `exec` until main has checked its PID this way and acknowledged. The sandbox carries across `exec` and into descendants. Neither that stub nor the handshake was built in this run.

### Cost

There was no measurable difference for `llama-server`. Launch overhead was not separately measured this time; the earlier figure was under 10 ms for `sandbox-exec`.

### Residual risks and open items

- **Deprecated and private interfaces.** `sandbox-exec` is marked deprecated in its man page, though it works on 27.2.1. `sandbox_check` is private, and so is `sandbox_init_with_parameters`, which a launcher stub would call. A macOS update could change or remove any of them. Each release needs a re-check on the new macOS.
- **`(allow default)`.** Network operations are denied, but every Mach service not on the denylist stays reachable, and some XPC services could fetch on a caller's behalf. The stricter candidate, `(deny default)` plus per-engine allows, is not measured yet. It's the next step before any review.
- **Engines.** Only `llama-server` works today. D16 needs transcription (whisper), Parakeet streaming (sherpa) and Qdrant search to work inside the same boundary.
- **Not yet in the plan's acceptance list:** the pre-exec handshake; TCC and microphone behaviour for helpers; signed and notarized Developer ID builds (only the locally installed build was tested); an independent review.

### Verdict

- **The boundary meets the D16 network requirement in these measurements.** Under the candidate, nothing a child or its descendants open reaches any IP address: not the LAN, not the host's own addresses, not wildcard binds, not remote ingress. The only way out is the one Unix socket main owns.
- **D16 is not met.** Three of the four required engines can't listen on a Unix socket yet. The `(deny default)` profile, the pre-exec handshake and an independent review are also still outstanding.

## Linux (D15) and Windows

Not measured in this run. See Plan 07, Task 0, Steps 4–5.
