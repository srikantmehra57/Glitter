import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromiumRevision, metadataPlugin, STANDALONE_BANNER } from "./playwright-metadata.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Split the heavy Playwright runtime into its own chunk loaded only when the
// browser tool or panel is actually used, keeping the bridge entrypoint small.
await build({
  entryPoints: [join(here, "..", "src", "browser.ts")],
  outfile: join(here, "..", "dist", "browser.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "bundle",
  plugins: [metadataPlugin],
  banner: { js: STANDALONE_BANNER },
  logLevel: "info",
});

await build({
  entryPoints: [join(here, "..", "src", "index.ts")],
  outfile: join(here, "..", "dist", "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "bundle",
  external: ["./browser.js"],
  banner: { js: `#!/usr/bin/env node\n${STANDALONE_BANNER}` },
  logLevel: "info",
});
writeFileSync(join(here, "..", "dist", "chromium-revision"), chromiumRevision);

// The `glitter` command: the same Harness engine, driven from a terminal.
const { version } = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
await build({
  entryPoints: [join(here, "..", "src", "cli-entry.ts")],
  outfile: join(here, "..", "dist", "cli.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "bundle",
  plugins: [metadataPlugin],
  define: { __GLITTER_VERSION__: JSON.stringify(version) },
  banner: { js: `#!/usr/bin/env node\n${STANDALONE_BANNER}` },
  logLevel: "info",
});
chmodSync(join(here, "..", "dist", "cli.js"), 0o755);
