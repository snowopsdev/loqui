// Loqui Margin on Settings and the workspace utility views (Dictionary,
// Snippets, Insights, Integrations, Upload). The stylesheets restyle real
// production components and shared primitives from outside, so these guards
// keep that styling scoped, token-driven, motion-safe and direction-neutral.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer } = require("../lib/rendererTestHarness");
const { withI18nMock } = require("../lib/i18nTestMock");

const root = path.join(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const SETTINGS_CSS = "src/components/settings/margin-settings.css";
const TOOLS_CSS = "src/components/margin-tools.css";

// Top-level rule selectors, outside @keyframes bodies and with comments removed.
function selectors(css) {
  const out = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let buffer = "";
  let inKeyframes = false;
  for (const ch of source) {
    if (ch === "{") {
      const head = buffer.trim();
      if (head.startsWith("@")) {
        if (head.startsWith("@keyframes")) inKeyframes = true;
      } else if (!inKeyframes) out.push(head);
      depth++;
      buffer = "";
    } else if (ch === "}") {
      depth--;
      if (depth === 0) inKeyframes = false;
      buffer = "";
    } else if (ch === ";") buffer = "";
    else buffer += ch;
  }
  return out.flatMap((group) => group.split(",").map((s) => s.replace(/\s+/g, " ").trim()));
}

test("Settings Margin styles apply only inside the Settings dialog that opts in", () => {
  const modal = read("src/components/SettingsModal.tsx");
  assert.match(modal, /import "\.\/settings\/margin-settings\.css";/);
  assert.match(modal, /<div className="margin-settings-detail">/);
  assert.match(modal, /sidebarWidth="w-60"/);
  const rules = selectors(read(SETTINGS_CSS));
  assert.ok(rules.length > 20, "the parser sees the sheet's rules");
  for (const selector of rules) {
    if (/^(from|to|\d+%)$/.test(selector)) continue;
    assert.match(
      selector,
      /^(?:\.dark )?\[data-settings-dialog\]:has\(\.margin-settings-detail\)|^\.margin-settings-detail\b/,
      selector
    );
  }
});

test("utility view styles stay under their own margin-tool classes", () => {
  const rules = selectors(read(TOOLS_CSS));
  assert.ok(rules.length > 40, "the parser sees the sheet's rules");
  for (const selector of rules) {
    if (/^(from|to|\d+%)$/.test(selector)) continue;
    assert.match(selector, /^(?:\.dark |\* \+ |button)?\.margin-tool/, selector);
  }
});

test("colours come from the Margin roles; raw values are only fallbacks", () => {
  for (const file of [SETTINGS_CSS, TOOLS_CSS]) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/#[0-9a-f]{3,8}\b/gi)) {
      const before = css.slice(Math.max(0, match.index - 40), match.index);
      assert.match(before, /var\(--margin-[a-z]+, $/, `${file}: ${match[0]} must be a fallback`);
    }
    for (const role of ["paper", "source", "selected", "accent", "divider"])
      assert.match(css, new RegExp(`var\\(--margin-${role},`), `${file} reads --margin-${role}`);
    // Orange is live voice only (D1).
    assert.doesNotMatch(css, /--color-(?:primary|live)\b/, file);
  }
});

test("motion uses the shared durations and stops under reduced motion", () => {
  for (const file of [SETTINGS_CSS, TOOLS_CSS, "src/components/notes/UploadDropZone.css"]) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /\b\d+(?:\.\d+)?m?s\b/, `${file}: durations come from --motion-*`);
    for (const [, value] of css.matchAll(/(?:transition|animation):([^;]+);/g)) {
      if (/^\s*none\b/.test(value)) continue;
      assert.match(value, /var\(--motion-(?:instant|fast|base|loop-pulse)\)/, value.trim());
    }
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, file);
  }
});

test("edges are logical, so RTL mirrors the marker and the pane divider", () => {
  for (const file of [SETTINGS_CSS, TOOLS_CSS]) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(
      css,
      /(?:^|[\s;{])(?:left|right|margin-left|margin-right|padding-left|padding-right|border-left|border-right)\s*:/m,
      file
    );
    assert.match(css, /inset-inline-start:/, file);
  }
  assert.match(read(TOOLS_CSS), /border-inline-start: 1px solid var\(--mt-divider\)/);
});

test("Dictionary keeps its list beside a lavender detail that follows the tab", () => {
  const view = read("src/components/DictionaryView.tsx");
  assert.match(view, /<Tabs\s+value=\{tab\}/);
  assert.match(view, /<section className="margin-tool-index"/);
  assert.match(view, /<aside\s+className="margin-tool-detail"/);
  assert.match(
    view,
    /\{tab === "dictionary" \? dictionaryDetail : <SnippetsGuide key="snippets" \/>\}/
  );
  // The row being edited is the selected row.
  assert.match(view, /data-selected=\{isEditing \? "true" : undefined\}/);
  const snippets = read("src/components/SnippetsView.tsx");
  assert.match(snippets, /data-selected=\{editing\?\.trigger === snippet\.trigger/);
});

test("the snippets guide renders every worked example (SSR)", async (t) => {
  const vite = await createRendererServer(
    t,
    withI18nMock({ cachePrefix: "loqui-margin-tools-test-" })
  );
  const { SnippetsGuide } = await vite.ssrLoadModule("/components/SnippetsView.tsx");
  const html = renderToStaticMarkup(React.createElement(SnippetsGuide));
  assert.match(html, /settingsPage\.dictionary\.howItWorksTitle/);
  assert.match(html, /dictionary\.snippets\.dialogDescription/);
  for (const key of ["linkedin", "rewrite", "intro", "signoff"]) {
    assert.match(html, new RegExp(`dictionary\\.snippets\\.examples\\.${key}Trigger`));
    assert.match(html, new RegExp(`dictionary\\.snippets\\.examples\\.${key}Text`));
  }
  assert.equal((html.match(/dir="auto"/g) ?? []).length, 8, "user-language text sets dir=auto");
});

test("upload queue progress is violet and announced, not orange", () => {
  const queue = read("src/components/notes/BatchQueueView.tsx");
  assert.doesNotMatch(queue, /\b(?:bg|text)-primary\b/);
  assert.match(queue, /role="progressbar"/);
  assert.match(queue, /aria-valuenow=\{overallProgress\}/);
  assert.match(
    queue,
    /<span dir="auto" className="margin-tool-row-title flex-1">\s*\{item\.name\}/
  );
});
