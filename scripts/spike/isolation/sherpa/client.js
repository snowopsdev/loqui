// D16 spike WebSocket client for the sherpa-onnx servers. It speaks the
// protocol src/helpers/parakeetWsServer.js speaks, one connection per
// transcription as Loqui does, over TCP or a Unix socket.
//
//   node client.js offline|online URL WAV [RUNS]
//
// URL: ws://127.0.0.1:PORT or ws+unix:///abs/path.sock (ws's Unix socket form).
// WAV: mono 16-bit PCM at 16 kHz. Prints one JSON line per run, after one
// untimed warm-up (1 s of silence, as ParakeetWsServer._warmUp does).
const fs = require("fs");
const WebSocket = require("ws");

const [mode, url, wavPath, runsArg] = process.argv.slice(2);
const RUNS = Number(runsArg) || 1;
const ONLINE_CHUNK_BYTES = 8000 * 4; // as parakeetWsServer.js

function readWavFloat32(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${file} is not a WAVE file`);
  }
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      fmt = {
        channels: buf.readUInt16LE(off + 10),
        rate: buf.readUInt32LE(off + 12),
        bits: buf.readUInt16LE(off + 22),
      };
    } else if (id === "data") {
      if (!fmt || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16) {
        throw new Error(`need mono 16-bit 16 kHz, got ${JSON.stringify(fmt)}`);
      }
      const n = size / 2;
      const out = Buffer.alloc(n * 4);
      for (let i = 0; i < n; i++) out.writeFloatLE(buf.readInt16LE(off + 8 + i * 2) / 32768, i * 4);
      return out;
    }
    off += 8 + size + (size & 1);
  }
  throw new Error(`${file} has no data chunk`);
}

function offline(samples) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let result = "";
    ws.on("open", () => {
      const msg = Buffer.alloc(8 + samples.length);
      msg.writeInt32LE(16000, 0);
      msg.writeInt32LE(samples.length, 4);
      samples.copy(msg, 8);
      ws.send(msg);
    });
    ws.on("message", (data) => {
      result += data.toString();
      ws.send("Done");
    });
    ws.on("close", () => (result ? resolve(result) : reject(new Error("closed without a result"))));
    ws.on("error", reject);
  });
}

function online(samples) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const segments = new Map();
    let partial = "";
    ws.on("open", () => {
      for (let o = 0; o < samples.length; o += ONLINE_CHUNK_BYTES) {
        ws.send(samples.subarray(o, o + ONLINE_CHUNK_BYTES));
      }
      ws.send("Done");
    });
    ws.on("message", (data) => {
      const m = data.toString();
      if (m === "Done!") return ws.close();
      let p;
      try {
        p = JSON.parse(m);
      } catch {
        p = { text: m };
      }
      const t = String(p.text ?? "").trim();
      if (!t) return;
      if (p.is_final) {
        segments.set(p.segment, t);
        partial = "";
      } else {
        partial = t;
      }
    });
    ws.on("close", () => resolve([...segments.values(), partial].filter(Boolean).join(" ")));
    ws.on("error", reject);
  });
}

function text(raw) {
  try {
    return JSON.parse(raw).text.trim();
  } catch {
    return String(raw).trim();
  }
}

(async () => {
  const samples = readWavFloat32(wavPath);
  const run = mode === "online" ? online : offline;
  await run(Buffer.alloc(16000 * 4)); // warm-up
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint();
    const raw = await run(samples);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(
      JSON.stringify({
        mode,
        run: i + 1,
        ms: Math.round(ms),
        text: mode === "online" ? raw : text(raw),
      })
    );
  }
})().catch((error) => {
  console.log(JSON.stringify({ mode, error: error.message }));
  process.exitCode = 1;
});
