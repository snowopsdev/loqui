// Starts the whisper-server that scripts/build-whisper-server.js installed in
// resources/bin on a Unix socket, with whisper.cpp's own small test model from
// the pinned source, and checks that it holds no TCP listener and answers a
// transcription request through the socket. It checks where the server
// listens, not egress isolation.
//
// macOS only. Opt in with LOQUI_WHISPER_SOCKET_TEST=1 after the build.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const ENABLED = process.env.LOQUI_WHISPER_SOCKET_TEST === "1";
const ROOT = path.join(__dirname, "..", "..");
const BINARY = path.join(ROOT, "resources", "bin", "whisper-server-darwin-arm64");
const MODEL = path.join(
  ROOT,
  ".cache",
  "whisper-server",
  "darwin-arm64",
  "src",
  "models",
  "for-tests-ggml-tiny.bin"
);

function request(socketPath, { method = "GET", requestPath, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: requestPath, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function waitForHealth(socketPath, child) {
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) throw new Error(`whisper-server exited (${child.exitCode})`);
    try {
      const { status, text } = await request(socketPath, { requestPath: "/health" });
      if (status === 200 && JSON.parse(text).status === "ok") return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("whisper-server never became healthy");
}

function tcpListeners(pid) {
  try {
    return execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.startsWith("n"));
  } catch (error) {
    if (error.status === 1) return []; // lsof exits 1 when nothing matches
    throw error;
  }
}

// One second of 16 kHz mono 16-bit silence.
function silentWav() {
  const samples = 16000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

test(
  "the built whisper-server can listen on a Unix socket alone",
  {
    skip:
      (!ENABLED && "set LOQUI_WHISPER_SOCKET_TEST=1 to start the native server") ||
      (process.platform !== "darwin" && "whisper-server is built from source on macOS only"),
    timeout: 180000,
  },
  async (t) => {
    assert.ok(fs.existsSync(BINARY), `${BINARY} is missing; run scripts/build-whisper-server.js`);
    assert.ok(fs.existsSync(MODEL), `${MODEL} is missing; run scripts/build-whisper-server.js`);
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "whisper-unix-")));
    const socket = path.join(cwd, "w.sock");
    // CPU only: hosted CI runners' virtual GPUs can't be relied on for Metal,
    // and the socket is what this checks. The shipped build keeps Metal.
    const child = spawn(BINARY, ["-m", MODEL, "--host", socket, "-t", "1", "--no-gpu"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
        await exited;
        clearTimeout(timer);
      }
      fs.rmSync(cwd, { recursive: true, force: true });
    });

    await waitForHealth(socket, child).catch((error) => {
      throw new Error(`${error.message}: ${output.slice(-800)}`);
    });
    assert.ok(fs.statSync(socket).isSocket());
    const listeners = tcpListeners(child.pid);
    t.diagnostic(`pid ${child.pid} TCP listeners: ${JSON.stringify(listeners)}`);
    assert.deepEqual(listeners, []);

    const boundary = "loqui-whisper-test";
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="silence.wav"\r\n` +
          "Content-Type: audio/wav\r\n\r\n"
      ),
      silentWav(),
      Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${boundary}--\r\n`
      ),
    ]);
    const { status, text } = await request(socket, {
      method: "POST",
      requestPath: "/inference",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length,
      },
      body,
    });
    t.diagnostic(`/inference ${status}: ${text.slice(0, 200)}`);
    assert.equal(status, 200);
    assert.equal(typeof JSON.parse(text).text, "string");
  }
);
