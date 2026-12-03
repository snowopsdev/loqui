const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

// macOS limits a Unix socket path (sockaddr_un.sun_path) to 104 bytes, NUL included.
const MAX_SOCKET_PATH_BYTES = 103;

/**
 * Local engines listen on a Unix socket instead of a 127.0.0.1 port where the
 * engine binary supports it. A socket in a private directory can't be reached
 * by other users, by a browser page, or by anything that can only speak TCP,
 * and it is what the D16 sandbox lets an engine listen on.
 *
 * Only macOS for now, where Loqui ships engine builds that can: llama-server
 * (the pinned build, which listens on a socket when --host ends in ".sock"),
 * and our patched whisper-server, sherpa-onnx servers and Qdrant. Each manager
 * also checks that the binary it found is such a build. Linux can load older
 * GPU packs, and its engine isolation (D15) is separate work.
 */
function engineSocketsSupported(platform = process.platform) {
  return platform === "darwin";
}

/**
 * A fresh 0700 directory per launch, holding the socket path. The path is the
 * resolved one (macOS temp lives under /private), since that is what a
 * sandbox profile has to name. Returns null if the path would be too long; the
 * caller then falls back to a loopback port, which the sandbox can't allow.
 * Throws if the directory can't be made: a full disk is something an engine
 * can cause, so it must not lead to a start without the sandbox.
 */
function createEngineSocket(name, baseDir = os.tmpdir()) {
  let dir;
  try {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(baseDir, `loqui-${name}-`)));
    fs.chmodSync(dir, 0o700);
  } catch (error) {
    removeEngineSocket(dir);
    throw new Error(`The engine's socket folder could not be made: ${error.message}`);
  }
  const socketPath = path.join(dir, `${name}.sock`);
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    removeEngineSocket(dir);
    return null;
  }
  return { dir, socketPath };
}

function removeEngineSocket(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort: an empty directory in the temp folder is harmless.
  }
}

/**
 * A fetch() that sends every request to the engine's Unix socket, whatever
 * host the URL names, so code written against a base URL (the AI SDK) can
 * reach a socket-only engine. The response body streams, and the request's
 * AbortSignal cancels it.
 */
function createSocketFetch(getSocketPath) {
  return (input, init = {}) =>
    new Promise((resolve, reject) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : String(input));
      const method = (init.method || request?.method || "GET").toUpperCase();
      const body = init.body ?? null;
      if (body !== null && typeof body !== "string" && !(body instanceof Uint8Array)) {
        reject(new TypeError("The engine socket accepts only string or byte request bodies."));
        return;
      }
      const socketPath = getSocketPath();
      if (!socketPath) {
        reject(new Error("The local model server is not running."));
        return;
      }
      const req = http.request(
        {
          socketPath,
          method,
          path: url.pathname + url.search,
          headers: Object.fromEntries(new Headers(init.headers || request?.headers)),
          signal: init.signal || request?.signal,
        },
        (res) => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            for (const item of [].concat(value ?? [])) headers.append(name, item);
          }
          const empty = method === "HEAD" || [204, 205, 304].includes(res.statusCode);
          if (empty) res.resume();
          resolve(
            new Response(empty ? null : Readable.toWeb(res), {
              status: res.statusCode,
              statusText: res.statusMessage,
              headers,
            })
          );
        }
      );
      req.on("error", reject);
      req.end(body ?? undefined);
    });
}

module.exports = {
  MAX_SOCKET_PATH_BYTES,
  createSocketFetch,
  engineSocketsSupported,
  createEngineSocket,
  removeEngineSocket,
};
