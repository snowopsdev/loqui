const fs = require("fs");

// scripts/build-sherpa-websocket.js builds the pinned sherpa-onnx WebSocket
// servers with resources/patches/sherpa-onnx-loopback.patch: they listen on
// 127.0.0.1 only and print this startup line. Upstream builds listen on every
// IPv4 interface and print "Listening on: <port>".
const LOOPBACK_LISTEN_MARKER = "Listening on: 127.0.0.1:";
// resources/patches/sherpa-onnx-unix-socket.patch adds --unix-socket=PATH, so a
// server can run where IP networking is denied; it then prints this line.
const UNIX_SOCKET_LISTEN_MARKER = "Listening on: unix:";

function binaryIncludes(binaryPath, marker, readFile) {
  try {
    return readFile(binaryPath).includes(marker);
  } catch {
    return false;
  }
}

function isLoopbackSherpaBinary(binaryPath, readFile = fs.readFileSync) {
  return binaryIncludes(binaryPath, LOOPBACK_LISTEN_MARKER, readFile);
}

function isUnixSocketSherpaBinary(binaryPath, readFile = fs.readFileSync) {
  return binaryIncludes(binaryPath, UNIX_SOCKET_LISTEN_MARKER, readFile);
}

module.exports = {
  LOOPBACK_LISTEN_MARKER,
  UNIX_SOCKET_LISTEN_MARKER,
  isLoopbackSherpaBinary,
  isUnixSocketSherpaBinary,
};
