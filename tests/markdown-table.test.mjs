import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "postcss";

const stylesheet = readFileSync(new URL("../apps/desktop/src/styles.css", import.meta.url), "utf8");

function ruleDecls(css, selector) {
  const decls = {};
  css.walkRules(selector, (rule) => {
    rule.walkDecls((declaration) => {
      decls[declaration.prop] = declaration.value;
    });
  });
  return decls;
}

test("chat markdown tables reset inherited overflow-wrap: anywhere and keep headers single-line", () => {
  const css = parse(stylesheet);

  const wrap = ruleDecls(css, ".table-wrap");
  assert.equal(wrap["overflow-x"], "auto");
  assert.equal(wrap["max-width"], "100%");

  const table = ruleDecls(css, ".prose table");
  assert.equal(table["overflow-wrap"], "normal", "tables must override .msg's overflow-wrap: anywhere so narrow columns do not collapse to 1ch");
  assert.equal(table["word-break"], "normal");
  assert.equal(table["font-variant-numeric"], "tabular-nums");

  const th = ruleDecls(css, ".prose th");
  assert.equal(th["white-space"], "nowrap");
  assert.equal(th["text-wrap"], undefined, "text-wrap shorthand resets text-wrap-mode and would undo white-space: nowrap");
});
