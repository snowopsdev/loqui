const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { I18N_KEYS_MOCK } = require("../helpers/harness/rendererMocks");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
const pill = read("src/styles/dictation-panel.css");
const block = (source, opener) => {
  const start = source.indexOf(opener);
  assert.ok(start >= 0, `${opener} exists`);
  return source.slice(start + opener.length, source.indexOf("\n}", start));
};
async function loadPanel(t) {
  installBrowserGlobals(t);
  const vite = await createRendererServer(t, {
    mockModules: { "react-i18next": I18N_KEYS_MOCK },
    noExternal: ["react-i18next"],
    cachePrefix: "loqui-voice-surfaces-",
  });
  return vite.ssrLoadModule("/components/dictation/LiveTranscriptPanel.tsx");
}

test("Live Transcript names one real stage and keeps its size mirror in step", async (t) => {
  const { LiveTranscriptPanel } = await loadPanel(t);
  const { liveTranscriptStage: stage } =
    await import("../../src/components/dictation/liveTranscriptStage.ts");
  assert.equal(stage({ phase: "listening", recording: true }), "listening");
  assert.equal(stage({ phase: "live", recording: true }), "listening");
  // A preview hold that only expects cleanup is still transcribing.
  assert.equal(stage({ phase: "hold", recording: false }), "transcribing");
  assert.equal(
    stage({ phase: "live", recording: false, processingStage: "transcribing" }),
    "transcribing"
  );
  assert.equal(stage({ phase: "hold", recording: false, processingStage: "cleaning" }), "cleaning");
  assert.equal(stage({ phase: "final", recording: false, processingStage: "cleaning" }), "final");

  const markup = renderToStaticMarkup(
    createElement(LiveTranscriptPanel, {
      text: "",
      measurementText: "",
      phase: "listening",
      recording: true,
      controlsVisible: true,
      contentVisible: true,
      onCollapse: () => {},
    })
  );
  // The detached size mirror repeats the scroll region's block padding.
  const padding = markup.match(/data-panel-scroll-region[^>]*\b(pb-\S+ pt-\S+)/)?.[1];
  assert.ok(padding);
  assert.match(markup.slice(markup.indexOf("data-panel-size-source")), new RegExp(padding));
});

test("the stage dot marks capture with opacity only and no loop", () => {
  const dot = block(pill, ".live-transcript-phase__dot {");
  assert.match(dot, /transition:\s*opacity var\(--motion-fast\) var\(--motion-ease-std\)/);
  assert.doesNotMatch(dot, /animation/);
  assert.match(
    pill,
    /\.live-transcript-phase\[data-phase="listening"\] \.live-transcript-phase__dot\s*\{\s*opacity:\s*1;/
  );
});

test("panel and travel motion reads the house easing tokens", () => {
  const plain = pill.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(plain, /cubic-bezier\(0\.2, 0, 0, 1\)/);
  assert.doesNotMatch(plain, /cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
  assert.match(plain, /clip-path 280ms var\(--motion-ease-std\)/);
  assert.match(plain, /left var\(--voice-pill-travel-duration, 320ms\) var\(--motion-ease-std\)/);
});
