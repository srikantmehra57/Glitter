import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

import squircle, {
  CIRCLE_FACTOR,
  HANDLE,
  CLIP_GATE_OPEN,
  CLIP_GATE_VAR,
  POLYFILL_SUPPORTS,
  classify,
  clipShape,
  expandCorners,
  splitValue,
} from "../apps/desktop/squircle.mjs";

const require = createRequire(import.meta.url);
const postcss = require("postcss");

const run = (css) => postcss([squircle()]).process(css, { from: undefined }).css;
const twinOf = (out, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = out.match(new RegExp(`@supports [^{]*\\{\\s*${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Missing squircle twin for ${selector}`);
  return match[1].replace(/\s+/g, " ").trim();
};

describe("Squircle corners for WebKit", () => {
  it("only curves real corners: tokens, calc and small lengths, never circles, pills or micro marks", () => {
    for (const value of ["var(--r-lg)", "calc(var(--r-sm) - 1px)", "6px", "30%"]) assert.equal(classify(value), "squircle", value);
    for (const value of ["0", "50%", "999px", "4px", "1px", "inherit"]) assert.equal(classify(value), "keep", value);
    assert.deepEqual(splitValue("calc(var(--r-sm) - 1px) 0 0 var(--r-lg)"), ["calc(var(--r-sm) - 1px)", "0", "0", "var(--r-lg)"]);
    assert.deepEqual(expandCorners(["a", "b"]), ["a", "b", "a", "b"]);
  });

  it("twins each rounded rule behind the polyfill query, narrowing the circle and recording the corners", () => {
    const out = run(".card { border-radius: var(--r-lg); box-shadow: 0 1px 2px #000; }");
    assert.ok(out.includes(".card { border-radius: var(--r-lg); box-shadow: 0 1px 2px #000; }"), "the original rule is untouched");
    const twin = twinOf(out, ".card");
    assert.ok(twin.includes(`border-radius: calc(var(--sq-k) * min(var(--r-lg), 50%))`));
    for (const corner of ["tl", "tr", "br", "bl"]) assert.ok(twin.includes(`--sq-${corner}: var(--r-lg)`));
    assert.ok(!twin.includes("box-shadow"), "the twin carries corners only");
    assert.ok(out.includes(`@supports ${POLYFILL_SUPPORTS}`));
    assert.ok(out.includes(`:where(.card) {`) || out.includes(`:where(.card){`), "the clip rule has zero specificity");
    assert.ok(out.includes(`initial-value: ${CIRCLE_FACTOR}`) || out.includes(`initial-value:${CIRCLE_FACTOR}`));
  });

  it("keeps square corners square and mirrors circles with the lenses off", () => {
    const out = run(".tab { border-radius: var(--r-lg) var(--r-lg) 0 0; } .dot { border-radius: 50%; }");
    const tab = twinOf(out, ".tab");
    assert.ok(tab.includes("--sq-br: 0px") && tab.includes("--sq-bl: 0px") && tab.includes("--sq-tl: var(--r-lg)"));
    const dot = twinOf(out, ".dot");
    assert.ok(dot.includes("border-radius: 50%") && dot.includes("--sq-tl: 0px"));
    assert.ok(!/:where\([^)]*\.dot/.test(out), "a circle is never clipped");
  });

  it("leaves keyframes, scrollbar pseudo-elements and rules with their own clip alone", () => {
    const out = run(
      "@keyframes k { to { border-radius: 8px; } } ::-webkit-scrollbar-thumb { border-radius: 8px; } .dock { border-radius: 8px; clip-path: inset(-40px); }",
    );
    assert.ok(!/@keyframes k \{\s*to \{ border-radius: 8px; \}\s*@supports/.test(out));
    assert.ok(!/:where\([^)]*(dock|scrollbar)/.test(out));
  });

  it("cuts only four corner lenses out of a clip that reaches far past the box", () => {
    const shape = clipShape();
    assert.ok(shape.startsWith("shape(evenodd from -9999px -9999px"));
    assert.equal(shape.match(/move to/g).length, 4);
    assert.ok(shape.includes((1 - HANDLE).toFixed(4)));
  });

  it("writes the clip shape once and lets each curved twin only open its gate", () => {
    const out = run(".card { border-radius: var(--r-lg); } .chip { border-radius: 8px; } .dot { border-radius: 50%; } .tip::before { border-radius: 6px; }");
    const shape = clipShape();
    // One copy per clip rule (plain elements, ::before), never one per twin:
    // repeated in every twin it was about 1MB of the startup stylesheet.
    assert.equal(out.split(shape).length - 1, 2);
    assert.ok(out.includes(`clip-path: var(${CLIP_GATE_VAR}) ${shape}`));
    for (const selector of [".card", ".chip", ".tip::before"]) assert.ok(twinOf(out, selector).includes(`${CLIP_GATE_VAR}: ${CLIP_GATE_OPEN}`), selector);
    assert.ok(!twinOf(out, ".dot").includes(CLIP_GATE_VAR), "a circle never opens the gate");
    // Closed by default: the gate is registered without an initial value, so
    // the clip declaration is invalid (computes to none) until a twin opens it.
    const gate = out.match(new RegExp(`@property ${CLIP_GATE_VAR} \\{([^}]*)\\}`));
    assert.ok(gate && /syntax: "\*"/.test(gate[1]) && /inherits: false/.test(gate[1]) && !/initial-value/.test(gate[1]));
  });

  it("is wired into the desktop build, and the circle opt-out list resets the polyfill", () => {
    const vite = readFileSync(new URL("../apps/desktop/vite.config.ts", import.meta.url), "utf8");
    assert.ok(vite.includes("plugins: [squircle()]"));
    const styles = readFileSync(new URL("../apps/desktop/src/styles.css", import.meta.url), "utf8");
    assert.ok(styles.includes("@supports (corner-shape: squircle) or (clip-path: shape(from 0 0, line to 0 0))"));
    assert.ok(/corner-shape: round;\s*--sq-k: 1 !important;/.test(styles));
    assert.equal(styles.split(`${CLIP_GATE_VAR}: initial !important;`).length - 1, 2, "both opt-outs close the clip gate");
  });
});
