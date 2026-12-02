const http = require("http");

// Matches @qdrant/js-client-rest's default request timeout.
const REQUEST_TIMEOUT_MS = 300000;

/**
 * The few Qdrant REST calls vectorIndex makes, over Qdrant's Unix socket or a
 * loopback port. `endpoint` is { socketPath } or { port }. It replaces
 * @qdrant/js-client-rest, which builds its own HTTP agent and so can only
 * reach Qdrant over TCP.
 *
 * Writes wait for Qdrant to apply them, as that client's do. A call rejects
 * when Qdrant answers anything but 200, with Qdrant's error message.
 */
class QdrantRestClient {
  constructor(endpoint, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    this.target = endpoint.socketPath
      ? { socketPath: endpoint.socketPath }
      : { hostname: "127.0.0.1", port: endpoint.port };
    this.timeoutMs = timeoutMs;
  }

  getCollection(name) {
    return this._request("GET", `/collections/${encodeURIComponent(name)}`);
  }

  createCollection(name, config) {
    return this._request("PUT", `/collections/${encodeURIComponent(name)}`, config);
  }

  upsert(name, { points }) {
    return this._request("PUT", `/collections/${encodeURIComponent(name)}/points?wait=true`, {
      points,
    });
  }

  // `selector` is { points: [ids] } or { filter }.
  delete(name, selector) {
    return this._request(
      "POST",
      `/collections/${encodeURIComponent(name)}/points/delete?wait=true`,
      selector
    );
  }

  query(name, request) {
    return this._request("POST", `/collections/${encodeURIComponent(name)}/points/query`, request);
  }

  _request(method, path, body) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          ...this.target,
          method,
          path,
          headers: payload
            ? { "Content-Type": "application/json", "Content-Length": payload.length }
            : {},
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed = null;
            try {
              parsed = JSON.parse(text);
            } catch {
              // Reported below with the status.
            }
            if (res.statusCode !== 200 || !parsed) {
              const detail = parsed?.status?.error || text.slice(0, 200);
              reject(
                Object.assign(new Error(`Qdrant ${method} ${path}: ${res.statusCode} ${detail}`), {
                  status: res.statusCode,
                })
              );
              return;
            }
            resolve(parsed.result);
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error(`Qdrant ${method} ${path} timed out`)));
      req.on("error", reject);
      req.end(payload ?? undefined);
    });
  }
}

module.exports = { QdrantRestClient };
