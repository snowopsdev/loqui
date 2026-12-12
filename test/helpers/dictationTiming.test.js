const test = require("node:test");
const assert = require("node:assert/strict");

test("timing observes just the next armed dictation and stops sampling on cancel or Stop", async (t) => {
  const { frameStats, listenForTimingTest, markDictation, TEST_TIMEOUT_MS } =
    await import("../../src/lib/dictationTiming.ts");
  const replies = [];
  let channel,
    timeout,
    now = 0,
    callback;
  t.mock.method(performance, "now", () => now);
  globalThis.window = {
    BroadcastChannel: class {
      constructor() {
        channel = this;
      }
      postMessage(message) {
        replies.push(message);
      }
      close() {}
    },
    setTimeout(fn, ms) {
      assert.equal(ms, TEST_TIMEOUT_MS);
      timeout = fn;
      return 1;
    },
    clearTimeout() {
      timeout = null;
    },
  };
  globalThis.requestAnimationFrame = (fn) => {
    callback = fn;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    callback = null;
  };
  const dispose = listenForTimingTest();
  t.after(() => {
    dispose();
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const mark = (stage, ms) => {
    now = ms;
    markDictation(stage);
  };
  const send = (data) => channel.onmessage({ data });
  mark("start", 0);
  mark("recording", 50);
  assert.ok(!callback);
  send({ measure: "a" });
  mark("stop", 100);
  mark("done", 250);
  assert.deepEqual(replies, []);
  mark("start", 500);
  mark("recording", 580);
  for (const ms of [600, 616, 632, 656, 676]) {
    now = ms;
    callback();
  }
  mark("words", 700);
  mark("words", 740);
  mark("stop", 850);
  assert.ok(!callback);
  mark("stop", 900);
  mark("cleaning", 910);
  mark("fallback", 1150);
  assert.deepEqual(replies, [
    {
      request: "a",
      sample: {
        micMs: 80,
        previewMs: 200,
        finalMs: 300,
        cleanup: "failed",
        frames: [16, 16, 24, 20],
      },
    },
  ]);
  assert.deepEqual(frameStats(replies[0].sample.frames), { median: 18, p95: 24, max: 24 });
  assert.ok(!timeout);
  for (const end of [() => send({ cancel: "b" }), () => timeout(), dispose]) {
    send({ measure: "b" });
    mark("start", 1300);
    mark("recording", 1400);
    send({ cancel: "a" });
    assert.ok(callback);
    end();
    assert.ok(!callback);
    mark("done", 1450);
    assert.equal(replies.length, 1);
  }
});
