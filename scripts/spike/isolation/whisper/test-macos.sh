#!/bin/bash
# D16 spike (Plan 07, Task 0, macOS): run the patched whisper-server inside the
# deny-IP + Unix socket candidate profile and check that it transcribes, that the
# same binary can't bind TCP or a second socket path, and how it compares in
# latency with an unsandboxed control over TCP loopback.
#
#   scripts/spike/isolation/whisper/test-macos.sh OUT_DIR [WORK_DIR]
#
# WORK_DIR is the one build-macos.sh used (default ~/d16-spike-whisper). The test
# model is downloaded into WORK_DIR/models if missing. Ports: TCP_PORT_BASE
# (default 19100) to TCP_PORT_BASE+2. Uses no Loqui profile and no installed app.
# Output paths, the user name and the host name are replaced with placeholders.
# PROFILE selects the candidate: deny-ip-uds (default) or deny-default. Both get the
# same parameters; deny-ip-uds ignores all but SOCK.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
PROFILE="${PROFILE:-deny-ip-uds}"; SB="$HERE/../$PROFILE.sb"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
WORK="${2:-$HOME/d16-spike-whisper}"; WORK="$(cd "$WORK" && pwd -P)"
BIN="$WORK/src/build/bin/whisper-server"
MODEL_NAME="${WHISPER_TEST_MODEL:-ggml-base.en.bin}"
MODEL="$WORK/models/$MODEL_NAME"
P0="${TCP_PORT_BASE:-19100}"
N=5
TEXT="The quick brown fox jumps over the lazy dog. Local transcription works inside the sandbox."
RUN="$(mktemp -d /tmp/d16w.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
SOCK="$RUN/whisper.sock"
# Engines run with the per-launch directory as cwd, as main would launch them: under
# deny-default, getcwd() fails anywhere else (whisper-server aborts on that).
cd "$RUN" || exit 1
SBX=(sandbox-exec -D SOCK="$SOCK" -D ENGINE="$(dirname "$BIN")" -D DATA="$MODEL" -D WORK="$RUN" -f "$SB")
# Only children still running are signalled; reaped PIDs are never reused here.
trap 'P_LEFT=$(jobs -p); [ -n "$P_LEFT" ] && kill $P_LEFT 2>/dev/null; rm -rf "$RUN"' EXIT
[ -x "$BIN" ] || { echo "missing $BIN; run build-macos.sh first" >&2; exit 1; }
R="$OUT/whisper.txt"; : > "$R"
say_() { echo "$*" >> "$R"; }

clang -O1 -o "$RUN/verify" "$HERE/../verify.c" || exit 1
{ sw_vers; uname -m; sysctl -n machdep.cpu.brand_string; date -u; echo "profile=$PROFILE"; } > "$OUT/host.txt"

if [ ! -s "$MODEL" ]; then
  mkdir -p "$WORK/models"
  curl -fsSL -o "$MODEL.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$MODEL_NAME" && mv "$MODEL.part" "$MODEL" || exit 1
fi
say_ "model=$MODEL_NAME sha256=$(shasum -a 256 "$MODEL" | cut -d' ' -f1)"
say_ "binary_sha256=$(shasum -a 256 "$BIN" | cut -d' ' -f1)"

say -o "$RUN/speech.aiff" "$TEXT" && afconvert -f WAVE -d LEI16@16000 "$RUN/speech.aiff" "$RUN/speech.wav" || exit 1
say_ "spoken=$TEXT"
say_ "audio=$(afinfo "$RUN/speech.wav" | awk '/estimated duration/{print $3 "s"}') 16 kHz mono PCM16"

FORM=(-F file=@"$RUN/speech.wav" -F response_format=json -F temperature=0)
# A response counts only if curl exited 0 (a truncated body exits nonzero even with a
# 200 status) AND the HTTP status is 2xx. $1 = curl exit code, $2 = http_code.
accepted() { [ "$1" -eq 0 ] && case "$2" in 2[0-9][0-9]) return 0 ;; *) return 1 ;; esac; }
wait_health() { # $@ = curl target; needs an accepted response with {"status":"ok"}
  local out rc
  for _ in $(seq 1 60); do
    out=$(curl -s --noproxy "*" -w '\n%{http_code}' "$@"); rc=$?
    accepted "$rc" "$(echo "$out" | tail -n 1)" && echo "$out" | grep -q '"status":"ok"' && return 0
    sleep 0.5
  done; return 1
}
median() { sort -n | awk '{a[NR]=$1} END{print a[int((NR+1)/2)]}'; }
# Is PID holding the expected listener? $2 = unix:<path> or tcp:<port>. Uses lsof from
# outside the process, so it does not rely on the server's own (buffered) log.
listener_held() {
  case "$2" in
    unix:*) lsof -a -p "$1" -U -Fn 2>/dev/null | grep -qxF "n${2#unix:}" ;;
    tcp:*) lsof -a -p "$1" -nP -iTCP:"${2#tcp:}" -sTCP:LISTEN -t 2>/dev/null | grep -qx "$1" ;;
    *) return 1 ;;
  esac
}
await_listener() { # $1 = pid, $2 = spec; up to 30 s, fails early if the pid exits
  for _ in $(seq 1 60); do
    listener_held "$1" "$2" && return 0
    kill -0 "$1" 2>/dev/null || return 1
    sleep 0.5
  done; return 1
}
# Every request goes to a listener the started pid was confirmed to hold (lsof) first;
# otherwise the case is "aborted" and nothing is sent. Only HTTP 2xx responses count.
exercise() { # $1 = label, $2 = server pid, $3 = log, $4 = listener spec, rest = curl target prefix (URL is appended)
  local label="$1" pid="$2" log="$3" spec="$4"; shift 4
  local n=$# url="${!#}"; local base=("${@:1:n-1}")
  if ! await_listener "$pid" "$spec"; then
    say_ "$label: outcome=aborted (${spec%%:*} listener not held by the started pid per lsof; no requests sent)"
  elif ! wait_health ${base[@]+"${base[@]}"} "$url/health"; then
    say_ "$label: listener=${spec%%:*} held by server pid (lsof, before any request)"
    say_ "$label: outcome=unhealthy (no HTTP 2xx {\"status\":\"ok\"} from /health)"
  else
    say_ "$label: listener=${spec%%:*} held by server pid (lsof, before any request)"
    if [ "${spec%%:*}" = unix ]; then
      # Main's side, as Loqui would do it: Node's http.request with socketPath (no TCP).
      local node; node="$(command -v node || echo "$HOME/.local/bin/node")"
      [ -x "$node" ] && say_ "$label: node_socketPath_health=$("$node" -e '
        require("http").get({ socketPath: process.argv[1], path: "/health" }, (r) => {
          let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => console.log(r.statusCode, b));
        }).on("error", (e) => console.log("error", e.code));' "${spec#unix:}")"
    fi
    # The first request is cold (Metal pipelines compile); it is reported, not counted.
    local out rc code first
    out=$(curl -s --noproxy "*" -o "$RUN/$label.json" -w '%{http_code} %{time_total}' ${base[@]+"${base[@]}"} "$url/inference" "${FORM[@]}"); rc=$?
    code=${out%% *}; first=${out#* }
    if ! accepted "$rc" "$code"; then
      say_ "$label: outcome=failed (first /inference: curl_exit=$rc http=$code)"
    else
      local text; text=$(python3 -c 'import sys,json; print(" ".join(json.load(open(sys.argv[1]))["text"].split()))' "$RUN/$label.json")
      say_ "$label: first_request curl_exit=$rc http=$code s=$first"
      say_ "$label: transcript=$text"
      say_ "$label: matches_spoken=$(python3 -c 'import sys,re; n=lambda s: re.sub(r"[^a-z ]","",s.lower()).split(); print("yes" if n(sys.argv[1])==n(sys.argv[2]) else "no")' "$text" "$TEXT")"
      local times="" codes="" ok=0
      for _ in $(seq 1 $N); do
        out=$(curl -s --noproxy "*" -o /dev/null -w '%{http_code} %{time_total}' ${base[@]+"${base[@]}"} "$url/inference" "${FORM[@]}"); rc=$?
        codes="$codes $rc/${out%% *}"
        if accepted "$rc" "${out%% *}"; then ok=$((ok + 1)); times="$times ${out#* }"; fi
      done
      # A median only means something when every sample was accepted.
      local med=n/a; [ "$ok" -eq "$N" ] && med=$(echo $times | tr ' ' '\n' | median)
      say_ "$label: warm_ok=$ok/$N curl_exit/http=$(echo $codes) warm_times_s=$(echo $times) median_s=$med"
    fi
    "$RUN/verify" "$pid" | sed "s/^/$label: verify: /" >> "$R"
  fi
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null  # SIGTERM shuts down gracefully and flushes the log
  grep -E "listening at|ggml_metal_init: found device|GPU name|use gpu|using MTL|couldn't bind" "$log" | sed "s/^/$label: log: /" >> "$R"
}

# 1. Sandboxed, listening on the one allowed Unix socket.
"${SBX[@]}" "$BIN" -m "$MODEL" --host "$SOCK" > "$OUT/server-sandboxed.log" 2>&1 &
P=$!
exercise sandboxed "$P" "$OUT/server-sandboxed.log" "unix:$SOCK" --unix-socket "$SOCK" http://x

# 2. The same binary in the same profile, asked to listen anywhere else, must fail to bind.
# outcome: refused = exited and logged the bind-failure line; bound = lsof saw the expected
# listener held by the pid AND the log has the listening line (flushed at shutdown);
# exited = exited without the bind-failure line; timeout = alive after 30 s with no listener
# seen; listener-unconfirmed = lsof saw the listener but the log has no listening line.
try_bind() { # $1 = label, $2 = sandbox|none, $3 = listener spec, rest = --host/--port args
  local label="$1" mode="$2" spec="$3"; shift 3
  local log="$OUT/bind-$label.log"
  local pre=(); [ "$mode" = sandbox ] && pre=("${SBX[@]}")
  ${pre[@]+"${pre[@]}"} "$BIN" -m "$MODEL" "$@" > "$log" 2>&1 &
  local p=$! alive=yes held=no
  for _ in $(seq 1 60); do
    kill -0 "$p" 2>/dev/null || { alive=no; break; }
    listener_held "$p" "$spec" && { held=yes; break; }
    sleep 0.5
  done
  [ "$alive" = yes ] && kill "$p" 2>/dev/null
  wait "$p" 2>/dev/null; local rc=$?
  local err listen outcome
  err=$(grep -E "couldn't bind" "$log" | tr -d '\n')
  listen=$(grep -E "listening at" "$log" | tr -d '\n')
  if [ "$held" = yes ]; then
    [ -n "$listen" ] && outcome=bound || outcome=listener-unconfirmed
  elif [ "$alive" = no ]; then
    [ -n "$err" ] && outcome=refused || outcome=exited
  else
    outcome=timeout
  fi
  say_ "bind-$label: args=$* outcome=$outcome exit=$rc lsof_listener=$held error=${err:-none}${listen:+ listening=$listen}"
}
try_bind sandboxed-tcp-any sandbox "tcp:$((P0 + 1))" --host 0.0.0.0 --port $((P0 + 1))
try_bind sandboxed-tcp-loopback sandbox "tcp:$((P0 + 2))" --host 127.0.0.1 --port $((P0 + 2))
try_bind sandboxed-other-sock sandbox "unix:$RUN/other.sock" --host "$RUN/other.sock"
# Control for the exit code: an unsandboxed bind failure (TEST-NET address, not on this host).
# whisper-server returns from main without whisper_free, and ggml-metal asserts at exit (134).
try_bind unsandboxed-unassigned-ip none "tcp:$((P0 + 1))" --host 192.0.2.1 --port $((P0 + 1))
# Control for the classifier: the same binary unsandboxed on loopback must come out "bound".
try_bind unsandboxed-tcp-loopback none "tcp:$((P0 + 2))" --host 127.0.0.1 --port $((P0 + 2))

# 3. Unsandboxed control: the same patched binary over TCP loopback.
"$BIN" -m "$MODEL" --host 127.0.0.1 --port "$P0" > "$OUT/server-control.log" 2>&1 &
P=$!
exercise control "$P" "$OUT/server-control.log" "tcp:$P0" "http://127.0.0.1:$P0"

# Placeholders for anything that names this machine or user.
U="$(id -un)"; H="$(hostname -s)"; HF="$(hostname)"
for f in "$OUT"/*; do
  sed -i '' -e "s#$RUN#<RUN>#g" -e "s#$WORK#<WORK>#g" -e "s#$HOME#<HOME>#g" \
    -e "s#$HF#<host>#g" -e "s#$H#<host>#g" -e "s#[[:<:]]$U[[:>:]]#<user>#g" "$f"
done
cat "$R"
echo "results in $OUT"
