import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../apps/desktop/src/settings.css", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../apps/desktop/src/styles.css", import.meta.url), "utf8");

function declarations(selector, source = css) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Missing Settings rule: ${selector}`);
  return match[1].replace(/\s+/g, " ").trim();
}

function contains(actual, ...expected) {
  for (const value of expected) assert.ok(actual.includes(value), `Missing declaration: ${value}`);
}

describe("Settings visual contracts", () => {
  it("uses its own fixed rail and two opaque surfaces, with no line between them", () => {
    contains(
      declarations(".settings-dialog"),
      "--settings-nav-width: 232px",
      "--settings-card-bg: var(--chat-fill)",
      "--row-x: 16px",
      "background: var(--settings-page-bg)",
      "box-shadow: none",
    );
    contains(
      declarations("dialog.settings-dialog:is([open], [data-closing])"),
      "grid-template-columns: var(--settings-nav-width) minmax(0, 1fr)",
    );
    contains(declarations(".settings-nav"), "background: var(--bg)");
    const main = declarations(".settings-main");
    contains(main, "background: var(--settings-page-bg)");
    assert.ok(!main.includes("border"), "the rail and the page meet on tone, not a border");
  });

  it("keeps one reading column with a stable gutter, wider only for Usage and Extensions", () => {
    contains(declarations(".settings-body"), "overflow-y: auto", "scrollbar-gutter: stable", "padding: 4px 40px 96px");
    contains(declarations(".settings-page"), "max-width: 660px", "margin: 0 auto");
    contains(css, ".settings-page-usage .settings-page, .settings-page-extensions .settings-page { max-width: 820px; }");
    contains(declarations(".settings-hero h2"), "font-size: var(--text-2xl)");
  });

  it("moves between pages by depth: a new place rises, a deeper page pushes, a shallower one pops", () => {
    contains(declarations(".settings-page.is-tab"), "animation: settings-rise var(--dur-3) var(--ease-out)");
    contains(declarations(".settings-page.is-push"), "animation: settings-push var(--dur-3) var(--ease-out)");
    contains(declarations(".settings-page.is-pop"), "animation: settings-pop var(--dur-3) var(--ease-out)");
    contains(declarations("[data-setting].is-flash, .settings-card.is-flash"), "animation: settings-flash");
  });

  it("draws groups as engraved headings over borderless cards with inset hairlines between rows", () => {
    contains(
      declarations(".settings-group-head h3"),
      "font-size: var(--text-2xs)",
      "letter-spacing: var(--label-tracking)",
      "text-transform: uppercase",
    );
    const card = declarations(".settings-card");
    contains(card, "border: 0", "border-radius: var(--r-lg)", "background: var(--settings-card-bg)");
    assert.ok(!card.includes("overflow"), "cards do not clip, so menus and tooltips can leave them");
    contains(
      declarations(".settings-card > :where(:not(:first-child))::before, .choice-list > :where(:not(:first-child))::before, .fallback-list > :where(:not(:first-child))::before, .catalog-rows > :where(:not(:first-child))::before"),
      "left: var(--sep-inset, var(--row-x))",
      "height: 1px",
      "background: var(--settings-sep)",
    );
    contains(
      declarations(".settings-card > :has(> .row-icon), .choice-list > :has(> .row-icon), .fallback-list > :has(> .row-icon), .catalog-rows > :has(> .row-icon)"),
      "--sep-inset: calc(var(--row-x) + var(--row-icon) + var(--row-icon-gap))",
    );
  });

  it("keys its rules so opening Settings restyles only what changes", () => {
    // "* + *" after a combinator, and ".app > :not(dialog)", give the style engine
    // no feature to key on: every DOM insertion, or the data-settings flip,
    // then restyles the whole app. Animating an inherited property does the same.
    for (const [name, text] of [["settings.css", css], ["styles.css", appCss]]) {
      const source = text.replace(/\/\*[\s\S]*?\*\//g, "");
      assert.ok(!/>\s*\*\s*\+\s*\*/.test(source), `${name} uses "> * + *"; use ":where(:not(:first-child))"`);
      assert.ok(!source.includes(".app > :not(dialog)"), `${name} keys a rule on ".app > :not(dialog)"`);
    }
    const away = css.match(/@keyframes settings-away\s*\{([^}]*\})/);
    assert.ok(away, "Missing @keyframes settings-away");
    assert.ok(!/visibility|pointer-events/.test(away[1]), "settings-away animates only non-inherited properties");
    contains(declarations('html[data-settings="open"] .app > .skip-link,\nhtml[data-settings="open"] .app > .sidebar-rail,\nhtml[data-settings="open"] .app > .sidebar,\nhtml[data-settings="open"] .app > .workspace-frame'), "animation: settings-away");
  });

  it("pins row, rail and search geometry", () => {
    contains(declarations(".setting-row"), "min-height: 52px", "padding: 10px var(--row-x)", "gap: var(--row-icon-gap)");
    contains(declarations(".settings-nav-page > button"), "min-height: 32px");
    contains(declarations(".settings-outline button"), "min-height: 26px", "color: var(--tertiary)", "font-size: var(--text-sm)");
    assert.ok(!declarations(".settings-outline button.active").includes("background"), "the lit place has no fill of its own");
    contains(declarations(".settings-dialog .settings-search"), "height: 30px", "background: var(--nav-fill)");
    contains(declarations(".settings-nav-page > button > svg, .settings-results li > svg"), "width: 22px", "color: var(--tertiary)");
    contains(declarations(".row-icon"), "width: var(--row-icon)", "color: var(--secondary)");
    contains(declarations(".settings-page-mark"), "width: 40px", "height: 52px", "color: var(--secondary)");
  });

  it("scopes flat embedded surfaces and portaled menus to Settings", () => {
    contains(declarations(".settings-dialog .catalog-card"), "box-shadow: none");
    contains(
      declarations('.usage-segments button[aria-pressed="true"]', appCss),
      "background: var(--chat-fill-strong)",
    );
    contains(
      declarations('html[data-settings="open"] .select-menu-overlay .select-menu-popover'),
      "background: var(--pop-bg)",
      "backdrop-filter: none",
    );
    contains(
      declarations('html[data-settings="open"] .select-menu-overlay .select-option[aria-selected="true"]:not(:disabled)'),
      "background: var(--pop-selected)",
    );
  });

  it("keeps horizontal navigation and wrapping rows in narrow windows", () => {
    const start = css.indexOf("@media (max-width: 720px)");
    assert.ok(start >= 0, "Missing narrow Settings layout");
    const compact = css.slice(start).replace(/\s+/g, " ");
    contains(
      compact,
      "grid-template-rows: auto minmax(0, 1fr)",
      ".settings-nav-scroll { flex: none; flex-direction: row;",
      ".settings-body { padding: 4px 16px 56px; }",
      ".setting-row { flex-wrap: wrap;",
      ".setting-control { max-width: 100%;",
    );
  });

  it("uses tokens for type and never the code face for interface text", () => {
    assert.ok(!/font-size:\s*\d/.test(css), "font sizes come from the --text-* scale");
    assert.ok(!/font-weight:\s*\d/.test(css), "font weights come from the --weight-* tokens");
    assert.ok(!css.includes("var(--font-code)"), "interface text stays in the sans face");
  });
});
