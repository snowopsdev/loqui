# Native child isolation spike (Plan 07, Task 0)

Status: **macOS D16 candidate measured, and all four engines work inside it with patches. D16 is not yet met.** Linux (D15) and Windows were not measured in this run.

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
| `whisper-server` (OpenWhispr fork 0.0.10) | **with a patch**: [`whisper-server-uds.patch`](../../scripts/spike/isolation/whisper/whisper-server-uds.patch), +14/−3 in one file. A `--host` ending in `.sock` binds a Unix socket, like `llama-server` (both use cpp-httplib). | **Works.** Transcribed a 5.7 s clip correctly with `ggml-base.en`, Metal in use. Median of 5: 0.053 s sandboxed through the socket, 0.052 s unsandboxed over TCP. ([results](../../scripts/spike/isolation/whisper/results/macos-27.2.1-arm64/whisper.txt)) |
| `sherpa-onnx` offline and online WebSocket servers (Parakeet), v1.13.8 | **with a patch**: [`sherpa-onnx-uds.patch`](../../scripts/spike/isolation/sherpa/sherpa-onnx-uds.patch), +124/−18 on top of Loqui's loopback patch. A new `--unix-socket=PATH` accepts on a local socket and hands each connection to websocketpp, so the protocol is unchanged. | **Works, both servers.** Offline (Loqui's orukeet model) gave an exact transcript, 5 of 5 runs. Online (nemotron streaming) matched the unsandboxed control. Medians: offline 82 ms vs 81 ms, online 317 ms vs 311 ms. ([results](../../scripts/spike/isolation/sherpa/results/summary.txt)) |
| Qdrant 1.19.1 | **with a patch**: [`qdrant-uds.patch`](../../scripts/spike/isolation/qdrant/qdrant-uds.patch), +55 in two files. A new `service.unix_socket_path` binds REST with actix-web's `bind_uds`; gRPC is turned off with `grpc_port: null`. | **Works.** Created a 384-dimension collection, upserted 200 points, and ran the `/points/query` calls Loqui makes, including a filtered query. Results were identical to the unsandboxed control. Median query 0.44 ms sandboxed through the socket, 0.63 ms unsandboxed over TCP. ([results](../../scripts/spike/isolation/qdrant/results/macos-27.2.1-arm64/qdrant.txt)) |
| FFmpeg, diarization CLI, ONNX worker, `macos-*` helpers | n/a | Not measured in this run. One-job programs need no socket, so they would get a profile with no allowed socket. |

The three patched engines were built locally, unsigned, on the same Mac. Each was also checked the same way as `llama-server`:
- the sandboxed binary, told to listen on TCP, failed to bind. For Qdrant this was checked for both REST and gRPC.
- `verify` reported it sandboxed, with all network operations denied, and its unsandboxed control allowed.

Each engine directory has the build and test scripts that reproduce its run.

**What main would change** (not implemented):
- **whisper-server and Qdrant:** connect with Node's `socketPath`. `@qdrant/js-client-rest` builds its own undici agent, so it needs a small override ([`client-uds.js`](../../scripts/spike/isolation/qdrant/client-uds.js) shows one working) or a thin `http` wrapper for the five calls Loqui makes.
- **sherpa:** the `ws` package connects with `ws+unix://PATH:/`.
- **Every engine:** use a fresh per-launch socket path in a `0700` directory, on a real path under macOS's 104-byte socket path limit.

No main-side bridge on 127.0.0.1 is needed.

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
- **Engines.** All four engines now work inside the boundary, but three of them need patches we would carry:
  - whisper-server, in the OpenWhispr fork or our own build;
  - sherpa-onnx, on top of our existing loopback patch;
  - Qdrant, which we would then build ourselves.

  The sherpa patch passes a Unix socket to websocketpp as its TCP socket type. That only works because the pinned websocketpp never sets TCP options on the socket.
- **Socket permissions.** Each socket file gets the process umask, so its directory being private is what restricts access.
- **Not yet in the plan's acceptance list:** the pre-exec handshake; TCC and microphone behaviour for helpers; signed and notarized Developer ID builds (only the locally installed build was tested); an independent review.

### Verdict

- **The boundary meets the D16 network requirement in these measurements.** Under the candidate, nothing a child or its descendants open reaches any IP address: not the LAN, not the host's own addresses, not wildcard binds, not remote ingress. The only way out is the one Unix socket main owns.
- **The engines work inside it.** With the three patches above, llama, whisper, Parakeet (offline and online) and Qdrant all do their real jobs inside the boundary, with no measurable latency cost.
- **D16 is still not met.** These outstanding items keep it open:
  - the `(deny default)` profile;
  - the pre-exec launcher handshake;
  - shipping signed builds of the patched engines;
  - the main-side transport changes;
  - an independent review.

## Linux (D15) and Windows

Not measured in this run. See Plan 07, Task 0, Steps 4–5.
