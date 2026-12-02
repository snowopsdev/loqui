#!/usr/bin/env node
// Builds the two helpers main uses to sandbox local engines on macOS:
// macos-engine-launcher (applies the profile, then execs the engine on main's
// go-ahead) and macos-sandbox-check (main's outside check of that sandbox).
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

if (process.platform !== "darwin") process.exit(0);

const projectRoot = path.resolve(__dirname, "..");
const outputDir = path.join(projectRoot, "resources", "bin");
fs.mkdirSync(outputDir, { recursive: true });

for (const name of ["macos-engine-launcher", "macos-sandbox-check"]) {
  const source = path.join(projectRoot, "resources", `${name}.c`);
  const output = path.join(outputDir, name);
  const result = spawnSync(
    "xcrun",
    ["clang", "-O2", "-Wall", "-Werror", "-arch", "arm64", "-mmacosx-version-min=14.2"].concat([
      "-o",
      output,
      source,
    ]),
    { stdio: "inherit" }
  );
  if (result.status !== 0) {
    console.error(`[engine-sandbox] failed to compile ${name}`);
    process.exit(1);
  }
  fs.chmodSync(output, 0o755);
  console.log(`[engine-sandbox] built ${name}`);
}
