// Apple-style continuous corners for engines without `corner-shape`.
//
// Chromium draws `corner-shape: squircle` natively (styles.css turns it on for
// every element). macOS WebKit, the engine Glitter actually runs in, does not,
// so this PostCSS pass gives it the same curve at build time:
//
// 1. After every rule that sets a corner radius it adds a twin inside
//    `@supports <polyfill>` that records the radius in `--sq-tl/tr/br/bl` and
//    narrows the circular `border-radius` to `--sq-k` (0.53) of it. A circle
//    that small sits entirely inside the squircle drawn at the full radius,
//    hugging it to within 0.022 of the radius (0.35px at 16px).
// 2. One zero-specificity rule clips each such element with a `shape()` that
//    covers everything around the box except four hairline lenses: the slivers
//    between that small circle and the squircle. The background, border and
//    content end on the squircle; the outer shadow, focus ring and anything
//    that overflows the box are left alone, because the clip reaches 9999px
//    past every edge.
//
// The twin keeps the original's selector, specificity and place in the
// cascade, so whichever radius wins for an element, its twin wins too.
// Circles (>= 50%), pills (>= 99px), micro marks (<= 4px), `inherit` and the
// like are mirrored unchanged with zero corners, which turns the lenses off.

/** Circle radius as a fraction of the squircle radius it hides behind. */
export const CIRCLE_FACTOR = 0.53;
/** Cubic handle length (as a fraction of the radius) that best fits a quarter
 *  of the CSS `squircle` (superellipse(2), |x|^4 + |y|^4 = 1): 0.5% of the
 *  radius at worst. */
export const HANDLE = 0.9185;
/** The polyfill runs where `corner-shape` is missing and `shape()` works. */
export const POLYFILL_SUPPORTS = "(not (corner-shape: squircle)) and (clip-path: shape(from 0 0, line to 0 0))";

const FAR = "9999px";
const CORNERS = ["tl", "tr", "br", "bl"];
const LONGHANDS = {
  "border-top-left-radius": "tl",
  "border-top-right-radius": "tr",
  "border-bottom-right-radius": "br",
  "border-bottom-left-radius": "bl",
};
// Pseudo-elements the clip either cannot reach or should not touch.
const SKIP_SELECTOR = /::-webkit-|::-moz-|::selection|::placeholder|::marker|::backdrop|::file-selector-button|::part|::slotted/;

/** Split on top-level whitespace, keeping `calc(a - b)` and the like whole. */
export function splitValue(value) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (current) parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** "squircle" for a radius that takes the curve, otherwise "keep". */
export function classify(corner) {
  const value = corner.trim().toLowerCase();
  if (/^(inherit|initial|unset|revert|revert-layer)$/.test(value)) return "keep";
  const number = value.match(/^(-?[\d.]+)(px|%)?$/);
  if (number) {
    const n = Number(number[1]);
    if (n === 0) return "keep";
    if (number[2] === "%") return n >= 50 ? "keep" : "squircle";
    if (number[2] === "px") return n <= 4 || n >= 99 ? "keep" : "squircle";
    return "keep";
  }
  // Tokens and calc(): `var(--r-lg)`, `calc(var(--r-lg) - 1px)`.
  return /^(var|calc|min|max|clamp)\(/.test(value) ? "squircle" : "keep";
}

/** Expand a 1–4 value `border-radius` to [tl, tr, br, bl]. */
export function expandCorners(parts) {
  const [a, b = a, c = a, d = b] = parts;
  return [a, b, c, d];
}

const scaled = (corner) => `calc(var(--sq-k) * min(${corner}, 50%))`;

/** The clip: a vast rectangle with the four corner lenses cut out (even-odd). */
export function clipShape() {
  const h = (1 - HANDLE).toFixed(4);
  const lens = (corner) => {
    const r = `min(var(--sq-${corner}), 50%)`;
    const c = `calc(var(--sq-k) * ${r})`;
    const hr = `calc(${h} * ${r})`;
    // x/y helpers mirror a top-left-corner offset into each corner.
    const x = (v) => (corner === "tr" || corner === "br" ? `calc(100% - ${v})` : v);
    const y = (v) => (corner === "bl" || corner === "br" ? `calc(100% - ${v})` : v);
    const zeroX = corner === "tr" || corner === "br" ? "100%" : "0";
    const zeroY = corner === "bl" || corner === "br" ? "100%" : "0";
    // Arc from the edge to the side through the corner: clockwise on screen
    // for the top-right and bottom-left corners, counter-clockwise otherwise.
    const sweep = corner === "tr" || corner === "bl" ? "cw" : "ccw";
    return [
      `move to ${x(r)} ${zeroY}`,
      `hline to ${x(c)}`,
      `arc to ${zeroX} ${y(c)} of ${c} ${c} ${sweep}`,
      `vline to ${y(r)}`,
      `curve to ${x(r)} ${zeroY} with ${zeroX} ${y(hr)} / ${x(hr)} ${zeroY}`,
      "close",
    ].join(", ");
  };
  const outer = `from -${FAR} -${FAR}, hline to calc(100% + ${FAR}), vline to calc(100% + ${FAR}), hline to -${FAR}, close`;
  return `shape(evenodd ${outer}, ${CORNERS.map(lens).join(", ")})`;
}

/**
 * The clip rule's gate. `clip-path: shape()` makes WebKit re-rasterize the
 * element on every paint it participates in (scroll, animations, tab
 * switches — essentially all of Settings), so the shared clip rule only
 * resolves where a radius twin narrowed a corner (see `curved` below) and the
 * opt-out list in styles.css has not closed it again.
 *
 * The gate is a registered, non-inherited property with no initial value, so
 * it is guaranteed-invalid until a curved twin sets it to `border-box` (the
 * reference box `clip-path` already uses). The shared rule reads
 * `clip-path: var(--sq-on) shape(...)`: with the gate open that is the exact
 * squircle clip; with it closed the declaration is invalid at computed-value
 * time and `clip-path` falls back to `none`, so the element pays no raster.
 *
 * The shape itself is ~1.3KB of text. Writing it into the gate (as this
 * plugin once did) repeated it in every curved twin — over 700 times, about
 * 1MB of the startup stylesheet. The gate keeps it to one copy per clip rule.
 */
export const CLIP_GATE_VAR = "--sq-on";
/** What a curved twin opens the gate with: a keyword `clip-path` accepts in front of the shape. */
export const CLIP_GATE_OPEN = "border-box";

/** Pull `::before` / `::after` off a selector so it can sit outside :where(). */
function splitPseudo(selector) {
  const match = selector.match(/^(.*?)(::?(?:before|after))$/);
  return match ? { base: match[1] || "*", pseudo: match[2].replace(/^:(?!:)/, "::") } : { base: selector, pseudo: "" };
}

function insideKeyframes(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && /keyframes$/i.test(parent.name)) return true;
  }
  return false;
}

/** @type {import("postcss").PluginCreator<void>} */
export default function squircle() {
  return {
    postcssPlugin: "glitter-squircle",
    OnceExit(root, { postcss }) {
      const clipped = new Map(); // pseudo suffix -> Set of base selectors
      let touched = false;

      // Collect first: the twins inserted below must not be walked again.
      const rules = [];
      root.walkRules((rule) => {
        if (!insideKeyframes(rule)) rules.push(rule);
      });
      for (const rule of rules) {
        const radii = rule.nodes.filter(
          (node) => node.type === "decl" && (node.prop === "border-radius" || node.prop in LONGHANDS),
        );
        if (!radii.length) continue;
        touched = true;

        const skipSelector = SKIP_SELECTOR.test(rule.selector);
        const ownClip = rule.nodes.some((node) => node.type === "decl" && node.prop === "clip-path");
        const source = rule.source;
        const twin = postcss.rule({ selector: rule.selector, source });
        let curved = false;

        for (const decl of radii) {
          const important = decl.important;
          const add = (prop, value) => twin.append(postcss.decl({ prop, value, important, source }));
          const corners = decl.prop === "border-radius" ? null : [LONGHANDS[decl.prop]];
          const value = decl.value;

          if (value.includes("/") || skipSelector || ownClip) {
            add(decl.prop, value);
            if (!skipSelector) for (const corner of corners ?? CORNERS) add(`--sq-${corner}`, "0px");
            continue;
          }

          if (corners) {
            const corner = corners[0];
            if (classify(value) === "squircle") {
              curved = true;
              add(decl.prop, scaled(value));
              add(`--sq-${corner}`, value);
            } else {
              add(decl.prop, value);
              add(`--sq-${corner}`, "0px");
            }
            continue;
          }

          const values = expandCorners(splitValue(value));
          const kinds = values.map(classify);
          if (!kinds.includes("squircle")) {
            add("border-radius", value);
            for (const corner of CORNERS) add(`--sq-${corner}`, "0px");
            continue;
          }
          curved = true;
          const narrowed = values.map((v, i) => (kinds[i] === "squircle" ? scaled(v) : v));
          add("border-radius", narrowed.every((r) => r === narrowed[0]) ? narrowed[0] : narrowed.join(" "));
          CORNERS.forEach((corner, i) => add(`--sq-${corner}`, kinds[i] === "squircle" ? values[i] : "0px"));
          // Open the clip gate: the shared rule below clips only where it
          // is open, so an element no curved twin matched, or one the
          // opt-out list closed again, computes `clip-path: none` and pays
          // no shape() raster.
          add(CLIP_GATE_VAR, CLIP_GATE_OPEN);
        }

        if (curved) {
          for (const selector of rule.selectors) {
            const { base, pseudo } = splitPseudo(selector.trim());
            if (/::/.test(base)) continue;
            if (!clipped.has(pseudo)) clipped.set(pseudo, new Set());
            clipped.get(pseudo).add(base);
          }
        }

        const supports = postcss.atRule({ name: "supports", params: POLYFILL_SUPPORTS, source });
        supports.append(twin);
        rule.after(supports);
      }

      if (!touched) return;

      const source = root.source;
      const shape = clipShape();
      const block = postcss.atRule({ name: "supports", params: POLYFILL_SUPPORTS, source });
      for (const [pseudo, bases] of clipped) {
        block.append(
          postcss.rule({ selector: `:where(${[...bases].join(", ")})${pseudo}`, source }).append(
            // Gated clip: the one copy of the shape. A closed gate makes the
            // whole declaration invalid, which computes to `none`.
            postcss.decl({ prop: "clip-path", value: `var(${CLIP_GATE_VAR}) ${shape}`, source }),
          ),
        );
      }
      root.append(block);

      // Registered so a corner never leaks into a child, and so an element
      // that sets only one longhand reads 0 for the rest.
      const register = (name, syntax, initial) => {
        const rule = postcss.atRule({ name: "property", params: name, source }).append(
          postcss.decl({ prop: "syntax", value: `"${syntax}"`, source }),
          postcss.decl({ prop: "inherits", value: "false", source }),
        );
        if (initial != null) rule.append(postcss.decl({ prop: "initial-value", value: initial, source }));
        return rule;
      };
      const properties = [
        register("--sq-k", "<number>", String(CIRCLE_FACTOR)),
        ...CORNERS.map((corner) => register(`--sq-${corner}`, "<length-percentage>", "0px")),
        // The clip gate: no initial value, so it stays guaranteed-invalid
        // (closed) until a curved twin opens it. Only the universal syntax
        // may omit `initial-value`.
        register(CLIP_GATE_VAR, "*", null),
      ];
      // After any @charset / @import / @layer statement, which must lead.
      let lead;
      for (const node of root.nodes) {
        if (node.type === "atrule" && /^(charset|import)$/i.test(node.name)) lead = node;
        else if (node.type === "atrule" && /^layer$/i.test(node.name) && !node.nodes) lead = node;
        else if (node.type !== "comment") break;
      }
      if (lead) lead.after(properties);
      else root.prepend(properties);
    },
  };
}
squircle.postcss = true;
