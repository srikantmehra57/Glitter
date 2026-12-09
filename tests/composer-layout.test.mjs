import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "postcss";

const stylesheet = readFileSync(new URL("../apps/desktop/src/styles.css", import.meta.url), "utf8");

test("the composer preserves its 16px clear buffer", () => {
  const css = parse(stylesheet);
  for (const [selector, margin] of [
    [".composer-wrap", "16px auto var(--composer-inset)"],
  ]) {
    const declarations = [];
    css.walkRules(selector, (rule) => {
      rule.walkDecls(/^margin(?:$|-top|-block(?:-start|-end)?|-bottom)/, (declaration) => {
        declarations.push([declaration.prop, declaration.value]);
      });
    });
    assert.deepEqual(declarations, [["margin", margin]], selector);
  }
});

test("the ongoing Plan floats over the composer's edge instead of taking a row", () => {
  const css = parse(stylesheet);
  const declarations = {};
  css.walkRules(".plan-float", (rule) => rule.walkDecls((declaration) => { declarations[declaration.prop] = declaration.value; }));
  assert.equal(declarations.position, "absolute");
  assert.equal(declarations.bottom, "calc(100% + 8px)");
  assert.equal(declarations.margin, undefined);
});
