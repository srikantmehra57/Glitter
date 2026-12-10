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

test("the ongoing Plan floats centered over the composer's edge instead of taking a row", () => {
  const css = parse(stylesheet);
  const floatDecls = {};
  css.walkRules(".plan-float", (rule) => rule.walkDecls((declaration) => { floatDecls[declaration.prop] = declaration.value; }));
  assert.equal(floatDecls.position, "absolute");
  assert.equal(floatDecls.left, "50%");
  assert.equal(floatDecls.bottom, "calc(100% + 8px)");
  assert.equal(floatDecls.transform, "translateX(-50%)");
  assert.equal(floatDecls.margin, undefined);

  const panelDecls = {};
  css.walkRules(".plan-panel", (rule) => rule.walkDecls((declaration) => { panelDecls[declaration.prop] = declaration.value; }));
  assert.equal(panelDecls.left, "50%");
  assert.equal(panelDecls.translate, "-50% 0");
  assert.equal(panelDecls["transform-origin"], "bottom center");

  const jumpDecls = {};
  css.walkRules(".composer-wrap:has(.plan-float) .jump-latest-row", (rule) => rule.walkDecls((declaration) => { jumpDecls[declaration.prop] = declaration.value; }));
  assert.equal(jumpDecls.bottom, "calc(100% + 46px)");
});
