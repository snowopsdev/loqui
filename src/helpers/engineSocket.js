const fs = require("fs");
const os = require("os");
const path = require("path");

// macOS limits a Unix socket path (sockaddr_un.sun_path) to 104 bytes, NUL included.
const MAX_SOCKET_PATH_BYTES = 103;

/**
 * Local engines listen on a Unix socket instead of a 127.0.0.1 port where the
 * engine binary supports it. A socket in a private directory can't be reached
 * by other users, by a browser page, or by anything that can only speak TCP,
 * and it is what the D16 sandbox lets an engine listen on.
 *
 * Only macOS for now: the bundled Metal llama-server is the pinned build, which
 * listens on a socket when --host ends in ".sock". Linux can load an older
 * Vulkan pack, and the other engines need patched builds that don't ship yet.
 */
function engineSocketsSupported(platform = process.platform) {
  return platform === "darwin";
}

/**
 * A fresh 0700 directory per launch, holding the socket path. The path is the
 * resolved one (macOS temp lives under /private), since that is what a
 * sandbox profile has to name. Returns null if the directory can't be made or
 * the path would be too long; the caller then falls back to a loopback port.
 */
function createEngineSocket(name, baseDir = os.tmpdir()) {
  let dir;
  try {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(baseDir, `loqui-${name}-`)));
    fs.chmodSync(dir, 0o700);
  } catch {
    removeEngineSocket(dir);
    return null;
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

module.exports = {
  MAX_SOCKET_PATH_BYTES,
  engineSocketsSupported,
  createEngineSocket,
  removeEngineSocket,
};
