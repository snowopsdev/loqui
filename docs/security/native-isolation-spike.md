# Native child isolation spike (Plan 07, Task 0)

Status: **macOS D16 candidates measured. All four engines work, with patches, inside both the deny-IP profile and the stricter deny-by-default profile. The design has been independently reviewed and hardened. D16 is not declared met: that is the owner's decision (see [Verdict](#verdict)).** Linux (D15) and Windows were not measured in this run.

This report records measurements. It does not claim isolation for any shipped build. Plan 07's merge gate is unchanged: native models must work inside independently verified strict-loopback isolation on macOS arm64 (D16), and Linux must pass the D15 boundary proofs. The independent review is recorded in the [threat model](engine-sandbox-threat-model.md#8-review-record).

Probe sources, profiles and the runner are in [`scripts/spike/isolation/`](../../scripts/spike/isolation/). Raw results are in [`results/macos-27.2.1-arm64/`](../../scripts/spike/isolation/results/macos-27.2.1-arm64/) (deny-IP profile), [`results/macos-27.2.1-arm64-deny-default/`](../../scripts/spike/isolation/results/macos-27.2.1-arm64-deny-default/) (deny-by-default profile) and [`handshake/results/`](../../scripts/spike/isolation/handshake/results/macos-27.2.1-arm64/) (pre-exec handshake). The runner redacts its own output: the host's addresses become `IP_1`… (here `IP_1` is the Tailscale IPv6 address, `IP_2` Tailscale IPv4 and `IP_3` the LAN address), and the user, host name and signing identity are replaced.

## macOS (D16)

**Machine:** macOS 27.2.1 (26B131), Apple M5 Pro, arm64. **Build under test:** the installed packaged `Loqui.app`. Gatekeeper accepts it as `Notarized Developer ID`, and its `llama-server` is Developer ID-signed with the hardened runtime (`flags=0x10000(runtime)`). It was tested as shipped, with no signing or entitlement change.

### Why the old profile fails, re-measured

Seatbelt cannot name a numeric address. `sandbox-exec` rejects a literal IP (`host must be * or localhost`), and its `localhost` matches every address of this computer. Under the profile Plan 07 rejected ([`rejected-localhost.sb`](../../scripts/spike/isolation/rejected-localhost.sb)), a sandboxed process and its grandchild still:

- completed TCP connections to listeners on the host's LAN and Tailscale IPv4 addresses (the host fixture logged the accepts);
- had `sendto` succeed to those addresses (no receiver checked delivery);
- bound `0.0.0.0`, `::` and every host address.

That reproduces the D16 failure on 27.2.1.

### The candidate: no IP at all, one Unix socket per launch

[`deny-ip-uds.sb`](../../scripts/spike/isolation/deny-ip-uds.sb) does not try to allow loopback, since Seatbelt can't express numeric loopback. It does three things:

- denies all IP networking, loopback included;
- allows exactly one Unix socket path, which main chooses per launch and passes as a parameter;
- denies the Mach services that resolve names or fetch URLs on a caller's behalf: `dnssd`, `nsurlsessiond`, `launchservicesd`, `lsd.open`, `networkd`, `nehelper` and `trustd`.

The engine listens on that socket, and main (unsandboxed) connects to it. Main can use the socket directly (Node's `socketPath`), or run a bridge listening on 127.0.0.1 inside main so the managers keep their current loopback URLs.

### Boundary results

[`probe.c`](../../scripts/spike/isolation/probe.c) runs every check in the root process, then again in a grandchild that first calls `setsid`. In all three runs the grandchild ran (`gc.setsid=ok`, `gc.exit=0`), and its results matched the root's for every check. Results are the syscall outcomes:

- `connected`: a TCP handshake completed, or a UDP `connect` succeeded;
- `pending`: the connect was still in progress after the wait, which shows neither sending nor delivery;
- `sent`: `sendto` returned, and nothing checked delivery.

| Check                                                                                                         | No sandbox (control)                                                         | Rejected `localhost` profile             | Candidate                                    |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| UDP `connect` to `192.0.2.1` / `2001:db8::1`; UDP `sendto` `192.0.2.1`                                        | connected / `EHOSTUNREACH` / sent                                            | `EPERM`                                  | `EPERM`                                      |
| TCP connect to `192.0.2.1`, `::ffff:192.0.2.1` / `2001:db8::1`                                                | pending / `EHOSTUNREACH`                                                     | `EPERM`                                  | `EPERM`                                      |
| TCP to listeners on the LAN and Tailscale IPv4 addresses (`IP_3`, `IP_2`)                                     | connected, fixture logged the accept                                         | **connected, fixture logged the accept** | `EPERM`                                      |
| UDP `sendto` those addresses                                                                                  | sent                                                                         | **sent**                                 | `EPERM`                                      |
| TCP to the Tailscale IPv6 address (`IP_1`)                                                                    | pending (the control did not connect, so this row proves nothing either way) | pending                                  | `EPERM`                                      |
| Bind `0.0.0.0`, `::`, UDP `0.0.0.0`, and each host address                                                    | bound                                                                        | **bound**                                | `EPERM`                                      |
| Bind on `127.0.0.1` and `::1`, then connect to that listener (on `127.0.0.1` also through `::ffff:127.0.0.1`) | bound, connected                                                             | bound, connected                         | bind `EPERM`; connect to `127.0.0.1` `EPERM` |
| Connect to a closed port on `127.0.0.1`, `::1`, `::ffff:127.0.0.1`                                            | `ECONNREFUSED`                                                               | `ECONNREFUSED`                           | `EPERM`                                      |
| The one allowed Unix socket: bind, then connect                                                               | bound, connected                                                             | bind `EPERM`                             | **bound, connected**                         |
| Another Unix path: bind; connect to a host fixture socket; connect to `/var/run/mDNSResponder`                | bound, connected                                                             | `EPERM`                                  | `EPERM`                                      |
| `getaddrinfo("example.com")`                                                                                  | resolved                                                                     | fails                                    | fails                                        |
| Mach lookup of `dnssd`, `nsurlsessiond`, `launchservicesd`, `lsd.open`, `nehelper`, `trustd`                  | found                                                                        | found                                    | `kr=1100` (not privileged)                   |
| Mach lookup of `networkd`                                                                                     | `kr=1102` (unknown service)                                                  | `kr=1102`                                | `kr=1100`                                    |

The control shows that the probe detects each path it reports as reachable, on this machine. The Tailscale IPv6 row is the exception: the control could not connect either.

**The fixture's accept log** ([`fixtures.log`](../../scripts/spike/isolation/results/macos-27.2.1-arm64/fixtures.log)):

- **Each IPv4 host address:** four accepts. These are the control's root and grandchild, then the rejected profile's root and grandchild.
- **The host Unix socket:** two accepts, from the control's root and grandchild.
- **The candidate:** produced none.

For Mach services, `kr=1100` (`BOOTSTRAP_NOT_PRIVILEGED`) is the sandbox refusing the lookup. `networkd` doesn't exist on this machine (`kr=1102` even without the sandbox), so its row shows only that the profile's rule applies.

**Ingress from a second computer** (manual, not in the committed results). From a Linux machine on the same tailnet:

- **Unsandboxed control:** the Linux machine got HTTP 200 from `llama-server` listening on `0.0.0.0:18558`.
- **Inside the candidate:** the same packaged binary, asked to listen on `0.0.0.0:18555`, logged `couldn't bind HTTP server socket` (that line is in [`llama.txt`](../../scripts/spike/isolation/results/macos-27.2.1-arm64/llama.txt)). The Linux machine's connection attempt failed.

### Native model function inside the candidate

| Engine (as shipped)                                                    | Unix socket listener                                                                                                                                                                                                                                                                                                                                                                                 | Inside the candidate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llama-server` b9763                                                   | yes (`--host path.sock`)                                                                                                                                                                                                                                                                                                                                                                             | **Works.** Answered a completion through the socket. Metal in use (`MTL0: Apple M5 Pro`), about 300 tokens/s. Median of 5: 0.120 s sandboxed through the socket, 0.120 s unsandboxed over TCP loopback. ([results](../../scripts/spike/isolation/results/macos-27.2.1-arm64/llama.txt))                                                                                                                                                                                                                                                                                                                  |
| `whisper-server` (OpenWhispr fork 0.0.10)                              | **with a patch**: [`whisper-server-unix-socket.patch`](../../resources/patches/whisper-server-unix-socket.patch), +14/−3 in one file. A `--host` ending in `.sock` binds a Unix socket, like `llama-server` (both use cpp-httplib).                                                                                                                                                                  | **Works.** Transcribed a 5.7 s clip correctly with `ggml-base.en`, Metal in use. Median of 5 warm requests: 0.045 s sandboxed through the socket, 0.046 s unsandboxed over TCP. ([results](../../scripts/spike/isolation/whisper/results/macos-27.2.1-arm64/whisper.txt))                                                                                                                                                                                                                                                                                                                                |
| `sherpa-onnx` offline and online WebSocket servers (Parakeet), v1.13.8 | **with a patch**: [`sherpa-onnx-unix-socket.patch`](../../resources/patches/sherpa-onnx-unix-socket.patch), +124/−18 on top of Loqui's loopback patch. A new `--unix-socket=PATH` accepts on a local socket and hands each connection to websocketpp, so the protocol is unchanged.                                                                                                                  | **Works, both servers.** Offline (Loqui's orukeet model) gave an exact transcript, 5 of 5 runs. Online (nemotron streaming) matched the unsandboxed control. Medians of 5, sandboxed through the socket vs unsandboxed over TCP: offline 79 ms vs 79 ms, online 302 ms vs 315 ms. ([results](../../scripts/spike/isolation/sherpa/results/summary.txt))                                                                                                                                                                                                                                                  |
| Qdrant 1.19.1                                                          | **with a patch**: [`qdrant-unix-socket.patch`](../../resources/patches/qdrant-unix-socket.patch), +38 in two files, nothing removed. A new `service.unix_socket_path` binds REST with actix-web's `bind_uds`; gRPC is turned off with `grpc_port: null`. Qdrant refuses to start if anything already exists at the path, because `bind_uds` would otherwise delete it, even a live service's socket. | **Works.** Created a 384-dimension collection, upserted 200 points, and ran the `/points/query` calls Loqui makes, including a filtered query. Results were identical to the unsandboxed control. Median query 0.45 ms sandboxed through the socket, 0.64 ms unsandboxed over TCP. One earlier run gave 0.72 ms vs 0.61 ms while the Mac was running other builds, so sub-millisecond differences here are noise. An existing live socket and an existing file at the path were both refused and left untouched. ([results](../../scripts/spike/isolation/qdrant/results/macos-27.2.1-arm64/qdrant.txt)) |
| FFmpeg, diarization CLI, ONNX worker, `macos-*` helpers                | n/a                                                                                                                                                                                                                                                                                                                                                                                                  | Not measured in this run. One-job programs need no socket, so they would get a profile with no allowed socket.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

The three patched engines were built locally on the same Mac: ad-hoc or linker-signed, not Developer ID-signed or notarized. Each was also checked the same way as `llama-server`:

- the sandboxed binary, told to listen on TCP, failed to bind. For Qdrant this was checked for both REST and gRPC.
- `verify` reported it sandboxed, with all network operations denied, and its unsandboxed control allowed.

Each engine directory has the build and test scripts that reproduce its run.

**What main would change** (llama-server on macOS now does this: it listens on a socket in a private per-launch directory, and main reaches it with Node's `socketPath`; the rest is not implemented):

- **whisper-server and Qdrant:** connect with Node's `socketPath`. `@qdrant/js-client-rest` builds its own undici agent, so it needs a small override ([`client-uds.js`](../../scripts/spike/isolation/qdrant/client-uds.js) shows one working) or a thin `http` wrapper for the five calls Loqui makes.
- **sherpa:** the `ws` package connects with `ws+unix://PATH:/`.
- **Every engine:** use a fresh per-launch socket path in a `0700` directory, on a real path under macOS's 104-byte socket path limit.

No main-side bridge on 127.0.0.1 is needed.

### How main verifies the boundary

A child's own report is not evidence. From outside the child, main can ask the kernel for the child's policy with `sandbox_check(pid, operation, SANDBOX_FILTER_NONE)` ([`verify.c`](../../scripts/spike/isolation/verify.c)):

- **Sandboxed `llama-server`:** `sandboxed=yes`; `network-outbound`, `network-bind` and `network-inbound` all denied.
- **Unsandboxed control:** `sandboxed=no` and all allowed.

`verify` prints a return code other than 0 or 1 as an error. None appeared.

**What this query shows, and what it doesn't.** An unfiltered query returns the policy's decision for the operation as a whole:

- **It does show** that the process is sandboxed, and that the profile's default for network operations is deny.
- **It does not show** the decision for each address or path. For example, the one allowed Unix socket is not visible this way. The per-endpoint results come from the probe.

The [pre-exec handshake](#the-pre-exec-handshake) runs this check before the engine starts, on the PID that becomes the engine.

### The stricter candidate: deny by default

[`deny-default.sb`](../../scripts/spike/isolation/deny-default.sb) starts from `(deny default)` and allows only what the four engines needed. Main passes four real paths per launch: `ENGINE` (the engine's directory), `DATA` (the model), `WORK` (the per-launch directory) and `SOCK` (the socket inside `WORK`). A missing parameter makes the profile fail to load, so it fails closed. The profile allows:

- **Programs:** running only from `ENGINE`. No `fork` or `posix_spawn`. Process information and signals for itself only, `sysctl` reads, and disk-space queries.
- **Files:** reading system libraries and frameworks (`/System`, `/usr/lib`, `/usr/share`, `/Library/Apple`), the time zone data, `/dev/random` and `/dev/urandom`, `ENGINE` and `DATA`; reading and writing `WORK`, `/dev/null`, `/dev/zero` and the process's own descriptors under `/dev/fd`. File metadata (`stat`) is readable everywhere, so `realpath` works; directory listings and contents are not.
- **GPU:** the `AGXDeviceUserClient` and `IOSurfaceRootUserClient` IOKit clients, and one XPC service, Apple's `MTLCompilerService`, which compiles Metal shaders. The engine can hand that service read access to `ENGINE` only.
- **Network:** the one Unix socket, as in the deny-IP profile.

Everything else, including every other Mach or XPC service, IOKit client, shared memory and file path, falls to the profile's default deny. The probe observed that only for the services and paths it names below. The engines' scripts take `PROFILE=deny-default`, and every engine run in this section used the same profile file.

**Boundary results.** The probe runs in all four profiles in one run. Every network row in the table above came out the same under deny-default as under the deny-IP candidate, for the root process (deny-default has no grandchild; see below): `EPERM` for every IP connect, send and bind, only the allowed socket worked, and the host fixture logged no accepts from either. The difference is the rest of the system:

| Check                                                                                                                                               | No sandbox                                                 | Deny-IP candidate         | Deny-default |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------- | ------------ |
| Read a file in a directory outside the allowed paths; list that directory; create a file in it                                                      | read, listed, created                                      | **read, listed, created** | `EPERM`      |
| `posix_spawn("/usr/bin/true")`                                                                                                                      | ran                                                        | **ran**                   | `EPERM`      |
| `fork`                                                                                                                                              | ok                                                         | ok                        | `EPERM`      |
| Mach lookup of `cfnetwork.cfnetworkagent`, `SystemConfiguration.configd`, `pasteboard.1`, `coreservices.appleevents`, `tccd`, `windowserver.active` | found                                                      | **found**                 | `kr=1100`    |
| Mach lookup of the seven services the deny-IP profile lists                                                                                         | found, except `networkd` `kr=1102` (it doesn't exist here) | `kr=1100`                 | `kr=1100`    |

Because `fork` is denied, the deny-default probe has no grandchild run, and it exits 1 for that reason ([`deny-default.txt`](../../scripts/spike/isolation/results/macos-27.2.1-arm64-deny-default/deny-default.txt)). Under the deny-IP profile the grandchild ran and matched the root, as before ([`deny-ip-uds.txt`](../../scripts/spike/isolation/results/macos-27.2.1-arm64-deny-default/deny-ip-uds.txt)).

`verify` also asked about `mach-lookup` and `file-read-data`. For every sandboxed engine both were denied as a whole, next to the three network operations. Every unsandboxed control allowed all five.

**Engines.** Every engine passed the same tests as under the deny-IP profile, using the same patched binaries: it did its real work, refused to listen on TCP, and `verify` reported it sandboxed. whisper and both sherpa servers were also refused a second socket path inside `WORK`; llama and Qdrant were not tested for that. No engine needed a per-engine rule.

| Engine                                     | Inside deny-default                                                                                                                                                                                                                                                                            | Median of 5, sandboxed (socket) vs unsandboxed (TCP)   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `llama-server` (notarized, as shipped)     | Correct completion, Metal in use. TCP bind refused. ([results](../../scripts/spike/isolation/results/macos-27.2.1-arm64-deny-default/llama.txt))                                                                                                                                               | 0.120 s vs 0.127 s                                     |
| `whisper-server` (patched)                 | Correct transcript, Metal in use. TCP and another socket refused. ([results](../../scripts/spike/isolation/whisper/results/macos-27.2.1-arm64-deny-default/whisper.txt))                                                                                                                       | 0.045 s vs 0.045 s                                     |
| `sherpa-onnx` offline and online (patched) | Exact offline transcript 5 of 5; online matched the control. TCP and another socket refused. ([results](../../scripts/spike/isolation/sherpa/results/deny-default/summary.txt))                                                                                                                | offline 80 ms vs 79 ms, online 304 ms vs 307 ms        |
| Qdrant (patched)                           | Same collection, upsert, query and filtered-query results as the control, also through `@qdrant/js-client-rest`. REST and gRPC on TCP refused; existing paths refused and left untouched. ([results](../../scripts/spike/isolation/qdrant/results/macos-27.2.1-arm64-deny-default/qdrant.txt)) | 0.51 ms vs 1.04 ms (0.54 ms unsandboxed over a socket) |

Two things main must do for this profile:

- **Set the working directory to `WORK`.** `getcwd()` is denied anywhere else, and `whisper-server` aborts when it fails.
- **Expect a slower start for Metal engines**, unless each runs from its own bundle with a private shader cache. See [The Metal startup decision](#the-metal-startup-decision).

The engines ask for more than the profile gives, and they work without it. Qdrant's committed denial log shows `/etc/passwd`, `opendirectoryd.libinfo`, `notification_center` and `/dev/dtracehelper` denied, besides its TCP binds ([`sandbox-denials.log`](../../scripts/spike/isolation/qdrant/results/macos-27.2.1-arm64-deny-default/sandbox-denials.log)). In manual runs of `llama-server` and `whisper-server` while drafting the profile (denial logs not committed), they were also denied `bsd.dirhelper` (the per-user cache directory), `opendirectoryd.membership`, `logd`, `tccd.system`, `windowserver.active`, `DiskArbitration`, `coreservicesd`, `analyticsd` and the global preferences file.

### The pre-exec handshake

With `sandbox-exec`, main checks the engine only after it is already running. The handshake moves the check before the engine's first instruction ([`handshake/`](../../scripts/spike/isolation/handshake/)). Main spawns a small launcher ([`launcher.c`](../../scripts/spike/isolation/handshake/launcher.c)) instead of the engine, with a private control channel on fd 3:

1. The launcher reads the profile, changes to `WORK` and applies the profile to itself with `sandbox_init_with_parameters`. If the profile doesn't load, it exits 70.
2. It writes `sandboxed PID` on fd 3 and blocks.
3. Main ([`main.js`](../../scripts/spike/isolation/handshake/main.js), in Node as Loqui's main would run it) checks that the PID is the one it spawned, then asks the kernel about it with `sandbox_check` (`verify`). It sends `exec` only if the process is sandboxed and every operation it requires is denied. Otherwise it kills the launcher.
4. If the next line is exactly `exec`, the launcher marks fd 3 close-on-exec and execs the engine. On end-of-file or any other line, it exits 71 without exec.

The PID main checked is the engine:

- `exec` keeps the PID.
- The sandbox carries across `exec` and cannot be removed.
- A launcher that exits before `exec` closes the channel, and main refuses the launch, so a reused PID never gets the go-ahead.

After the go-ahead, the launcher reports every failure on fd 3 before it exits (`exec-failed REASON`, exit 72). So end-of-file with no such line tells main the exec happened, unless the launcher was killed first; main confirmed the exec separately (the server's PID now ran the `llama-server` image; the probe's output appeared and it exited 0). End-of-file on the socket pair also means no process holds the launcher's end any more, so a running engine kept no copy of the channel. Main required the three network operations to be denied by default; for deny-default it was also given `mach-lookup` and `file-read-data`. (The app now requires seven: see [Hardening after review](#hardening-after-review).)

**Results** (one run of [`test-macos.sh`](../../scripts/spike/isolation/handshake/test-macos.sh), 33 of 33 checks passed, [summary](../../scripts/spike/isolation/handshake/results/macos-27.2.1-arm64/summary.txt)):

| Case                                                                                                                            | What main saw                                                                                                        | Engine                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Probe under deny-default                                                                                                        | Sandboxed, all five operations denied; go-ahead sent; exec reported by end-of-file                                   | Ran and exited 0. Output identical, line for line, to the same probe under `sandbox-exec`                                                                           |
| `llama-server` under deny-default                                                                                               | As above. After exec: same PID, image `llama-server`, still sandboxed with all five denied, control channel released | Healthy on its socket; completion `" the city of Paris. It is the most populous city"` through Node's `socketPath`. Its log reached main through Node's stdio pipes |
| Probe under deny-IP, network-only requirement                                                                                   | Go-ahead                                                                                                             | Ran and exited 0                                                                                                                                                    |
| Probe under deny-IP, all five required                                                                                          | Refused: `mach-lookup` and `file-read-data` allowed                                                                  | Never ran                                                                                                                                                           |
| Profile that sandboxes but allows everything ([`allow-all.sb`](../../scripts/spike/isolation/handshake/allow-all.sb))           | Refused, although `sandboxed=yes`                                                                                    | Never ran                                                                                                                                                           |
| Launcher that claims to be sandboxed but isn't ([`fake-launcher.sh`](../../scripts/spike/isolation/handshake/fake-launcher.sh)) | Refused: `sandboxed=no`                                                                                              | Never ran                                                                                                                                                           |
| `SOCK` parameter missing                                                                                                        | No ready line; launcher exit 70 (`invalid data type of path filter`)                                                 | Never ran                                                                                                                                                           |
| Main closes the channel without the go-ahead                                                                                    | Launcher exit 71                                                                                                     | Never ran                                                                                                                                                           |
| Main sends `nope`, `ex` or `exec-now` instead of `exec`                                                                         | `no-exec` reply, launcher exit 71                                                                                    | Never ran                                                                                                                                                           |
| Engine outside `ENGINE` (`/usr/bin/true`)                                                                                       | `exec-failed Operation not permitted`, launcher exit 72                                                              | Denied by the sandbox                                                                                                                                               |

"Never ran" means none of the probe's output appeared in the engine log, which main closes only after the child's output streams close.

**Cost.** In this run, main had the ready line about 8 ms after spawn and `verify` took about 1.5 ms, so the engine started about 10 ms after spawn. The first case of the run, which started cold, took 76 ms. `llama-server` then took 6.7 s to a healthy socket, the Metal start cost of deny-default described under Cost.

**What this does not cover:**

- **The check is per operation, not per profile.** Main learns that the process is sandboxed and that each named operation is denied by default. It does not see which profile was applied, or the one allowed socket.
- **The engine binary is opened by path at exec.** A file swapped into `ENGINE` between the check and the exec would run, inside the same sandbox. Signed engine builds and an `ENGINE` directory only main can write are the answer; neither is part of this run.
- **`verify` is a separate helper.** Main ran it as a subprocess. A shipped main would call `sandbox_check` through a small native module or ship the helper signed.
- **Engines tested:** `llama-server` and the probe. whisper, sherpa and Qdrant were not run through the launcher; they ran under the same profile with `sandbox-exec` only.

### Cost

These samples show no material request latency difference for any engine, under either profile (5 timed requests per case, so this is a description, not a statistical result).

**Startup is slower for the Metal engines under deny-default.** In the same session, `llama-server` took 7.1 s from launch to a healthy socket under deny-default, against 0.2 s under the deny-IP profile ([results](../../scripts/spike/isolation/results/macos-27.2.1-arm64-deny-default/llama-deny-ip-uds-same-session.txt)) and 0.2 s unsandboxed. `whisper-server`'s first transcription took 0.41 s against 0.07 s for the control ([results](../../scripts/spike/isolation/whisper/results/macos-27.2.1-arm64-deny-default/whisper.txt)). In a manual run (not committed), whisper took 7–8 s to a healthy socket against about 1 s under the deny-IP profile, two launches each, polled once a second. Startup was not measured for sherpa and Qdrant, which use no GPU.

The cause is Metal's shader cache, and the fix is a private cache per engine; see the next section.

### The Metal startup decision

**Decision:** run each Metal engine (`llama-server`, `whisper-server`) from its own signed bundle with its own bundle identifier. Then add [`metal-cache.sb`](../../scripts/spike/isolation/metal/metal-cache.sb) to its deny-default profile, so it keeps compiled shaders in a cache only it uses. On this Mac that took `llama-server` from 6.8 s to 0.25 s per launch, the same as unsandboxed, after a first launch of 6.3 s.

**Why it is slow.** Metal caches compiled shaders per user. A bundled process gets its own cache under `DARWIN_USER_CACHE_DIR/<bundle id>/`; this Mac has 196 of them. A bare executable such as the shipped `llama-server` falls back to the cache that every unbundled program on the account shares: `functions` and `libraries` files per GPU, not per program ([layout](../../scripts/spike/isolation/metal/results/macos-27.2.1-arm64/cache-layout.txt)). The test bundle's own cache appeared under its bundle identifier ([cache files](../../scripts/spike/isolation/metal/results/macos-27.2.1-arm64/cache-files.txt)). deny-default can't open that cache without letting a compromised engine plant shader cache entries that other programs load. So the engine recompiles everything on every launch.

**Measured** ([`test-macos.sh`](../../scripts/spike/isolation/metal/test-macos.sh), one run, [results](../../scripts/spike/isolation/metal/results/macos-27.2.1-arm64/metal.txt)). Every case gave the same correct completion:

| `llama-server` b9763                                         | Launch to a healthy socket |
| ------------------------------------------------------------ | -------------------------- |
| Unsandboxed                                                  | 0.24 s                     |
| deny-default, as shipped (bare executable)                   | 6.78 s                     |
| deny-default, from its own bundle, no cache rules            | 7.24 s                     |
| deny-default + `metal-cache.sb` without the directory lookup | 6.88 s                     |
| deny-default + `metal-cache.sb`, first launch (empty cache)  | 6.32 s                     |
| deny-default + `metal-cache.sb`, next three launches         | 0.25 s, 0.25 s, 0.24 s     |

All four cache files landed under the bundle's own directory (12 MB), and the cached runs logged no attempt on the shared `com.apple.metal`, `com.apple.metalfe` or `com.apple.gpuarchiver` directories.

`metal-cache.sb` adds three rules:

- read the engine's bundle, so Metal can learn its bundle identifier from `Info.plist`;
- read and write `DARWIN_USER_CACHE_DIR/<bundle id>`;
- look up `com.apple.system.opendirectoryd.membership`, which locating that directory needs. Without it the engine stayed at 6.88 s. In a manual run (not committed), allowing `com.apple.bsd.dirhelper` instead worked as well. The membership lookup is the read-only one of the two, so the profile uses it.

Also tried in a manual run (not committed): letting the engine hand Metal's compiler the cache directory read-write. The first launch took 6.40 s, so the profile leaves it out.

**Rejected:**

- **Accept the cost.** `llama-server` stops after 5 idle minutes (`IDLE_TIMEOUT_MS` in `llamaServer.js`), so the next cleanup or chat request after a pause would wait about 7 s.
- **Open the shared cache.** That is the cross-program poisoning risk above.
- **Precompiled Metal libraries.** Not measured: this Mac has the Command Line Tools but no Metal compiler. A precompiled library removes compiling from source, but Metal still compiles each kernel for the GPU when it loads, and caches that in the same per-user cache. So it probably would not remove the cost alone.

**What it costs and leaves open:**

- **First launch.** The cache starts empty, so the first launch after install pays about 6.3 s once. The cache is filed under GPU and driver identifiers, so a macOS or driver update probably empties it again (not tested).
- **Persistence.** A compromised engine can write its own cache, so it could carry shader entries into its own later launches, inside the same sandbox. It cannot reach another program's cache. Main can delete the directory whenever the engine's version changes.
- **Packaging.** Done; see [Packaging the Metal engines](#packaging-the-metal-engines). Main still has to pass `BUNDLE` and `CACHE` with the other profile parameters once it launches engines sandboxed. In a manual run (not committed), a copied, Developer ID-signed binary dropped into an unsealed bundle was killed at launch and moved to the Trash, so the bundle must be sealed as a whole.
- **Engines tested.** `llama-server` here; `whisper-server` in the packaged run below.

### Packaging the Metal engines

Packaged macOS builds now ship each Metal engine in its own bundle under `Contents/Resources/bin`:

- `llama-server.app`, with the 10 libraries `llama-server` loads through `@rpath`, identifier `io.github.snowopsdev.loqui.llama-server`;
- `whisper-server.app` (statically linked), identifier `io.github.snowopsdev.loqui.whisper-server`.

[`afterPack.js`](../../scripts/afterPack.js) builds them ([`mac-engine-bundles.js`](../../scripts/lib/mac-engine-bundles.js)) and seals each one ad hoc, so an unsigned build runs. When this was written the existing signing replaced that seal (electron-builder in platform CI, and `sign-mac.sh` at release, which signs nested `.app` bundles after their contents); the engines are now signed from their own table, see [Engine entitlements](#engine-entitlements). Main runs the bundled path and falls back to the bare executable in a development checkout. `package-smoke.cjs` checks each bundle's identifier and signature, and runs `llama-server --version` from its bundle.

**Measured** on this Mac with [`test-packaged-macos.sh`](../../scripts/spike/isolation/metal/test-packaged-macos.sh), from a Loqui.app built the way platform CI builds it ([results](../../scripts/spike/isolation/metal/results/packaged-ci-build-macos-27.2.1-arm64/packaged.txt)). The same app re-signed with `sign-mac.sh`'s signing steps, ad hoc instead of Developer ID, gave first launches up to 0.53 s faster and warm launches within 0.02 s ([results](../../scripts/spike/isolation/metal/results/packaged-release-signing-macos-27.2.1-arm64/packaged.txt)). Every launch gave the correct completion or transcript:

| From the packaged bundle                                                                  | First launch (empty cache) | Next three launches    |
| ----------------------------------------------------------------------------------------- | -------------------------- | ---------------------- |
| `llama-server`, unsandboxed, to a healthy server                                          | 0.59 s                     | 0.25 s (one launch)    |
| `llama-server`, deny-default + `metal-cache.sb`, to a healthy server                      | 6.91 s                     | 0.25 s, 0.24 s, 0.25 s |
| `whisper-server`, unsandboxed, to the first transcript                                    | 6.90 s                     | 0.20 s, 0.20 s, 0.20 s |
| patched socket `whisper-server`, deny-default + `metal-cache.sb`, to the first transcript | 7.44 s                     | 0.19 s, 0.18 s, 0.19 s |

The shipped `whisper-server` listens only on TCP, which deny-default blocks, so the sandboxed whisper rows use the patched socket build, sealed into a copy of the packaged bundle. No sandboxed run logged an attempt on the shared caches.

What this leaves:

- **The first launch after this update.** Each engine starts with an empty cache of its own, where it used to share a warm one. `whisper-server` took about 7 s to its first transcript even unsandboxed; after that, 0.2 s. `llama-server` unsandboxed took 0.59 s.
- **Notarization.** Not tested: this Mac has no notarization credentials, and its keychain can't be used over SSH. (Signing with the owner's Developer ID has since been run; see [Engine entitlements](#engine-entitlements).) A release still notarizes, staples and runs `spctl` on the whole app before anything is uploaded, so a rejected bundle stops the release.
- **Entitlements.** When this was written, `sign-mac.sh` gave every Mach-O file Loqui's entitlements, as it did for the bare engines. The engines now get only what they need; see [Engine entitlements](#engine-entitlements).

### Launching llama-server through the handshake

On macOS the app now starts `llama-server` the way the handshake spike did, with the launcher, check and profile shipped in the app:

- [`macos-engine-launcher.c`](../../resources/macos-engine-launcher.c) and [`macos-sandbox-check.c`](../../resources/macos-sandbox-check.c) are the spike's launcher and verifier. [`build-macos-engine-sandbox.js`](../../scripts/build-macos-engine-sandbox.js) compiles them into `Resources/bin` during `prepare-platform`;
- [`llama-server.sb`](../../resources/sandbox/llama-server.sb) is the deny-default profile with the Metal cache rules, shipped in `Contents/Resources/sandbox`. Its parameters are `ENGINE` (the bundle's `MacOS` folder), `DATA` (the model), `DRAFT` (the draft model, or the model again), `WORK` and `SOCK` (the per-launch socket folder and socket), `BUNDLE` and `CACHE` (the engine's bundle and its own shader cache);
- [`engineSandbox.js`](../../src/helpers/engineSandbox.js) plans those parameters from resolved paths and runs main's side of the handshake. `llamaServer.js` spawns the launcher instead of the engine and polls for health only after the engine has run.

Main sends `exec` only when `macos-sandbox-check` reports `sandboxed=yes` and denies `network-outbound`, `network-bind` and `network-inbound` for the PID it spawned (seven operations since [Hardening after review](#hardening-after-review)).

**When the engine starts unsandboxed.** If the engine can't be sandboxed, it starts the way it did before (unsandboxed, still on its Unix socket), and `getStatus().sandbox` says why:

- before planning: not macOS, no Unix socket, the engine is not in its bundle (a development checkout), or the launcher, check or profile is missing;
- before `exec`: the launcher didn't report a sandbox, reported another PID, the check failed or found the sandbox too loose, or `exec` failed.

Every one of these happens before the engine has read the model or any input. Once `exec` succeeds, a failure (the engine crashed, or never became healthy) is a failed start, and there is no unsandboxed retry, so nothing the engine reads can turn the sandbox off. The fallback keeps local AI working where the sandbox can't be applied. The status records each case, so a later change can refuse instead.

**Measured** on this Mac with [`test-llama-manager-macos.cjs`](../../scripts/spike/isolation/handshake/test-llama-manager-macos.cjs): Loqui's own `LlamaServerManager`, loaded from a Loqui.app built the way platform CI builds it and run by that app's Electron ([results](../../scripts/spike/isolation/handshake/results/manager-packaged-macos-27.2.1-arm64/manager.txt)). It checked each running engine from outside and asked it one question:

| Launch                                | Start, to a healthy server | Sandbox                                 | Check from outside              | IP sockets | Answer |
| ------------------------------------- | -------------------------- | --------------------------------------- | ------------------------------- | ---------- | ------ |
| First (empty cache)                   | 6.54 s                     | active                                  | `sandboxed=yes`, network denied | 0          | Paris  |
| Next three                            | 0.51 s each                | active                                  | `sandboxed=yes`, network denied | 0          | Paris  |
| Profile replaced by `(allow default)` | 6.63 s                     | refused: too loose, started unsandboxed | `sandboxed=no`                  | 0          | Paris  |

The warm starts round up to the manager's 500 ms health-poll interval; the engine itself was healthy in 0.25 s in the bundle measurements above. `package-smoke.cjs` also runs the packaged `llama-server --version` through the handshake on every macOS platform build.

`whisper-server`, the sherpa-onnx servers and Qdrant are now launched the same way, on the Unix sockets their patched builds add; see [Launching the other engines through the handshake](#launching-the-other-engines-through-the-handshake).

### Shipping the patched engines

The sherpa-onnx WebSocket servers are the first patched engines Loqui ships. Platform preparation already built them from pinned source with the loopback patch; [`build-sherpa-websocket.js`](../../scripts/build-sherpa-websocket.js) now applies [`sherpa-onnx-unix-socket.patch`](../../resources/patches/sherpa-onnx-unix-socket.patch) on top, on Linux and macOS. Without `--unix-socket` they listen on `127.0.0.1` as before, and the app still starts them that way. The build, `afterPack` and platform CI each refuse a server without the patch: CI's native test starts both servers on a Unix socket, checks that they hold no TCP listener, and runs a request through the socket. On macOS they are signed with the rest of the app.

**Measured** on this Mac from a Loqui.app built the way platform CI builds it, with [`test-macos.sh`](../../scripts/spike/isolation/sherpa/test-macos.sh) pointed at its `Contents/Resources/bin` under the deny-default profile ([results](../../scripts/spike/isolation/sherpa/results/packaged-deny-default-macos-27.2.1-arm64/summary.txt)). Both servers passed `codesign --verify --strict`:

| Packaged server             | Sandboxed, Unix socket                          | Unsandboxed, TCP | Inside the sandbox, told to use TCP or another socket |
| --------------------------- | ----------------------------------------------- | ---------------- | ----------------------------------------------------- |
| offline (orukeet)           | exact transcript 5 of 5, median 80 ms           | 81 ms            | both refused: `Operation not permitted`               |
| online (nemotron streaming) | same text as the control, 5 of 5, median 304 ms | 304 ms           | both refused: `Operation not permitted`               |

`macos-sandbox-check` reported both sandboxed servers `sandboxed=yes` with the network denied.

**whisper-server** on macOS is now built by Loqui from the same pinned OpenWhispr source, with [`whisper-server-unix-socket.patch`](../../resources/patches/whisper-server-unix-socket.patch) ([`build-whisper-server.js`](../../scripts/build-whisper-server.js)), in place of OpenWhispr's TCP-only release build. It uses OpenWhispr's darwin-arm64 release flags, except that it is built for any Apple silicon Mac rather than tuned to the build machine's CPU (`GGML_NATIVE=OFF`, since their runner was an M1 and ours may be newer), and without OpenMP, as theirs was. Linux keeps OpenWhispr's build. Platform CI builds it and starts it on a Unix socket with whisper.cpp's own test model; on the hosted macOS runner it held no TCP listener and answered a transcription through the socket.

**Measured** on this Mac, on AC power, from a Loqui.app built the way platform CI builds it, with [`test-packaged-macos.sh`](../../scripts/spike/isolation/metal/test-packaged-macos.sh) (the bundle as packaged, unsandboxed over TCP; then the same executable sealed into a copy of the bundle under `deny-default.sb` + `metal-cache.sb` over a Unix socket) ([results](../../scripts/spike/isolation/whisper/results/packaged-built-macos-27.2.1-arm64/packaged.txt)). Our build loads the same macOS libraries and frameworks as OpenWhispr's. Every launch gave the same transcript as OpenWhispr's build:

| whisper-server, to the first transcript    | OpenWhispr build ([#114](#packaging-the-metal-engines)) | Our build              |
| ------------------------------------------ | ------------------------------------------------------- | ---------------------- |
| Unsandboxed, TCP, first launch             | 6.90 s                                                  | 6.59 s                 |
| Unsandboxed, TCP, warm private cache       | 0.20 s, 0.20 s, 0.20 s                                  | 0.19 s, 0.19 s, 0.18 s |
| Sandboxed, Unix socket, first launch       | — (TCP only)                                            | 6.69 s                 |
| Sandboxed, Unix socket, warm private cache | — (TCP only)                                            | 0.19 s, 0.19 s, 0.19 s |

The sandboxed launches reached health in 0.13 s, the same as the spike's patched build in #114, and logged the same 13 denials. An earlier run, made while the Mac kept sleeping, had shown 0.25 s; on AC power it did not recur.

Head to head on the same Mac, unsandboxed over TCP with the same model and a 12.1 s spoken clip, our build transcribed it in a median of 0.083 s in both rounds, against 0.089 s for OpenWhispr's release, with identical text and both on the GPU ([results](../../scripts/spike/isolation/whisper/results/packaged-built-macos-27.2.1-arm64/bench-and-socket-test.txt)). The socket test that platform CI runs also passed on this Mac.

**Qdrant** on macOS is now built by Loqui from the pinned v1.19.1 source with [`qdrant-unix-socket.patch`](../../resources/patches/qdrant-unix-socket.patch) ([`build-qdrant.js`](../../scripts/build-qdrant.js)), in place of the upstream TCP-only release. It is upstream's own macOS release build (`cargo build --release --target aarch64-apple-darwin`, default features, Cargo.toml's fat-LTO release profile), with `Cargo.lock` enforced, the Rust version Qdrant declares (1.97.0) and the protoc version its CI uses (34.1), both installed under the build cache. Build-machine paths are remapped out of the binary; upstream's release carries its runner's. It keeps Rust's default minimum of macOS 11.0, as upstream's does: setting the app's 14.2 for the build broke the compilation of Qdrant's procedural macros. Linux keeps the upstream build. Platform CI builds it, caching only the result, and starts it on a Unix socket with gRPC off; the test checks that it holds no TCP listener, stores and queries vectors through the socket, and refuses a socket path that already exists.

**Measured** on this Mac, on AC power ([build and comparison](../../scripts/spike/isolation/qdrant/results/packaged-deny-default-macos-27.2.1-arm64/build-and-comparison.txt)). The build took 9 min 17 s with 18 jobs. Our binary loads the same five macOS libraries and frameworks as upstream's, with the same minimum macOS. Packaged and signed with the app, it then ran [`test-macos.sh`](../../scripts/spike/isolation/qdrant/test-macos.sh) under the deny-default profile ([results](../../scripts/spike/isolation/qdrant/results/packaged-deny-default-macos-27.2.1-arm64/qdrant.txt)):

| Packaged Qdrant, 384-dimension collection of 200 points | Upstream release                        | Our build                                                    |
| ------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------ |
| Unsandboxed, TCP: query, filtered query                 | same results, median 0.74 ms            | same results, median 0.78 ms                                 |
| Unsandboxed, Unix socket                                | — (TCP only)                            | same results, median 0.56 ms                                 |
| Sandboxed, Unix socket                                  | — (TCP only)                            | same results, median 0.55 ms; `sandboxed=yes`, no IP sockets |
| Sandboxed, told to use TCP for REST or gRPC             | REST refused: `Operation not permitted` | both refused                                                 |
| An existing socket or file at the socket path           | —                                       | refused at startup; both left untouched                      |

### Launching the other engines through the handshake

On macOS the app now starts `whisper-server`, both sherpa-onnx servers and Qdrant as it starts `llama-server`: each listens on a Unix socket in a fresh private directory per launch, and runs through the launcher once main has checked its sandbox. The fallback is `llama-server`'s: a sandbox refused before `exec` starts the engine unsandboxed on a fresh socket, `getStatus().sandbox` records why, and nothing after `exec` leads to an unsandboxed retry.

Each engine has its own profile in [`resources/sandbox`](../../resources/sandbox/), shipped in `Contents/Resources/sandbox`:

- [`whisper-server.sb`](../../resources/sandbox/whisper-server.sb) is `llama-server.sb` with whisper's parameters: `DATA` (the model) and `VAD` (the voice activity model, or the model again). Like `llama-server`, it runs from its own bundle with its own Metal shader cache.
- [`sherpa-onnx.sb`](../../resources/sandbox/sherpa-onnx.sb), for both servers, and [`qdrant.sb`](../../resources/sandbox/qdrant.sb) are deny-default without the GPU rules: both run on the CPU, so they get no IOKit, no `MTLCompilerService` and no shader cache. They run from `Resources/bin`, not a bundle of their own, so `ENGINE` is that folder, which they may read and map libraries from (sherpa loads `libonnxruntime.dylib` there), and a new `BINARY` parameter is the one file they may run. sherpa reads its model folder (`DATA`); Qdrant reads and writes its storage folder (`STORAGE`) and nothing else outside its launch directory.

Transport:

- `whisper-server` gets `--host` set to the socket path; main's requests use Node's `socketPath`.
- The sherpa-onnx servers get `--unix-socket=PATH`, and main connects with `ws`'s `ws+unix:` form. Main accepts only the startup line for the socket it gave.
- Qdrant's config, written into the launch directory, sets `service.unix_socket_path` and `grpc_port: null`, with the storage and snapshot paths it had before. `@qdrant/js-client-rest` can only reach Qdrant over TCP (it builds its own HTTP agent), so `vectorIndex` now uses [`qdrantRestClient.js`](../../src/helpers/qdrantRestClient.js), a small `http` client for the five calls it makes. The dependency is gone.

Each manager uses the socket only when the binary it found is a build with the socket patch, which is what the app ships; an older build in a development checkout keeps its loopback port, unsandboxed. Platform CI runs both sherpa-onnx servers and Qdrant on their sockets inside their profiles, through the real launcher and check, and `package-smoke.cjs` runs the packaged `whisper-server --help` and `qdrant --version` through the handshake with their shipped profiles, as it does `llama-server --version`.

**Measured** on this Mac, on AC power, with [`test-engine-managers-macos.cjs`](../../scripts/spike/isolation/handshake/test-engine-managers-macos.cjs): Loqui's own managers, loaded from a Loqui.app built the way platform CI builds it and run by that app's Electron, with Qdrant's storage in a temporary folder ([results](../../scripts/spike/isolation/handshake/results/engines-packaged-macos-27.2.1-arm64/managers.txt)). Each engine was checked from outside while it ran, then did its real work: `whisper-server` (`ggml-base.en`) and the sherpa servers (orukeet offline, nemotron streaming online) transcribed whisper.cpp's 11 s `jfk.wav`, and Qdrant created a collection, upserted, queried with and without a filter, and deleted a point.

| Launch                                   | Start, to ready | Sandbox                                 | Check from outside              | IP sockets | Result                                            |
| ---------------------------------------- | --------------- | --------------------------------------- | ------------------------------- | ---------- | ------------------------------------------------- |
| `whisper-server`, first (empty cache)    | 6.19 s          | active                                  | `sandboxed=yes`, network denied | 0          | correct transcript, 0.42 s                        |
| `whisper-server`, next two               | 0.21 s each     | active                                  | `sandboxed=yes`, network denied | 0          | correct transcript, 0.07 s                        |
| sherpa-onnx offline                      | 0.69 s          | active                                  | `sandboxed=yes`, network denied | 0          | correct transcript, 0.18 s                        |
| sherpa-onnx online                       | 0.81 s          | active                                  | `sandboxed=yes`, network denied | 0          | correct transcript, 0.68 s                        |
| Qdrant, twice                            | 0.12 s, 0.15 s  | active                                  | `sandboxed=yes`, network denied | 0          | expected query, filtered query and delete results |
| Each, with its profile `(allow default)` | 0.64–6.41 s     | refused: too loose, started unsandboxed | `sandboxed=no`                  | 0          | the same results                                  |

The check also reported `mach-lookup` and `file-read-data` denied for every sandboxed engine. Each start includes the manager's own readiness wait, and both sherpa starts include a warm-up decode. The packaged `package-smoke.cjs` passed with all three sandboxed runs.

### Engine entitlements

Until now every Mach-O in the app, the engines included, was signed with the app's entitlements ([`entitlements.mac.plist`](../../resources/mac/entitlements.mac.plist)): `allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`, microphone input and calendar access. The sandbox denies an engine the services behind the last two, but an engine has no use for any of them.

The code of the engine sandbox is now signed from one table, [`scripts/lib/mac-engine-code.cjs`](../../scripts/lib/mac-engine-code.cjs), with the hardened runtime and only what it needs:

- `llama-server.app` and the two sherpa-onnx servers keep `disable-library-validation` ([`entitlements.engine.plist`](../../resources/mac/entitlements.engine.plist)) and nothing else. They load their own dylibs, and in an ad hoc package those have no Team ID: re-signed with no entitlements, both failed to load them.
- `whisper-server.app` (statically linked), Qdrant, `macos-engine-launcher`, `macos-sandbox-check`, the dylibs in the engine bundles and `libonnxruntime.dylib` get none.

`afterPack` signs these files in an ad hoc package and keeps electron-builder from signing them again; `sign-mac.sh` and `sign-mac-local.sh` sign them from the same table. `package-smoke.cjs` checks each file's hardened runtime flag and exact entitlements, and now also runs both sherpa-onnx servers through the handshake. The release job runs it on the signed app, in steps with no signing secrets, before it uploads anything.

**Measured** on this Mac, on AC power, with an ad hoc package built the way platform CI builds it ([results](../../scripts/spike/isolation/handshake/results/entitlements-packaged-macos-27.2.1-arm64/)): `codesign --verify --deep --strict` passed, each file carried exactly the entitlements above, and `package-smoke.cjs` passed. Loqui's own managers then started every engine from that package, each `sandboxed=yes` with the network denied, and each did its real work: `llama-server` answered on Metal from an empty shader cache (6.55 s to ready, then 0.51 s), `whisper-server` and both sherpa-onnx servers transcribed `jfk.wav`, and Qdrant stored, queried and deleted. None of them needed `allow-jit` or `allow-unsigned-executable-memory`.

**Measured with a Developer ID signature** on 2026-12-03, on this Mac, on AC power ([results](../../scripts/spike/isolation/handshake/results/developer-id-packaged-macos-27.2.1-arm64/)). A fresh ad hoc package of main was signed by `sign-mac-local.sh`'s own signing steps with the owner's Developer ID identity, in the owner's logged-in session, where the login keychain is unlocked. The script's notarization steps were not run: this Mac has no notarization credentials yet.

- `codesign --verify --deep --strict` passed, and `package-smoke.cjs`, which `sign-mac-local.sh` runs on the signed app, passed: every engine file carried the hardened runtime and its own entitlements, and all five engines ran inside their sandboxes.
- Both manager harnesses then passed on the signed app with the same results as on the ad hoc package. Every engine started sandboxed, checked from outside with all seven operations denied, held none of main's credentials, and did its real work: "Paris", the same transcripts, the same Qdrant queries. Start times were unchanged (llama 6.54 s cold, 0.51 s after; whisper 6.24 s and 0.21 s; sherpa 0.76 s and 0.82 s; Qdrant 0.13 s). With an `(allow default)` profile every engine was refused after its sandboxed runs and in required mode, and in a fresh default run each started unsandboxed with one notice.
- **`disable-library-validation` is not needed with a Developer ID signature.** Copies of `llama-server.app` and both sherpa-onnx servers, re-signed with the same identity and no entitlements, loaded their own libraries and ran (`--version` and `--help`, exit 0). Every file has the same Team ID there. Ad hoc builds still need the entitlement.
- Gatekeeper rejected the signed app as `Unnotarized Developer ID`, as expected until it is notarized.

### Hardening after review

Three independent reviews of the whole design (GPT-6.2 Sol, Gemini 4 Neon, Claude Opus 5.5; recorded in the [threat model](engine-sandbox-threat-model.md#8-review-record)) led to these changes, measured on macOS 27.2.1, on AC power, with a fresh ad hoc package ([results](../../scripts/spike/isolation/handshake/results/hardening-packaged-macos-27.2.1-arm64/), [probe results](../../scripts/spike/isolation/results/shipped-profiles-macos-27.2.1-arm64/)):

- **A refused sandbox is visible, and can be made fatal.** By default the engine still starts without its sandbox, and Loqui records it, shows a system notification and a notice in the control panel. With `LOQUI_ENGINE_SANDBOX=required` it does not start. An engine that has already run sandboxed during the run does not start without its sandbox either. With an `(allow default)` profile, every engine was refused after its sandboxed runs and in required mode, with no process left; in a fresh default run each started unsandboxed and one notice per engine was recorded.
- **A sandboxed engine no longer gets main's environment.** Main keeps provider credentials in `process.env`, and every engine inherited them. A sandboxed engine now gets an allowlist. A credential put in main's environment was absent from every sandboxed engine and present in each unsandboxed one.
- **Tighter profiles.** The model files of `llama-server` and `whisper-server` are literal rules, and Qdrant reads and maps only its own binary instead of all of `Resources/bin`. All five engines still did their work: the same transcripts, the answer "Paris", the same Qdrant queries, with start times unchanged (llama 6.55 s cold and 0.51 s after; whisper 6.15 s and 0.21 s; sherpa 0.71 s and 0.81 s; Qdrant 0.13 s).
- **The check requires seven operations denied**, adding `file-write-data` and `process-fork`. Every shipped profile reported all seven denied; the `(allow default)` profile reported all seven allowed.
- **The probe ran under each shipped profile**, as the engine, with parameters shaped as main shapes them:

  | Check                                                                 | All four shipped profiles |
  | --------------------------------------------------------------------- | ------------------------- |
  | Every IP connect, send and bind (loopback, the host's addresses, any) | `EPERM`                   |
  | The allowed socket                                                    | bound and connected       |
  | Another socket in `WORK`, the host's fixture socket, `mDNSResponder`  | `EPERM`                   |
  | Read a file beside the model, list its folder, create a file there    | `EPERM`                   |
  | `posix_spawn`, `fork`                                                 | `EPERM`                   |
  | The thirteen named Mach services                                      | `kr=1100`                 |
  | Another process's arguments and launch environment (`kern.procargs2`) | readable                  |

  The last row is a finding. No rule we tried closes it: with no `sysctl-read` rule at all, with a deny for `kern.procargs2`, and without `process-info*`, the read still worked. A variable a process sets after it starts is not in that snapshot (checked with a Node process), so main's own snapshot does not hold the credentials it loads later. The processes main started afterwards with its environment did, until main stopped keeping credentials in its environment (claim 27 of the [threat model](engine-sandbox-threat-model.md)).

- **A second review round** found three more ways to a looser start, now closed: a `.env` file in the profile could turn required mode off; a compromised Qdrant could put a link in place of its storage folder and have its next sandbox given the folder the link led to; and a full disk made the socket folder fail, which led to a loopback port and an unsandboxed start after a restart. The first can no longer happen, and the other two are failed starts. The harness now also puts the online sherpa-onnx server through the refusal and fallback checks. These results are from the run after those changes.
- **The sandbox tests pass on a Mac checkout** with the real launcher and check built in `resources/bin` (67 tests). Before, the stand-ins were not found there, and one test file assumed it was not on macOS.

### Residual risks and open items

- **Deprecated and private interfaces.** `sandbox-exec` is marked deprecated in its man page, though it works on 27.2.1. `sandbox_check` is private, and so is `sandbox_init_with_parameters`, which the handshake's launcher calls. A macOS update could change or remove any of them. Each release needs a re-check on the new macOS.
- **`(allow default)` in the deny-IP profile.** It leaves IPC, files and process creation open, as the deny-default table shows. Deny-default closes them for every engine, so it is the candidate to review.
- **What deny-default still allows.** `MTLCompilerService` is an Apple XPC service the engine sends shader source to. File metadata is visible system-wide, so an engine can test whether a path exists, and read its size and times. Reading the system's libraries and frameworks is allowed, and `sysctl` reads are allowed. These were not tested for misuse.
- **Engines.** All four engines now work inside the boundary, but three of them need patches we carry:
  - whisper-server, in our own build of the OpenWhispr fork (now shipped on macOS);
  - sherpa-onnx, on top of our existing loopback patch (now shipped; see [Shipping the patched engines](#shipping-the-patched-engines));
  - Qdrant, in our own build (now shipped on macOS).

  The sherpa patch passes a Unix socket to websocketpp as its TCP socket type. That only works because the pinned websocketpp never sets TCP options on the socket.

- **Socket permissions.** Each socket file gets the process umask, so its directory being private is what restricts access.
- **The CPU engines' folder.** The sherpa-onnx servers may read everything in `Resources/bin`, the app's other helpers and engines included, because they run from that shared folder rather than a bundle of their own, and load their libraries from it. They may run only their own binary. Qdrant reads only its own binary.
- **Other processes' arguments and launch environment.** Readable inside every profile through `kern.procargs2` (see [Hardening after review](#hardening-after-review)). Main keeps the provider credentials it loads out of its environment, so the processes it starts do not carry them. A key set in the environment Loqui was started with stays readable in main's own starting environment.
- **Fallbacks a compromised engine can provoke.** In default mode, a running engine that starves another engine's check or launcher makes that engine start unsandboxed, if it has not yet run sandboxed in that run. A full disk or a link in place of Qdrant's storage folder is a failed start, not a fallback (see the [threat model](engine-sandbox-threat-model.md#6-outside-the-boundary-and-residual-risks)).
- **Not covered by these measurements:** under deny-default, services and IOKit classes beyond those the probe named were not enumerated; they are denied by the profile's default, but only the listed ones were observed. Also not covered: TCC and microphone behaviour for helpers. The notarized build was tested only with the stock `llama-server`. The patched engines were local builds.

### Verdict

- **Direct network access is denied in every case measured.** Under the candidate, the root and a `setsid` grandchild got `EPERM` for every IP connect, send and bind the probe tried:
  - TEST-NET IPv4 and IPv6, and IPv4-mapped addresses;
  - loopback, the host's own LAN and Tailscale addresses, and wildcard binds.

  A second machine could not reach the sandboxed server. Of the Unix sockets tried, only the allowed one worked.

- **Deny-default also closes IPC, files and process creation.** Files outside the allowed paths, `fork`, `posix_spawn` and every Mach service the probe tried were denied. The deny-IP profile allowed all of these except the seven Mach services on its denylist. The engines work unchanged inside it. The cost was a slower start for the Metal engines (about 7 s). A private shader cache, from each engine's own bundle in the packaged app, brought that back to 0.25 s for `llama-server` and to a 0.19 s first transcript for the patched `whisper-server`, after a first launch of about 7 s.
- **This is not proof of complete containment.** It covers the checks listed here. The remaining allowances (Metal's compiler service, file metadata, system library reads) were not tested for misuse.
- **The engines work inside both profiles.** With the three patches above, llama, whisper, Parakeet (offline and online) and Qdrant all do their real jobs inside the boundary. The 5-request samples show no material latency difference.
- **Main can check the sandbox before the engine runs.** With the pre-exec handshake, main refused every launch that was unsandboxed, sandboxed too loosely, or missing a parameter, and the engine never ran. It added about 10 ms per launch.
- **Every engine runs sandboxed in the app.** The packaged app starts `llama-server`, `whisper-server`, both sherpa-onnx servers and Qdrant on Unix sockets through the handshake, checked before they run, and falls back to an unsandboxed start only when the refusal comes before `exec`.
- **A refused sandbox is no longer silent.** It is shown, it is fatal in required mode, and it is fatal for an engine that has already run sandboxed in the run. Releases do not refuse by default.
- **The design has had an independent review.** Three reviewers read the code and these results; none ran anything. One judged it not sound and two sound with fixes. Their findings were fixed, or are listed above as residual risks.
- **Whether D16 is met is the owner's decision.** What is still open:
  - a notarized run of the patched engines. They have run signed with the owner's Developer ID, with the hardened runtime, and every check passed; Apple's notarization ticket and Gatekeeper's acceptance are what is left;
  - whether releases should refuse an engine that can't have its sandbox, which would close the fallbacks a compromised engine can provoke. On 2026-12-03 the owner kept the fallback with a notice for now, to be revisited after the first notarized release.

  Provider credentials in main's environment, the third item the reviews named, are closed: main keeps them in its memory instead.

## Linux (D15) and Windows

Not measured in this run. See Plan 07, Task 0, Steps 4–5.
