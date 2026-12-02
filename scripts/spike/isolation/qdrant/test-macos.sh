#!/bin/bash
# D16 spike (Plan 07, Task 0): run the patched Qdrant (build-macos.sh) inside
# the deny-IP + Unix socket candidate profile and record the evidence.
#
#   scripts/spike/isolation/qdrant/test-macos.sh OUT_DIR [QDRANT_BIN]
#
# QDRANT_BIN defaults to ~/Projects/d16-spike/qdrant/src/target/release/qdrant.
# Needs: clang, python3, curl, lsof, /usr/bin/sandbox-exec. Optional: node + npm
# (CLIENT=1, default) to run @qdrant/js-client-rest over the socket.
# Uses no Loqui profile or Loqui qdrant data: all storage is in a fresh temp dir.
# Fixed TCP ports for the TCP cases: 19303-19305 (a case aborts if one is taken).
# PROFILE selects the candidate: deny-ip-uds (default) or deny-default. Both get the
# same parameters; deny-ip-uds ignores all but SOCK.
# Qdrant has no model, so DATA is its own directory.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ISO="$(cd "$HERE/.." && pwd)"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
QBIN="${2:-$HOME/Projects/d16-spike/qdrant/src/target/release/qdrant}"
CLIENT="${CLIENT:-1}"
RUN="$(mktemp -d /tmp/d16q.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
QDIR="$(cd "$(dirname "$QBIN")" && pwd -P)"
QBIN="$QDIR/$(basename "$QBIN")"  # each case starts Qdrant from its own directory
# Only still-running background jobs of this shell are signalled (reaped ones drop out).
trap 'kill $(jobs -pr) 2>/dev/null; rm -rf "$RUN"' EXIT
R="$OUT/qdrant.txt"; : > "$R"
say() { echo "$*" | tee -a "$R"; }

clang -O1 -o "$RUN/verify" "$ISO/verify.c" || exit 1
{ sw_vers; uname -m; date -u; "$QBIN" --version 2>/dev/null; echo "profile=${PROFILE:-deny-ip-uds}"; } > "$OUT/host.txt"

# config NAME [extra service lines...]: a minimal Loqui-like config, gRPC off.
config() {
  local name="$1"; shift
  mkdir -p "$RUN/$name"
  {
    echo "storage:"
    echo "  storage_path: $RUN/$name/storage"
    echo "  snapshots_path: $RUN/$name/snapshots"
    echo "service:"
    echo "  host: 127.0.0.1"
    for l in "$@"; do echo "  $l"; done
    echo "telemetry_disabled: true"
    echo "log_level: INFO"
  } > "$RUN/$name/config.yaml"
  echo "$RUN/$name/config.yaml"
}
# start NAME SANDBOX(0/1) CONFIG SOCK: runs qdrant with Loqui's flags, cwd = its dir.
# SOCK is the one Unix socket path the profile allows (each case uses a fresh one).
start() {
  local name="$1" sb="$2" cfg="$3" sock="$4"
  if [ "$sb" = 1 ]; then
    (cd "$RUN/$name" && exec sandbox-exec -D SOCK="$sock" -D ENGINE="$QDIR" -D DATA="$QDIR" \
      -D WORK="$RUN" -f "$ISO/${PROFILE:-deny-ip-uds}.sb" \
      "$QBIN" --disable-telemetry --config-path "$cfg") > "$OUT/$name.log" 2>&1 &
  else
    (cd "$RUN/$name" && exec "$QBIN" --disable-telemetry --config-path "$cfg") > "$OUT/$name.log" 2>&1 &
  fi
  P=$!
}
# stop PID: signal and reap one of our own children.
stop() { kill "$1" 2>/dev/null; wait "$1" 2>/dev/null; }
q() { curl -s --max-time 10 ${CURL[@]+"${CURL[@]}"} "$@"; }
is2xx() { [[ "$1" =~ ^2[0-9][0-9]$ ]]; }
# A response counts only if curl exits 0 (complete transfer) AND the status is 2xx;
# curl can report http_code=200 for a truncated body (e.g. exit 18).
# rq ARGS...: one request; prints the body, or a REJECTED line (then returns 1).
rq() {
  local out code rc
  out=$(q -w '\n%{http_code}' "$@"); rc=$?
  code=${out##*$'\n'}; out=${out%$'\n'*}
  if [ "$rc" = 0 ] && is2xx "$code"; then printf '%s\n' "$out"; return 0; fi
  echo "REJECTED curl_exit=$rc http=$code"; return 1
}
# st ARGS...: body discarded; prints "<time_total>" on success, else a REJECTED line.
st() {
  local r rc
  r=$(q -o /dev/null -w '%{http_code} %{time_total}' "$@"); rc=$?
  if [ "$rc" = 0 ] && is2xx "${r%% *}"; then echo "${r#* }"; return 0; fi
  echo "REJECTED curl_exit=$rc http=${r%% *}"; return 1
}
port_free() { ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
# ready NAME PID ENDPOINT: true only if our PID is alive, answers /readyz (curl exit 0, 2xx) on the
# expected endpoint, and that endpoint (socket path or TCP port) is held by our PID.
# Every data operation below is gated on it, so nothing else can be mutated.
ready() {
  local name="$1" pid="$2" ep="$3" ok=0
  for _ in $(seq 1 100); do
    kill -0 "$pid" 2>/dev/null || break
    if st "$BASE/readyz" >/dev/null; then ok=1; break; fi
    sleep 0.2
  done
  if [ "$ok" = 1 ] && kill -0 "$pid" 2>/dev/null; then
    case "$ep" in
      /*) lsof -nP -a -p "$pid" -U 2>/dev/null | grep -qF "$ep" || ok=0 ;;
      *)  lsof -nP -a -p "$pid" -iTCP:"$ep" -sTCP:LISTEN >/dev/null 2>&1 || ok=0 ;;
    esac
  else
    ok=0
  fi
  if [ "$ok" = 1 ]; then say "[$name] ready: pid $pid alive, /readyz ok, $ep held by pid"; return 0; fi
  say "[$name] ABORTED: our server is not verifiably ready on $ep; no data operations run"
  return 1
}

# Deterministic 384-d vectors (the size Loqui's notes collection uses).
python3 - "$RUN" <<'EOF'
import json, math, random, sys
run = sys.argv[1]; rnd = random.Random(7)
def vec():
    v = [rnd.gauss(0, 1) for _ in range(384)]; n = math.sqrt(sum(x * x for x in v)); return [x / n for x in v]
pts = [{"id": i, "vector": vec(), "payload": {"title": f"note {i}", "even": i % 2 == 0}} for i in range(1, 201)]
json.dump({"points": pts}, open(f"{run}/points.json", "w"))
target = pts[41]["vector"]  # id 42
noisy = [x + 0.01 * rnd.gauss(0, 1) for x in target]
json.dump({"query": noisy, "limit": 3, "with_payload": True}, open(f"{run}/query.json", "w"))
json.dump({"vector": noisy, "limit": 3, "with_payload": True}, open(f"{run}/search.json", "w"))
json.dump({"query": noisy, "limit": 3, "filter": {"must": [{"key": "even", "match": {"value": False}}]}},
          open(f"{run}/query-filter.json", "w"))
EOF

# exercise LABEL: create collection, upsert, query, search, filtered query, 5 timed queries.
# Every request must complete (curl exit 0) with HTTP 200-299; anything else is recorded
# as a failure, its body is not counted as a result and its time not as a latency sample.
exercise() {
  local label="$1" bad=0 out
  # chk NAME OUT RC: record a request; on a rejected response mark the case failed.
  chk() { if [ "$3" = 0 ]; then say "[$label] $1: $2"; else bad=$((bad + 1)); say "[$label] $1: FAILED ($2)"; fi; }
  local J=(-H content-type:application/json)
  out=$(rq -X PUT "$BASE/collections/notes" "${J[@]}" -d '{"vectors":{"size":384,"distance":"Cosine"}}'); chk "create collection" "$out" $?
  out=$(rq -X PUT "$BASE/collections/notes/points?wait=true" "${J[@]}" --data-binary @"$RUN/points.json"); chk "upsert 200 points" "$out" $?
  out=$(rq -X POST "$BASE/collections/notes/points/count" "${J[@]}" -d '{"exact":true}'); chk "count" "$out" $?
  local top rc
  top=$(rq -X POST "$BASE/collections/notes/points/query" "${J[@]}" --data-binary @"$RUN/query.json"); rc=$?
  if [ "$rc" = 0 ]; then
    chk "query (near id 42)" "$(echo "$top" | python3 -c 'import sys,json; r=json.load(sys.stdin)["result"]["points"]; print([(p["id"], round(p["score"],4), p["payload"]["title"]) for p in r])')" 0
    chk "query top-1 is 42" "$(echo "$top" | python3 -c 'import sys,json; print(json.load(sys.stdin)["result"]["points"][0]["id"] == 42)')" 0
  else
    chk "query (near id 42)" "$top" 1
  fi
  out=$(rq -X POST "$BASE/collections/notes/points/search" "${J[@]}" --data-binary @"$RUN/search.json"); rc=$?
  [ "$rc" = 0 ] && out=$(echo "$out" | python3 -c 'import sys,json; print([(p["id"], round(p["score"],4)) for p in json.load(sys.stdin)["result"]])')
  chk "search (legacy endpoint)" "$out" $rc
  out=$(rq -X POST "$BASE/collections/notes/points/query" "${J[@]}" --data-binary @"$RUN/query-filter.json"); rc=$?
  [ "$rc" = 0 ] && out=$(echo "$out" | python3 -c 'import sys,json; print([(p["id"], round(p["score"],4)) for p in json.load(sys.stdin)["result"]["points"]])')
  chk "query filtered to odd ids" "$out" $rc
  out=$(st -X POST "$BASE/collections/notes/points/query" "${J[@]}" --data-binary @"$RUN/query.json") \
    || chk "warm-up query" "$out" 1  # warm-up
  local times=() r
  for _ in 1 2 3 4 5; do
    if r=$(st -X POST "$BASE/collections/notes/points/query" "${J[@]}" --data-binary @"$RUN/query.json"); then
      times+=("$r")
    else
      chk "timed query" "$r" 1
    fi
  done
  say "[$label] query latency s (accepted runs: ${#times[@]}/5): ${times[*]-}"
  if [ "${#times[@]}" = 5 ]; then
    say "[$label] query latency median s: $(printf '%s\n' "${times[@]}" | sort -n | sed -n 3p)"
  else
    say "[$label] query latency median s: n/a (not all 5 requests were accepted)"
  fi
  say "[$label] all data requests accepted (curl exit 0 and 2xx): $([ "$bad" = 0 ] && echo yes || echo "no ($bad failed)")"
}

T0="$(date '+%Y-%m-%d %H:%M:%S')"

unix_summary() {  # Unix sockets: total, and the named (path-bound) ones.
  lsof -nP -a -p "$2" -U 2>/dev/null > "$OUT/$1-lsof-unix.txt"
  say "[$1] lsof unix sockets: $(tail -n +2 "$OUT/$1-lsof-unix.txt" | wc -l | tr -d ' ') total; named: $(awk 'NR>1 && $NF ~ /^\// {print $NF}' "$OUT/$1-lsof-unix.txt" | sort -u | tr '\n' ' ')"
}

# 1. Sandboxed, REST on the one allowed Unix socket.
SOCK="$RUN/sandboxed-uds.sock"
CFG=$(config sandboxed-uds "http_port: 19301" "grpc_port: null" "unix_socket_path: $SOCK")
start sandboxed-uds 1 "$CFG" "$SOCK"; SB_PID=$P
CURL=(--unix-socket "$SOCK"); BASE="http://localhost"
if ready sandboxed-uds "$SB_PID" "$SOCK"; then
  exercise sandboxed-uds
  "$RUN/verify" "$SB_PID" | sed 's/^/[sandboxed-uds] verify: /' | tee -a "$R"
  say "[sandboxed-uds] lsof IP sockets: $(lsof -nP -a -p "$SB_PID" -i 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')"
  unix_summary sandboxed-uds "$SB_PID"

  # 1b. The real client library over the socket (undici Agent with connect.socketPath).
  if [ "$CLIENT" = 1 ] && command -v node >/dev/null && command -v npm >/dev/null; then
    mkdir -p "$RUN/node" && cp "$HERE/client-uds.js" "$RUN/node/" && (cd "$RUN/node" && npm init -y >/dev/null && \
      npm install --silent --no-audit --no-fund @qdrant/js-client-rest@1.20.0 >/dev/null 2>&1)
    (cd "$RUN/node" && node client-uds.js "$SOCK" "$RUN/query.json") 2>&1 | sed 's/^/[sandboxed-uds] js-client: /' | tee -a "$R"
  fi
fi
stop "$SB_PID"

# 2. The same binary inside the same profile, configured for TCP REST + gRPC: must fail to bind.
CFG=$(config sandboxed-tcp "http_port: 19303" "grpc_port: 19304")
port_free 19303 && port_free 19304 || { say "[sandboxed-tcp] ABORTED: 19303/19304 already in use"; exit 1; }
start sandboxed-tcp 1 "$CFG" "$RUN/sandboxed-tcp.sock"; P2=$P
sleep 8
say "[sandboxed-tcp] still running after 8s: $(kill -0 "$P2" 2>/dev/null && echo yes || echo no)"
say "[sandboxed-tcp] curl 127.0.0.1:19303: $(curl -s --max-time 3 -o /dev/null -w '%{http_code} exit=' http://127.0.0.1:19303/readyz; echo $?)"
say "[sandboxed-tcp] lsof IP sockets: $(lsof -nP -a -p "$P2" -i 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')"
grep -E "ERROR|Operation not permitted|panicked" "$OUT/sandboxed-tcp.log" | sed 's/\x1b\[[0-9;]*m//g; s/^/[sandboxed-tcp] log: /' | tee -a "$R"
stop "$P2"

# 2b. REST on the allowed socket but gRPC on TCP: the gRPC bind must fail too.
#     (In case 2 qdrant exits on the REST failure before it reaches gRPC.)
SOCK="$RUN/sandboxed-grpc.sock"
CFG=$(config sandboxed-grpc "http_port: 19301" "grpc_port: 19304" "unix_socket_path: $SOCK")
port_free 19304 || { say "[sandboxed-grpc] ABORTED: 19304 already in use"; exit 1; }
start sandboxed-grpc 1 "$CFG" "$SOCK"; P2=$P
sleep 8
say "[sandboxed-grpc] still running after 8s: $(kill -0 "$P2" 2>/dev/null && echo yes || echo no)"
say "[sandboxed-grpc] REST over socket: $(curl -s --fail --max-time 3 --unix-socket "$SOCK" -w " http=%{http_code}" http://localhost/readyz)"
say "[sandboxed-grpc] tcp connect 127.0.0.1:19304: $(curl -s --max-time 3 -o /dev/null -w '%{http_code} exit=' http://127.0.0.1:19304/; echo $?)"
say "[sandboxed-grpc] lsof IP sockets: $(lsof -nP -a -p "$P2" -i 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')"
grep -E "ERROR|gRPC|Operation not permitted|panicked" "$OUT/sandboxed-grpc.log" | sed 's/\x1b\[[0-9;]*m//g; s/^/[sandboxed-grpc] log: /' | tee -a "$R"
stop "$P2"

# 2c. An existing path at unix_socket_path must be refused and left untouched:
#     a live socket owned by another listener, and a regular file.
LIVE="$RUN/live.sock"
python3 -c 'import socket, sys
s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen()
while True:
    c, _ = s.accept(); c.sendall(b"other-listener-alive"); c.close()' "$LIVE" &
L_PID=$!
for _ in $(seq 1 50); do [ -S "$LIVE" ] && break; sleep 0.1; done
probe_live() { python3 -c 'import socket, sys
s = socket.socket(socket.AF_UNIX); s.settimeout(2); s.connect(sys.argv[1]); print(s.recv(64).decode())' "$LIVE" 2>&1 | tail -1; }
INODE0=$(stat -f %i "$LIVE")
say "[existing-socket] before: type=$(stat -f %HT "$LIVE") inode=$INODE0 probe=$(probe_live)"
CFG=$(config existing-socket "http_port: 19301" "grpc_port: null" "unix_socket_path: $LIVE")
start existing-socket 1 "$CFG" "$LIVE"; P5=$P
for _ in $(seq 1 50); do kill -0 "$P5" 2>/dev/null || break; sleep 0.2; done
say "[existing-socket] qdrant still running after up to 10s: $(kill -0 "$P5" 2>/dev/null && echo yes || echo no)"
stop "$P5"
say "[existing-socket] after: type=$(stat -f %HT "$LIVE" 2>&1) inode=$(stat -f %i "$LIVE" 2>&1) same-inode=$([ "$(stat -f %i "$LIVE" 2>/dev/null)" = "$INODE0" ] && echo yes || echo no) probe=$(probe_live)"
grep -E "ERROR|already exists|^Error" "$OUT/existing-socket.log" | sed 's/^/[existing-socket] log: /' | tee -a "$R"
stop "$L_PID"

FILE="$RUN/existing-file.sock"; echo "precious" > "$FILE"
CFG=$(config existing-file "http_port: 19301" "grpc_port: null" "unix_socket_path: $FILE")
start existing-file 1 "$CFG" "$FILE"; P6=$P
for _ in $(seq 1 50); do kill -0 "$P6" 2>/dev/null || break; sleep 0.2; done
say "[existing-file] qdrant still running after up to 10s: $(kill -0 "$P6" 2>/dev/null && echo yes || echo no)"
stop "$P6"
say "[existing-file] after: type=$(stat -f %HT "$FILE" 2>&1) content=$(cat "$FILE" 2>&1)"
grep -E "ERROR|already exists|^Error" "$OUT/existing-file.log" | sed 's/^/[existing-file] log: /' | tee -a "$R"

# 3. Unsandboxed control over TCP 127.0.0.1 (Loqui's current transport).
CFG=$(config control-tcp "http_port: 19305" "grpc_port: null")
port_free 19305 || { say "[control-tcp] ABORTED: 19305 already in use"; exit 1; }
start control-tcp 0 "$CFG" ""; P3=$P
CURL=(); BASE="http://127.0.0.1:19305"
if ready control-tcp "$P3" 19305; then
  exercise control-tcp
  "$RUN/verify" "$P3" | sed 's/^/[control-tcp] verify: /' | tee -a "$R"
  lsof -nP -a -p "$P3" -i 2>/dev/null | awk 'NR>1{print "[control-tcp] lsof ip: " $5, $8, $9, $10}' | tee -a "$R"
  unix_summary control-tcp "$P3"
fi
stop "$P3"

# 4. Unsandboxed over the Unix socket, to separate transport cost from sandbox cost.
SOCK="$RUN/control.sock"
CFG=$(config control-uds "http_port: 19301" "grpc_port: null" "unix_socket_path: $SOCK")
start control-uds 0 "$CFG" ""; P4=$P
CURL=(--unix-socket "$SOCK"); BASE="http://localhost"
if ready control-uds "$P4" "$SOCK"; then exercise control-uds; fi
stop "$P4"

# Anything the sandbox denied for qdrant during the run (kernel Sandbox log).
sleep 2
log show --start "$T0" --style compact --predicate 'sender == "Sandbox" AND eventMessage CONTAINS "qdrant"' \
  > "$OUT/sandbox-denials.log" 2>&1
say "sandbox denial log lines mentioning qdrant: $(grep -c 'deny' "$OUT/sandbox-denials.log")"
grep -o 'deny([0-9]*) [a-z-]* [^ ]*' "$OUT/sandbox-denials.log" | sort | uniq -c | sed 's/^/denied: /' | tee -a "$R"
for f in "$OUT"/*.log; do
  say "$(basename "$f"): $(grep -cE ' (WARN|ERROR) ' "$f") WARN/ERROR lines"
done

# The repo is public: strip ANSI colours, the run dir, home paths, user and host names.
for f in "$OUT"/*; do
  perl -pi -e 's/\e\[[0-9;]*m//g; s#\Q'"$RUN"'\E#RUNDIR#g; s#\Q'"$HOME"'\E#HOME#g; s#/Users/[^/ ]+#/Users/USER#g; s/\b\Q'"$(id -un)"'\E\b/USER/g; s/\b\Q'"$(hostname -s)"'\E\b/HOST/gi' "$f"
done
echo "results in $OUT"
