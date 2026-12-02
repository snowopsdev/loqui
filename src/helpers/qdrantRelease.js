const fs = require("fs");

// On macOS, scripts/build-qdrant.js builds Qdrant from the pinned source with
// resources/patches/qdrant-unix-socket.patch: setting service.unix_socket_path
// makes the REST API listen on that Unix socket instead of TCP, and Qdrant then
// logs this line. The upstream release build can only listen on TCP.
const QDRANT_UNIX_SOCKET_MARKER = "Qdrant HTTP listening on unix:";

function isUnixSocketQdrantBinary(binaryPath, readFile = fs.readFileSync) {
  try {
    return readFile(binaryPath).includes(QDRANT_UNIX_SOCKET_MARKER);
  } catch {
    return false;
  }
}

module.exports = { QDRANT_UNIX_SOCKET_MARKER, isUnixSocketQdrantBinary };
