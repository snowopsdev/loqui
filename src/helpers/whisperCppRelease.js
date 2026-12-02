const fs = require("fs");

const WHISPER_CPP_TAG = process.env.WHISPER_CPP_VERSION || "0.0.10";

// On macOS, scripts/build-whisper-server.js builds whisper-server from the
// pinned OpenWhispr source with resources/patches/whisper-server-unix-socket.patch:
// a --host ending in ".sock" is a Unix socket path, and the server then prints
// this line. The OpenWhispr release build can only listen on TCP.
const WHISPER_UNIX_SOCKET_MARKER = "whisper server listening at unix:";

function isUnixSocketWhisperBinary(binaryPath, readFile = fs.readFileSync) {
  try {
    return readFile(binaryPath).includes(WHISPER_UNIX_SOCKET_MARKER);
  } catch {
    return false;
  }
}

module.exports = { WHISPER_CPP_TAG, WHISPER_UNIX_SOCKET_MARKER, isUnixSocketWhisperBinary };
