// D16 spike: the main-process side of the pre-exec handshake, in Node as Loqui's
// main would run it. Not production code.
//
//   node main.js --launcher L --verify V --profile P.sb --work WORK [-D KEY=VALUE]...
//     [--require OP,OP] [--sock SOCK --health PATH [--request METHOD PATH BODYFILE]]
//     [--ack TEXT | --no-ack] [--log FILE] -- ENGINE [ARGS...]
//
// It spawns the launcher with a control channel on fd 3, waits for
// "sandboxed PID", checks that PID from outside with sandbox_check (verify),
// and writes "exec\n" only if the process is sandboxed and every required
// operation is denied. Otherwise it kills the launcher, so the engine never runs.
// --ack and --no-ack exist to test the launcher's refusal paths.
// Prints key=value lines. Exit: 0 ran, 3 refused, 4 launcher failed before
// ready, 5 exec failed, 6 the engine ran but health or the request failed, or a
// short-lived engine did not exit 0.
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");

const DEFAULT_REQUIRE = ["network-outbound", "network-bind", "network-inbound"];

function parseArgs(argv) {
  const o = { params: [], require: DEFAULT_REQUIRE, ack: "exec\n", engine: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--") {
      o.engine = argv.slice(i + 1);
      break;
    } else if (a === "--launcher") o.launcher = next();
    else if (a === "--verify") o.verify = next();
    else if (a === "--profile") o.profile = next();
    else if (a === "--work") o.work = next();
    else if (a === "-D") o.params.push(next());
    else if (a === "--require") o.require = next().split(",");
    else if (a === "--sock") o.sock = next();
    else if (a === "--health") o.health = next();
    else if (a === "--request") o.request = [next(), next(), next()];
    else if (a === "--ack") o.ack = next().replace(/\\n/g, "\n");
    else if (a === "--no-ack") o.ack = null;
    else if (a === "--log") o.log = next();
    else throw new Error(`unknown argument: ${a}`);
  }
  // The launcher reads one line, so a test go-ahead must end in a newline or it would wait forever.
  if (o.ack !== null && !o.ack.endsWith("\n")) throw new Error("--ack must end with \\n");
  if (!o.launcher || !o.verify || !o.profile || !o.work || !o.engine?.length) {
    throw new Error("missing --launcher, --verify, --profile, --work or -- ENGINE");
  }
  return o;
}

const t0 = process.hrtime.bigint();
const ms = () => (Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1);
const out = (k, v) => console.log(`${k}=${v}`);

// verify prints "sandboxed=yes|no" and "OP(no filter)=allowed|denied" per operation.
function checkPolicy(verifyBin, pid, required) {
  const report = {};
  const text = execFileSync(verifyBin, [String(pid)], { encoding: "utf8" });
  for (const line of text.trim().split("\n")) {
    const m = /^([a-z-]+)(?:\(no filter\))?=(.*)$/.exec(line);
    if (m) report[m[1]] = m[2];
  }
  const problems = [];
  if (report.sandboxed !== "yes") problems.push(`sandboxed=${report.sandboxed}`);
  for (const op of required) if (report[op] !== "denied") problems.push(`${op}=${report[op]}`);
  return { report, problems };
}

function request(sock, method, path, body) {
  return new Promise((resolve) => {
    const req = http.request(
      { socketPath: sock, method, path, headers: { "content-type": "application/json" } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", (e) => resolve({ status: 0, body: e.code || e.message }));
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
    if (body) req.write(body);
    req.end();
  });
}

async function waitHealthy(sock, path, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (fs.existsSync(sock) && (await request(sock, "GET", path)).status === 200) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function inspectEngine(o, pid) {
  out(
    "engine.image",
    execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim()
  );
  const { report, problems } = checkPolicy(o.verify, pid, o.require);
  for (const [k, v] of Object.entries(report)) out(`engine.verify.${k}`, v);
  out("engine.verify", problems.length ? `FAILED ${problems.join(" ")}` : "ok");
  return problems.length === 0;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const log = o.log ? fs.createWriteStream(o.log) : null;
  const args = ["-C", o.work, o.profile, ...o.params, "--", ...o.engine];
  const child = spawn(o.launcher, args, { cwd: o.work, stdio: ["ignore", "pipe", "pipe", "pipe"] });
  if (log) {
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
  } else {
    // Drain the pipes, or a chatty engine blocks once they fill.
    child.stdout.resume();
    child.stderr.resume();
  }
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  // Every path waits for the child's stdio to close and the log to flush, so an
  // absent line in the log means the child never wrote it.
  const closed = new Promise((r) => child.on("close", r));
  const done = async (code) => {
    await closed;
    if (log) await new Promise((r) => log.end(r));
    return code;
  };
  const ctl = child.stdio[3];
  out("spawned.pid", child.pid);

  let buf = "";
  let state = "waiting";
  let execFailed = null;
  const lines = [];
  const ended = new Promise((r) => ctl.on("close", r));
  const ready = new Promise((resolve) => {
    ctl.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (state === "waiting") resolve(line);
        else if (line.startsWith("exec-failed ")) execFailed = line.slice(12);
        else lines.push(line);
      }
    });
    ctl.on("close", () => resolve(null));
    setTimeout(() => resolve("timeout"), 10000);
  });

  const line = await ready;
  const m = line && /^sandboxed (\d+)$/.exec(line);
  if (!m) {
    out("ready", line === null ? "EOF before ready" : JSON.stringify(line));
    child.kill("SIGKILL");
    const ex = await exited;
    out("launcher.exit", ex.code ?? ex.signal);
    return done(4);
  }
  out("ready.ms", ms());
  const pid = Number(m[1]);
  if (pid !== child.pid) {
    out("decision", `refused pid-mismatch reported=${pid} spawned=${child.pid}`);
    child.kill("SIGKILL");
    await exited;
    return done(3);
  }

  const tv = process.hrtime.bigint();
  const { report, problems } = checkPolicy(o.verify, pid, o.require);
  out("verify.ms", (Number(process.hrtime.bigint() - tv) / 1e6).toFixed(1));
  for (const [k, v] of Object.entries(report)) out(`verify.${k}`, v);
  if (problems.length) {
    out("decision", `refused ${problems.join(" ")}`);
    child.kill("SIGKILL");
    const ex = await exited;
    out("launcher.exit", ex.code ?? ex.signal);
    return done(3);
  }

  state = "acked";
  if (o.ack !== "exec\n") {
    // Test modes: the launcher must exit without running the engine.
    if (o.ack === null) {
      out("decision", "go (test: closing the control channel without the go-ahead)");
      ctl.end();
    } else {
      out("decision", `go (test: sending ${JSON.stringify(o.ack)})`);
      ctl.write(o.ack);
    }
    const ex = await exited;
    await ended;
    if (lines.length) out("control.after", JSON.stringify(lines));
    out("launcher.exit", ex.code ?? ex.signal);
    return done(4);
  }
  out("decision", "go");
  ctl.write(o.ack);
  // The launcher reports every failure after the go-ahead on fd 3 before it
  // exits, and fd 3 is close-on-exec, so EOF with no such line means exec ran.
  await ended;
  if (execFailed !== null) {
    out("exec", `failed ${execFailed}`);
    const ex = await exited;
    out("launcher.exit", ex.code ?? ex.signal);
    return done(5);
  }
  out("exec", "ok");
  out("exec.ms", ms());
  // EOF on a socket pair means no process holds the other end any more, so if
  // the engine is still alive it kept no copy of the control channel.
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  out(
    "engine.controlChannel",
    alive ? "released (EOF while the engine runs)" : "EOF (engine already exited)"
  );

  let ok;
  if (o.sock && o.health) {
    // Only a server is still running here; a short-lived engine may already be gone.
    ok = inspectEngine(o, pid);
    const healthy = await waitHealthy(o.sock, o.health, 90000);
    out("health", healthy ? "ok" : "FAILED");
    if (healthy) out("health.ms", ms());
    ok = ok && healthy;
    if (healthy && o.request) {
      const [method, path, bodyFile] = o.request;
      const tr = process.hrtime.bigint();
      const r = await request(o.sock, method, path, fs.readFileSync(bodyFile, "utf8"));
      out("request.ms", (Number(process.hrtime.bigint() - tr) / 1e6).toFixed(1));
      out("request.status", r.status);
      out("request.body", JSON.stringify(r.body.slice(0, 300)));
      ok = ok && r.status === 200;
    }
    child.kill("SIGTERM");
  }
  const ex = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 60000))]);
  if (!ex) child.kill("SIGKILL");
  const fin = ex || (await exited);
  out("engine.exit", fin.code ?? fin.signal);
  // A server is stopped by main; a short-lived engine must finish on its own with 0.
  if (!(o.sock && o.health)) ok = ex !== null && fin.code === 0;
  return done(ok ? 0 : 6);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.stack || String(e));
    process.exit(2);
  }
);
