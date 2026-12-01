// D16 spike: can @qdrant/js-client-rest (what Loqui's vectorIndex uses) talk to
// Qdrant over a Unix socket? The client builds its own undici Agent in
// dist/cjs/dispatcher.js and exposes no option for it, so this replaces that
// factory with an Agent whose connector dials the socket. Not production code.
//
//   node client-uds.js SOCK QUERY_JSON     (run where @qdrant/js-client-rest is installed)
const fs = require("fs");
const path = require("path");

const [sock, queryFile] = process.argv.slice(2);
const clientDir = path.dirname(require.resolve("@qdrant/js-client-rest"));
const { Agent } = require(require.resolve("undici", { paths: [clientDir] }));
const dispatcherModule = require(path.join(clientDir, "dispatcher.js"));
dispatcherModule.createDispatcher = (connections = 25) =>
  new Agent({ connect: { socketPath: sock }, connections, bodyTimeout: 0, headersTimeout: 0 });

const { QdrantClient } = require("@qdrant/js-client-rest");

(async () => {
  // The host is only the HTTP Host header now; the dispatcher ignores it for dialing.
  const client = new QdrantClient({ url: "http://localhost:6333", checkCompatibility: false });
  const info = await client.getCollection("notes");
  console.log(`getCollection: status=${info.status} points=${info.points_count}`);
  const { query } = JSON.parse(fs.readFileSync(queryFile, "utf8"));
  const res = await client.query("notes", { query, limit: 3, with_payload: true });
  console.log(
    `query: ${JSON.stringify(res.points.map((p) => [p.id, Number(p.score.toFixed(4))]))}`
  );
  await client.upsert("notes", {
    wait: true,
    points: [{ id: 999, vector: query, payload: { title: "via client" } }],
  });
  const again = await client.query("notes", { query, limit: 1, with_payload: true });
  console.log(`upsert+query: top=${again.points[0].id} title=${again.points[0].payload.title}`);
  await client.delete("notes", { wait: true, points: [999] });
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t = process.hrtime.bigint();
    await client.query("notes", { query, limit: 3 });
    times.push(Number(process.hrtime.bigint() - t) / 1e9);
  }
  times.sort((a, b) => a - b);
  console.log(`query latency median s: ${times[2].toFixed(6)} (5 runs)`);
  console.log(`node ${process.version}`);
})().catch((err) => {
  console.log(`FAILED: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
