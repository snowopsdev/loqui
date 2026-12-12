const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { renderStatic } = require("../helpers/harness/reactSsr");
const { I18N_KEYS_MOCK } = require("../helpers/harness/rendererMocks");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

// Margin's floating voice surfaces are dark ink in every app theme (VOICE_INK):
// `.dark` supplies Plum Night and the shared Margin dark roles, and
// `.voice-ink.dark` builds the surface from them.
const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
const css = read("src/index.css");
const pill = read("src/styles/dictation-panel.css");
const block = (source, opener) => {
  const start = source.indexOf(opener);
  assert.ok(start >= 0, `${opener} exists`);
  return source.slice(start + opener.length, source.indexOf("\n}", start));
};
const declarations = (body) =>
  body
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]);

// Ink tokens = light theme < Plum Night (.dark) < .voice-ink.dark, with var()
// references resolved the way they cascade on the ink element itself.
function inkTokens() {
  const raw = {
    ...Object.fromEntries(declarations(block(css, "@theme {"))),
    ...Object.fromEntries(declarations(block(css, "\n.dark {"))),
    ...Object.fromEntries(declarations(block(pill, ".voice-ink.dark {"))),
  };
  const resolve = (value, seen = new Set()) => {
    const ref = value?.match(/^var\((--[\w-]+)\)$/)?.[1];
    if (!ref) return value;
    assert.ok(!seen.has(ref), `cyclic ${ref}`);
    return resolve(raw[ref], new Set([...seen, ref]));
  };
  return Object.fromEntries(Object.keys(raw).map((k) => [k, resolve(raw[k])]));
}

const composite = (fg, bg, opacity) =>
  "#" +
  [1, 3, 5]
    .map((i) =>
      Math.round(
        parseInt(fg.slice(i, i + 2), 16) * opacity +
          parseInt(bg.slice(i, i + 2), 16) * (1 - opacity)
      )
        .toString(16)
        .padStart(2, "0")
    )
    .join("");

test("ink keeps text, semantic marks and violet source details legible", async () => {
  const { contrastRatio } = await import("../../src/utils/contrast.ts");
  const t = inkTokens();
  const hex = (role) => {
    assert.match(t[role] ?? "", /^#[\da-f]{6}$/i, `${role} resolves to a hex value`);
    return t[role];
  };
  const surfaces = [
    "--color-surface-0",
    "--color-surface-1",
    "--color-surface-2",
    "--color-surface-3",
  ];
  for (const surface of [...surfaces, "--color-popover", "--color-card"]) {
    for (const text of ["--color-foreground", "--color-muted-foreground"]) {
      assert.ok(contrastRatio(hex(text), hex(surface)) >= 4.5, `${text} on ${surface}`);
    }
  }
  assert.ok(contrastRatio(hex("--color-popover-foreground"), hex("--color-popover")) >= 4.5);
  for (const mark of [
    "--color-ring",
    "--color-live",
    "--color-success",
    "--color-destructive",
    "--color-warning",
    "--color-locality-device",
    "--color-locality-network",
    "--color-locality-remote",
  ]) {
    for (const surface of ["--color-surface-1", "--color-popover"]) {
      assert.ok(contrastRatio(hex(mark), hex(surface)) >= 3, `${mark} on ink ${surface}`);
    }
  }
  const rest = composite(hex("--color-foreground"), hex("--color-surface-1"), 0.6);
  assert.ok(contrastRatio(rest, hex("--color-surface-1")) >= 3, "resting bars on ink");
  // The selected-context chip: violet text on the selected fill, on ink paper.
  assert.ok(contrastRatio(hex("--margin-accent"), hex("--margin-selected")) >= 4.5, "source chip");
  assert.ok(contrastRatio(hex("--margin-accent"), hex("--color-surface-0")) >= 4.5);
  // Live Transcript selection keeps its words readable.
  assert.ok(contrastRatio(hex("--color-foreground"), hex("--margin-selected")) >= 4.5);
  // The ink panel reads as ink: dark in both themes, below the light paper.
  assert.ok(contrastRatio(hex("--color-surface-0"), "#ffffff") >= 12, "ink, not paper");
});

test("the ink rule only retunes tokens and outranks Plum Night", () => {
  const body = block(pill, ".voice-ink.dark {");
  for (const [property] of declarations(body)) {
    assert.ok(
      property.startsWith("--") || property === "color-scheme",
      `${property} would change more than colour`
    );
  }
  // index.css declares .dark after importing this file; a lone .voice-ink
  // selector would lose to it.
  assert.doesNotMatch(pill, /(^|\n)\.voice-ink\s*\{/);
  assert.ok(css.indexOf('@import "./styles/dictation-panel.css"') < css.indexOf("\n.dark {"));
  // Shared Margin roles are consumed, never restated with other meanings.
  assert.doesNotMatch(body, /--margin-[\w-]+\s*:/);
  assert.match(body, /--color-surface-0:\s*var\(--margin-paper\)/);
  assert.match(body, /--color-border:\s*var\(--margin-divider\)/);
  assert.match(pill, /\.voice-source-chip\s*\{[^}]*color:\s*var\(--margin-accent\)/);
  assert.match(pill, /\.live-transcript-panel ::selection\s*\{[^}]*var\(--margin-selected\)/);
});

test("every floating voice surface carries the ink scope", async () => {
  const { VOICE_INK } = await import("../../src/components/dictation/voiceInk.ts");
  assert.equal(VOICE_INK, "voice-ink dark");
  const scoped = (markup, element, marker) => {
    const tag = markup.match(new RegExp(`<${element}[^>]*${marker}[^>]*>`))?.[0];
    assert.ok(tag, `${marker} rendered`);
    assert.match(tag, /class="[^"]*\bvoice-ink dark\b/, `${marker} is ink`);
  };
  const { VoicePill } = await import("../../src/components/dictation/VoicePill.tsx");
  for (const state of ["idle", "recording", "failed", "pasted"]) {
    const markup = renderStatic(VoicePill, {
      variant: "floating",
      state,
      getAudioLevel: () => 0,
      expanded: state === "recording",
    });
    scoped(markup, "div", "voice-pill-control");
    // The glow and Agent orbit stay outside the scope: they draw on the desktop.
    assert.match(markup, /<span class="voice-pill-glow-anchor">/);
  }
  const { PillCaption } = await import("../../src/components/dictation/PillCaption.tsx");
  scoped(
    renderStatic(PillCaption, { horizontalDirection: "right", children: "words" }),
    "div",
    "pill-caption"
  );
  const { LiquidCancelButton } =
    await import("../../src/components/dictation/LiquidCancelButton.tsx");
  const cancel = renderStatic(LiquidCancelButton, {
    visible: true,
    fused: false,
    pillWidth: 98,
    pillHeight: 36,
    pillState: "recording",
    ariaLabel: "Cancel",
    onCancel: () => {},
  });
  assert.match(cancel, /^<div class="relative shrink-0 voice-ink dark"/);
  const { VoiceModePanelCore } =
    await import("../../src/components/dictation/VoiceModePanelCore.tsx");
  for (const mode of ["assistant", "live-transcript"]) {
    const panel = renderStatic(VoiceModePanelCore, {
      mode,
      open: true,
      onPreferredHeightChange: () => {},
    });
    assert.match(panel, /^<section class="expanding-panel-surface[^"]*\btext-foreground\b/);
    scoped(panel, "section", "expanding-panel-surface");
  }
  for (const file of ["PillTooltip.tsx", "PillCommandMenu.tsx"]) {
    assert.match(read(`src/components/dictation/${file}`), /\$\{VOICE_INK\} absolute bottom-full/);
  }
});

async function loadPanel(t) {
  installBrowserGlobals(t);
  const vite = await createRendererServer(t, {
    mockModules: { "react-i18next": I18N_KEYS_MOCK },
    noExternal: ["react-i18next"],
    cachePrefix: "loqui-voice-ink-transcript-",
  });
  return vite.ssrLoadModule("/components/dictation/LiveTranscriptPanel.tsx");
}

test("Live Transcript names the real capture stage without moving its measured text", async (t) => {
  const { LiveTranscriptPanel } = await loadPanel(t);
  const { liveTranscriptStage } =
    await import("../../src/components/dictation/liveTranscriptStage.ts");
  assert.equal(liveTranscriptStage("listening", false), "listening");
  assert.equal(liveTranscriptStage("live", false), "listening");
  assert.equal(liveTranscriptStage("live", true), "cleanup", "stopped and still transcribing");
  assert.equal(liveTranscriptStage("cleanup", false), "cleanup");
  assert.equal(liveTranscriptStage("final", true), "final");

  const render = (props) =>
    renderToStaticMarkup(
      createElement(LiveTranscriptPanel, {
        text: "",
        measurementText: "",
        phase: "listening",
        processing: false,
        controlsVisible: true,
        contentVisible: true,
        onCollapse: () => {},
        ...props,
      })
    );
  const listening = render({});
  assert.match(
    listening,
    /<p class="live-transcript-phase" data-phase="listening" aria-hidden="true"><span class="live-transcript-phase__dot"><\/span><span class="truncate">transcriptionPreview\.listening<\/span>/
  );
  assert.match(render({ text: "Hi", phase: "cleanup" }), /transcriptionPreview\.polishing/);
  assert.match(
    render({ text: "Hi", phase: "final" }),
    /data-phase="final"[\s\S]*transcriptionPreview\.ready/
  );
  // The waiting copy reads at full muted strength on ink.
  assert.match(listening, /class="text-base leading-relaxed text-muted-foreground"/);
  // Both footer controls show a keyboard focus ring.
  assert.equal((listening.match(/focus-visible:ring-ring\b/g) || []).length, 2);
  // The size mirror is untouched: it never carries the stage line.
  const mirror = listening.slice(listening.indexOf("data-panel-size-source"));
  assert.doesNotMatch(mirror, /live-transcript-phase/);
  assert.match(listening, /data-panel-scroll-region[^>]*pt-8/);
  assert.match(mirror, /pb-3 pt-8/);

  // The stage line nets zero flow height inside the scroll region's 2rem top
  // padding, so ExpandingPanelShell measures exactly what it did before.
  const rule = Object.fromEntries(declarations(block(pill, ".live-transcript-phase {")));
  const rem = (v) => Number(v.replace("rem", ""));
  assert.equal(rem(rule["margin-top"]) + rem(rule.height) + rem(rule["margin-bottom"]), 0);
  assert.ok(-rem(rule["margin-top"]) <= 2, "stays inside pt-8");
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
