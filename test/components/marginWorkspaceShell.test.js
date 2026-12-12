// Loqui Margin shell foundation: colour roles, the flat paper workspace, the
// dark rail, the hairline header and the compact-rail default.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const ROOT = path.join(__dirname, "../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// The first top-level block that opens with `selector {` and declares `marker`.
function block(css, selector, marker) {
  const opener = `\n${selector} {`;
  let from = 0;
  for (;;) {
    const start = css.indexOf(opener, from);
    if (start < 0) return "";
    const end = css.indexOf("\n}", start);
    const body = css.slice(start, end);
    if (body.includes(marker)) return body;
    from = end;
  }
}

const MARGIN_TOKENS = {
  light: {
    "--margin-paper": "#fff",
    "--margin-source": "#efedf5",
    "--margin-selected": "#f2ebfa",
    "--margin-accent": "#6b229e",
    "--margin-divider": "#dedbe3",
  },
  dark: {
    "--margin-paper": "#1b191e",
    "--margin-source": "#24212c",
    "--margin-selected": "#3b264b",
    "--margin-accent": "#d9a6ff",
    "--margin-divider": "#494351",
  },
};

test("Margin colour roles live on :root and .dark, so dialog portals read them", () => {
  const css = read("src/index.css");
  const scopes = {
    light: block(css, ":root", "--margin-paper"),
    dark: block(css, ".dark", "--margin-paper"),
  };
  for (const [theme, tokens] of Object.entries(MARGIN_TOKENS))
    for (const [name, value] of Object.entries(tokens)) {
      const declared = scopes[theme].match(new RegExp(`${name}:\\s*([^;]+);`))?.[1];
      assert.equal(declared?.trim().toLowerCase(), value, `${theme} ${name}`);
    }
  // Never scoped to the workspace root only: a portalled dialog sits outside it.
  const shell = read("src/styles/margin-workspace.css");
  assert.doesNotMatch(shell, /--margin-(?:paper|source|selected|accent|divider)\s*:/);
});

test("the shell stylesheet is imported, scoped, token-timed and honours reduced motion", () => {
  assert.match(read("src/index.css"), /@import "\.\/styles\/margin-workspace\.css";/);
  const shell = read("src/styles/margin-workspace.css");
  for (const selector of shell.match(/^[^\s@/}][^{]*\{/gm) ?? []) {
    if (/^(from|to)\b/.test(selector.trim())) continue;
    assert.match(selector, /\.margin-/, `unscoped rule: ${selector}`);
  }
  // Only the shared 90/150/240ms tokens; no literal durations.
  assert.doesNotMatch(shell, /\b\d+m?s\b/);
  assert.match(shell, /var\(--motion-instant\)/);
  assert.match(shell, /var\(--motion-fast\)/);
  assert.match(
    shell,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.margin-rail-item:active[\s\S]*transform: none/
  );
  assert.match(
    shell,
    /\.margin-rail-item\[aria-current="page"\] > svg \{\s*color: var\(--color-nav-marker\)/
  );
});

test("the workspace is flat paper, edge to edge; the rail width snaps without reflow", () => {
  const panel = read("src/components/ControlPanel.tsx");
  assert.match(panel, /className="margin-workspace h-screen flex flex-col"/);
  assert.doesNotMatch(panel, /rounded-\(--radius-shell\)/);
  assert.doesNotMatch(panel, /overflow-hidden p-2/);
  assert.doesNotMatch(panel, /transition-\[width\]/);
  assert.match(panel, /className="margin-paper flex min-h-0 flex-1 flex-col overflow-clip"/);
  // Search left the header for the rail; ⌘K still runs through the shared listener.
  assert.match(
    panel,
    /onOpenSearch=\{\(\) => \{\s*invalidateActivation\(\);\s*setShowSearch\(true\);/
  );
  assert.match(panel, /case "openSearch":\s*return setShowSearch\(true\);/);
  assert.doesNotMatch(
    read("src/components/ControlPanelTopBar.tsx"),
    /onOpenSearch|commandSearch\.placeholder/
  );
});

// ---------------------------------------------------------------------------
// Rendered components

const I18N = `const t = (key) => key; export const useTranslation = () => ({ t });`;

async function loadServer(t, mockModules) {
  installBrowserGlobals(t);
  return createRendererServer(t, {
    cachePrefix: "loqui-margin-shell-test-",
    noExternal: ["react-i18next"],
    mockModules: {
      "react-i18next": I18N,
      "/utils/platform": `export const getCachedPlatform = () => "linux";`,
      ...mockModules,
    },
  });
}

async function renderTopBar(t, props = {}) {
  const vite = await loadServer(t, {
    "/WindowControls": `export default function WindowControls() { return "window-controls"; }`,
  });
  const { default: TopBar } = await vite.ssrLoadModule("/components/ControlPanelTopBar.tsx");
  return renderToStaticMarkup(
    React.createElement(TopBar, {
      breadcrumb: ["Notes", "Research", "Design review"],
      sidebarMode: "rail",
      onToggleSidebar: () => {},
      isSidePanelLayout: false,
      onExitSidePanel: () => {},
      actions: React.createElement("span", { id: "capture" }, "capture"),
      status: React.createElement("span", { id: "pill" }, "pill"),
      ...props,
    })
  );
}

test("the header is a slim hairline bar with real breadcrumb controls", async (t) => {
  const html = await renderTopBar(t, {
    onSelectCrumb: () => {},
    canSelectCrumb: (index) => index === 0,
  });
  assert.match(html, /<header[^>]*class="margin-topbar grid h-12/);
  assert.match(html, /-webkit-app-region:drag/);
  // Ancestor 0 is a control, ancestor 1 opted out, the current page is a heading.
  assert.match(html, /<button[^>]*class="margin-crumb[^"]*"[^>]*>Notes<\/button>/);
  assert.match(html, /<span dir="auto"[^>]*>Research<\/span>/);
  assert.match(html, /<h1 dir="auto" aria-current="page"[^>]*>Design review<\/h1>/);
  assert.doesNotMatch(html, /commandSearch\.placeholder/, "search lives in the rail");
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /id="capture"/);
  assert.match(html, /id="pill"/);
  assert.match(html, /window-controls/);
  // Every control inside the drag region opts out of window dragging.
  for (const button of html.match(/<button\b[^>]*>/g)) {
    assert.match(button, /data-no-window-drag=""/);
    assert.match(button, /-webkit-app-region:no-drag/);
    assert.match(button, /focus-visible:ring-2/);
  }
});

test("without a crumb handler every ancestor stays text", async (t) => {
  const html = await renderTopBar(t);
  assert.doesNotMatch(html, /margin-crumb/);
  assert.match(html, /<span dir="auto"[^>]*>Notes<\/span>/);
});

test("the side-panel layout keeps Back and live status but hides the actions", async (t) => {
  const html = await renderTopBar(t, { isSidePanelLayout: true, sidebarMode: "hidden" });
  assert.match(html, /controlPanel\.backToNotes/);
  assert.doesNotMatch(html, /controlPanel\.breadcrumb/);
  assert.match(html, /id="pill"/);
  assert.doesNotMatch(html, /id="capture"/);
});

async function renderSidebar(t, props = {}) {
  const vite = await loadServer(t, {
    "/notes/SpacesTree": `export default function SpacesTree() { return "spaces-tree"; }`,
    "/MicStatusCard": `
      export const MicStatusCard = (props) => "mic-card:" + (props.compact ? "compact" : "full");
      export const CaptureRail = () => null;`,
    "/hooks/useHotkey": `export const useHotkey = () => ({ hotkey: "Fn" });`,
    "/hooks/useNoteTreeActions": `export const useNoteTreeActions = () => ({});`,
    "/hooks/useCreateNote": `export const useCreateNote = () => ({ createNoteIn: async () => {} });`,
    "/hooks/useRecentNotes": `export const useRecentNotes = () => [{ id: 7, title: "Plan" }];`,
    "/hooks/useCaptureStatus": `export const useLiveClock = () => 0;`,
    "/lib/routes": `
      export const ROUTE_IDS = ["dictationStt", "noteRecordingStt", "voiceAssistant", "translation"];
      export const useResolvedRoutes = () => ROUTE_IDS.map((id) => ({ id, settingsPath: id }));`,
  });
  const { default: Sidebar } = await vite.ssrLoadModule("/components/ControlPanelSidebar.tsx");
  return renderToStaticMarkup(
    React.createElement(Sidebar, {
      mode: "rail",
      capture: { kind: "ready", source: null, inputKind: null, readLevel: () => 0 },
      activeView: "home",
      onViewChange: () => {},
      onOpenSettings: () => {},
      onOpenSearch: () => {},
      ...props,
    })
  );
}

test("the compact rail: dark surface, mark, search first, magenta active marker, Settings last", async (t) => {
  const html = await renderSidebar(t);
  assert.match(html, /data-sidebar-mode="rail" class="margin-rail dark /);
  // The drag strip holds only the brand mark: no controls.
  const strip = html.match(/-webkit-app-region:drag[^>]*>([\s\S]*?)<\/div><nav/)?.[1] ?? "";
  assert.match(strip, /role="img" aria-label="Loqui"/);
  assert.doesNotMatch(strip, /<button/);
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  assert.match(buttons[0], /data-rail-action="search"/);
  assert.match(buttons[0], /aria-label="commandSearch\.title"/);
  assert.match(buttons[0], /aria-keyshortcuts="Control\+K"/);
  assert.match(buttons[0], /aria-haspopup="dialog"/);
  assert.match(buttons.at(-1), /data-rail-action="settings"/);
  assert.match(buttons.at(-1), /aria-label="sidebar\.settings"/);
  const active = buttons.filter((b) => /aria-current="page"/.test(b));
  assert.equal(active.length, 1);
  assert.match(active[0], /aria-label="sidebar\.home"/);
  assert.match(
    html,
    /aria-current="page"[^>]*><span aria-hidden="true" class="[^"]*bg-nav-marker[^"]*opacity-100/
  );
  // Rail mode keeps labels for assistive tech only and leaves the tree out.
  for (const b of buttons) assert.match(b, /aria-label=/);
  assert.doesNotMatch(html, /spaces-tree/);
  assert.match(html, /mic-card:compact/);
});

test("the expanded rail keeps tree, recent notes and labels on the same dark surface", async (t) => {
  const html = await renderSidebar(t, { mode: "expanded", activeView: "personal-notes" });
  assert.match(html, /data-sidebar-mode="expanded" class="margin-rail dark /);
  assert.match(html, /spaces-tree/);
  assert.match(html, />Plan</);
  assert.match(html, /<span class="margin-rail-label truncate">commandSearch\.title<\/span>/);
  assert.match(html, /mic-card:full/);
  assert.doesNotMatch(html, /data-rail-action="search"[^>]*aria-label=/);
});

// ---------------------------------------------------------------------------
// Compact rail by default

async function loadSidebarHook(t, { stored, width = 1280 } = {}) {
  installBrowserGlobals(t, {
    initialStorage: stored === undefined ? {} : { sidebarCollapsed: stored },
  });
  const vite = await createRendererServer(t, {
    cachePrefix: "loqui-margin-sidebar-hook-",
    mockModules: {
      "/stores/meetingRecordingStore": `export const useMeetingRecordingStore = (select) => select({ windowWidth: ${width} });`,
    },
  });
  return vite.ssrLoadModule("/hooks/useCollapsibleSidebar.ts");
}

function modeOf(hook) {
  let mode;
  renderToStaticMarkup(
    React.createElement(() => {
      mode = hook.useCollapsibleSidebar(false).mode;
      return null;
    })
  );
  return mode;
}

test("a fresh install opens on the compact rail in a wide window", async (t) => {
  const hook = await loadSidebarHook(t);
  assert.equal(modeOf(hook), "rail");
});

test("an explicit expanded preference is preserved", async (t) => {
  const hook = await loadSidebarHook(t, { stored: "false" });
  assert.equal(modeOf(hook), "expanded");
});

test("an explicit collapsed preference stays collapsed", async (t) => {
  const hook = await loadSidebarHook(t, { stored: "true" });
  assert.equal(modeOf(hook), "rail");
});

test("missing, unknown and throwing storage fall back to the rail", async (t) => {
  const { readSidebarCollapsed, SIDEBAR_COLLAPSED_KEY } = await loadSidebarHook(t);
  assert.equal(SIDEBAR_COLLAPSED_KEY, "sidebarCollapsed");
  assert.equal(readSidebarCollapsed(null), true);
  assert.equal(readSidebarCollapsed({ getItem: () => null }), true);
  assert.equal(readSidebarCollapsed({ getItem: () => "maybe" }), true);
  assert.equal(readSidebarCollapsed({ getItem: () => "false" }), false);
  assert.equal(
    readSidebarCollapsed({
      getItem() {
        throw new Error("denied");
      },
    }),
    true
  );
});

test("the side-panel layout still hides the rail entirely", async (t) => {
  const hook = await loadSidebarHook(t, { stored: "false" });
  let mode;
  renderToStaticMarkup(
    React.createElement(() => {
      mode = hook.useCollapsibleSidebar(true).mode;
      return null;
    })
  );
  assert.equal(mode, "hidden");
});
