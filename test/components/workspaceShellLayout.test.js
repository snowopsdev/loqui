const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "../..", p), "utf8");

test("Notes no longer adds a second navigation column", () => {
  const notes = read("src/components/notes/PersonalNotesView.tsx");
  assert.doesNotMatch(notes, /<SpacesTree/);
  assert.doesNotMatch(notes, /width: isSidePanelLayout \? 0 : "13rem"/);
  assert.match(read("src/components/ControlPanelSidebar.tsx"), /<SpacesTree/);
});

test("the title keeps 120px on desktop and gives way to Stop and window controls in narrow panes", () => {
  assert.match(
    read("src/components/ControlPanelTopBar.tsx"),
    /grid-cols-\[minmax\(120px,1fr\)_auto\]/
  );
  const css = read("src/styles/margin-workspace.css");
  assert.match(css, /\.margin-paper\s*\{[^}]*container: margin-page \/ inline-size/);
  assert.match(css, /@container margin-page \(width < 34rem\)[\s\S]*minmax\(2rem, 1fr\) auto/);
  assert.match(css, /content: attr\(data-elapsed\)/);
  assert.match(
    css,
    /@container margin-page \(width < 24rem\)[\s\S]*\.margin-topbar nav\s*\{\s*display: none/
  );
});

test("only an inline status gives way in the trailing column; actions and window controls never shrink", () => {
  const bar = read("src/components/ControlPanelTopBar.tsx");
  // The auto column's floor is the trailing group's min-content, so the group
  // itself must not opt out with min-w-0.
  assert.match(bar, /<div className="flex items-center justify-end gap-2">/);
  assert.match(bar, /className="flex min-w-0 items-center empty:hidden"/);
  assert.match(bar, /className="flex shrink-0 items-center">\s*\{actions\}/);
  assert.match(bar, /className="ms-auto shrink-0">\s*<WindowControls/);
});

test("the sidebar footer carries the mic card and the edge carries the capture rail", () => {
  const sidebar = read("src/components/ControlPanelSidebar.tsx");
  assert.match(sidebar, /<MicStatusCard/);
  assert.match(sidebar, /<CaptureRail/);
});

test("the new sidebar keeps Plan 02's full-opacity focus rings (I14)", () => {
  const sidebar = read("src/components/ControlPanelSidebar.tsx");
  // Rail items share one class; recent notes carry their own ring.
  const itemClass = sidebar.match(/const itemClass = cn\(([\s\S]*?)\);/)?.[1] ?? "";
  assert.match(itemClass, /focus-visible:ring-2 focus-visible:ring-ring"/);
  assert.ok((sidebar.match(/className=\{itemClass\}/g) ?? []).length >= 3);
  assert.ok((sidebar.match(/focus-visible:ring-2 focus-visible:ring-ring"/g) ?? []).length >= 2);
  for (const button of sidebar.split(/<button\b/).slice(1))
    assert.match(
      button.split("</button>")[0],
      /className=\{itemClass\}|focus-visible:ring-2 focus-visible:ring-ring/
    );
  assert.doesNotMatch(sidebar, /ring-(?:ring|primary)\/\d+/);
});

test("hover peek is gone; collapse is a rail", () => {
  const panel = read("src/components/ControlPanel.tsx");
  assert.doesNotMatch(panel, /sidebarPeek|showSidebarPeek|SIDEBAR_WIDTH_PX/);
  assert.match(panel, /sidebarWidth\(sidebarMode\)/);
});

test("one capture owner supplies both controls and hidden navigation is inert", () => {
  const panel = read("src/components/ControlPanel.tsx");
  const sidebar = read("src/components/ControlPanelSidebar.tsx");
  assert.equal((panel.match(/useCaptureStatus\(\)/g) ?? []).length, 1);
  assert.equal((panel.match(/<CaptureControl\b/g) ?? []).length, 1);
  assert.equal((panel.match(/capture=\{capture\}/g) ?? []).length, 3);
  assert.match(panel, /<HistoryView[\s\S]*?capture=\{capture\}/);
  assert.doesNotMatch(read("src/components/HistoryView.tsx"), /useCaptureStatus\(\)/);
  assert.match(panel, /inert=\{sidebarMode === "hidden"\}/);
  assert.doesNotMatch(sidebar, /useCaptureStatus\(\)/);
  assert.match(sidebar, /navigation.openNote\(note.id\)/);
  assert.match(sidebar, /onOpenSettings\(route.settingsPath\)/);
  assert.doesNotMatch(sidebar, /routes this capture really takes|actual recipient/);
});
