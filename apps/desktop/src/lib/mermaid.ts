import type { MermaidConfig } from "mermaid";

/**
 * Lazy Mermaid loader. The package is large, so it is imported only when a
 * fenced `mermaid` block actually appears in chat — mirroring the highlight.js
 * grammars, it never joins the startup chunk.
 *
 * Rendered with `securityLevel: "strict"`: model-supplied labels are treated
 * as plain text, HTML and click handlers are inert, and no link can be
 * authored. The produced SVG is still re-parsed and stripped of script,
 * foreign-object and event-handler nodes before insertion, so a strict-mode
 * regression cannot put markup into the untrusted renderer.
 */
export type MermaidApi = {
  initialize: (config: MermaidConfig) => void;
  render: (id: string, source: string) => Promise<{ svg: string; bindFunctions?: (el: Element) => void }>;
  parse: (source: string) => Promise<unknown>;
};

export const MERMAID_SOURCE_CAP = 64 * 1024;
export const MERMAID_LINE_CAP = 4096;

let apiPromise: Promise<MermaidApi> | null = null;
let renderCounter = 0;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whole-source bounds checked before the renderer is ever requested. */
export function mermaidSourceAllowed(source: string): boolean {
  if (source.length > MERMAID_SOURCE_CAP) return false;
  let at = 0;
  while (at < source.length) {
    const lf = source.indexOf("\n", at);
    const end = lf === -1 ? source.length : lf;
    if (end - at > MERMAID_LINE_CAP) return false;
    if (lf === -1) break;
    at = lf + 1;
  }
  return true;
}

/**
 * Strict-mode Mermaid HTML cannot carry scripts, but defense in depth: the
 * produced SVG is re-parsed and made safe before insertion. A `<script>`,
 * `<iframe>` or event-handler attribute fails the whole diagram (source
 * fallback). `<style>` and `<foreignObject>` nodes — which stock Mermaid
 * emits for theming and HTML labels — are removed, and any non-fragment
 * `href` is neutralized, so model text can never become live markup or a
 * link out of the chat. Returns null when the markup is not a single
 * sanitized `<svg>`.
 */
export function sanitizeDiagramSvg(markup: string): string | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg") return null;
  const walk = (node: Element): boolean => {
    const tag = node.localName.toLowerCase();
    if (tag === "script" || tag === "iframe") return false;
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) return false;
      if ((name === "href" || name === "xlink:href") && !/^\s*#/i.test(attr.value)) {
        node.removeAttribute(attr.name);
      }
    }
    for (const child of Array.from(node.children)) {
      const childTag = child.localName.toLowerCase();
      if (childTag === "style" || childTag === "foreignobject") {
        child.remove();
        continue;
      }
      if (!walk(child)) return false;
    }
    return true;
  };
  if (!walk(root)) return null;
  return new XMLSerializer().serializeToString(root);
}

export function loadMermaid(): Promise<MermaidApi> {
  if (!apiPromise) {
    apiPromise = (async () => {
      const mod = await import("mermaid");
      const mermaid: typeof import("mermaid").default = mod.default;
      const securityLevel: MermaidConfig["securityLevel"] = "strict";
      mermaid.initialize({
        startOnLoad: false,
        securityLevel,
        suppressErrorRendering: true,
        theme: "base",
        fontFamily: "inherit",
        htmlLabels: false,
        flowchart: { useMaxWidth: true },
        sequence: { useMaxWidth: true },
      });
      return {
        initialize: (config: MermaidConfig) => { mermaid.initialize(config); },
        render: (id: string, source: string) => mermaid.render(id, source),
        parse: (source: string) => mermaid.parse(source),
      };
    })().catch((error) => {
      apiPromise = null;
      throw error;
    });
  }
  return apiPromise;
}

function nextDiagramId(): string {
  renderCounter += 1;
  return `glitter-diagram-${renderCounter}`;
}

/**
 * Validate then render one diagram source. Throws on any parse/render or
 * sanitization failure so the caller can fall back to the fenced source.
 * `dark` selects the Mermaid theme variant applied at render time.
 */
export async function renderDiagram(source: string, dark: boolean): Promise<string> {
  if (!mermaidSourceAllowed(source)) throw new Error("Diagram source is too large to render.");
  const api = await loadMermaid();
  // Re-apply the variant: initialization is shared across diagrams, and the
  // theme must match the app's current color scheme.
  api.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: dark ? "dark" : "default",
    fontFamily: "inherit",
    htmlLabels: false,
    flowchart: { useMaxWidth: true },
    sequence: { useMaxWidth: true },
  });
  await api.parse(source);
  const { svg } = await api.render(nextDiagramId(), source);
  const clean = sanitizeDiagramSvg(svg);
  if (!clean) throw new Error("Diagram failed its safety check.");
  return clean;
}

export function isMermaidRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value);
}
