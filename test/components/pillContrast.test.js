const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (file) => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
const tokens = (body) =>
  Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[\da-f]{6});/gi)].map((m) => [m[1], m[2]]));

test("pill labels and semantic edges retain contrast in light and Plum Night", async () => {
  const { contrastRatio } = await import("../../src/utils/contrast.ts");
  const css = read("src/index.css");
  const pill = read("src/styles/dictation-panel.css");
  const light = tokens(css.slice(css.indexOf("@theme {"), css.indexOf(":root {")));
  const dark = {
    ...light,
    ...tokens(css.slice(css.indexOf(".dark {"), css.indexOf("\n}", css.indexOf(".dark {")))),
  };
  for (const [theme, t] of [
    ["light", light],
    ["Plum Night", dark],
  ]) {
    for (const [role, surface] of [
      ["--color-foreground", "--color-surface-1"],
      ["--color-muted-foreground", "--color-surface-1"],
      ["--color-popover-foreground", "--color-popover"],
    ]) {
      assert.ok(contrastRatio(t[role], t[surface]) >= 4.5, `${theme} ${role} text`);
    }
    for (const role of [
      "--color-success",
      "--color-destructive",
      "--color-ring",
      "--color-locality-device",
      "--color-locality-network",
      "--color-locality-remote",
    ]) {
      assert.ok(
        contrastRatio(t[role], t["--color-surface-1"]) >= 3,
        `${theme} ${role} semantic mark`
      );
    }
    assert.ok(
      contrastRatio(t["--color-ring"], t["--color-popover"]) >= 3,
      `${theme} caption focus/scroll affordance`
    );
  }
  assert.match(pill, /\.pill-countdown\s*\{[^}]*background:\s*var\(--color-ring\)/);
});
