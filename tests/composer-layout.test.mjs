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

test("the task checklist renders inline in chat with no floating pill over the composer", () => {
  const css = parse(stylesheet);
  let hasFloat = false;
  css.walkRules(".plan-float", () => { hasFloat = true; });
  assert.equal(hasFloat, false, "no floating plan pill over the composer");

  const cardDecls = {};
  css.walkRules(".card.plan", (rule) => rule.walkDecls((declaration) => { cardDecls[declaration.prop] = declaration.value; }));
  assert.equal(cardDecls.background, "var(--table-bg)");
  assert.equal(cardDecls["border-radius"], "var(--r-lg)");

  const jumpDecls = {};
  css.walkRules(".jump-latest-row", (rule) => rule.walkDecls((declaration) => { jumpDecls[declaration.prop] = declaration.value; }));
  assert.equal(jumpDecls.bottom, "calc(100% + 8px)");
});
