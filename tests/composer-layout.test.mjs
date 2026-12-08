import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "postcss";

const stylesheet = readFileSync(new URL("../apps/desktop/src/styles.css", import.meta.url), "utf8");

test("the composer and its docked Plan preserve their 16px clear buffers", () => {
  const css = parse(stylesheet);
  for (const [selector, margin] of [
    [".composer-wrap", "16px auto var(--composer-inset)"],
    [".plan-dock", "0 0 16px"],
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
