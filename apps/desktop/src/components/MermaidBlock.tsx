import { memo, useEffect, useState } from "react";
import { Code2, Eye } from "lucide-react";
import { renderDiagram } from "../lib/mermaid";

/**
 * A fenced `mermaid` block rendered as static SVG. The diagram is built
 * lazily (see `lib/mermaid`); until it settles — and whenever rendering fails
 * for any reason — the block shows its fenced source, with the same copy and
 * wrap controls as a code block. A rendered diagram keeps a "Show source"
 * toggle one click away, per the D4.20 acceptance criteria.
 */

const SOURCE_DEBOUNCE_MS = 120;

type DiagramState =
  | { status: "pending"; source: string }
  | { status: "rendered"; source: string; svg: string }
  | { status: "failed"; source: string };

function usePrefersDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setDark(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      media.removeEventListener?.("change", sync);
      observer.disconnect();
    };
  }, []);
  // The app also encodes theme on `data-theme`; trust it when present so an
  // explicit light/dark choice beats the OS preference mid-session.
  const themed = document.documentElement.dataset.theme;
  return themed === "dark" ? true : themed === "light" ? false : dark;
}

function useDiagram(source: string, dark: boolean): DiagramState {
  const key = JSON.stringify([dark, source]);
  const [applied, setApplied] = useState<DiagramState>({ status: "pending", source });
  useEffect(() => {
    if (!source.trim()) {
      setApplied({ status: "failed", source });
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void renderDiagram(source, dark).then((svg) => {
        if (!cancelled) setApplied({ status: "rendered", source, svg });
      }).catch(() => {
        if (!cancelled) setApplied({ status: "failed", source });
      });
    }, SOURCE_DEBOUNCE_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [key, source, dark]);
  void key;
  const current = applied.source === source && applied.status === "rendered" ? applied : { status: "pending" as const, source };
  return current;
}

export function MermaidBlock({ source }: { source: string }) {
  const dark = usePrefersDark();
  const state = useDiagram(source, dark);
  const [showSource, setShowSource] = useState(false);
  const rendered = state.status === "rendered";
  const showingSource = !rendered || showSource;

  const toggleLabel = rendered ? (showSource ? "Show diagram" : "Show source") : undefined;

  return (
    <div className="codeblock mermaid-block">
      <div className="codeblock-head">
        <span className="codeblock-lang">Mermaid</span>
        {rendered && (
          <span className="codeblock-actions">
            <button
              type="button"
              className="codeblock-btn"
              aria-label={toggleLabel}
              aria-pressed={showSource}
              title={toggleLabel}
              onClick={() => setShowSource((value) => !value)}
            >
              {showSource ? <Eye size={13} aria-hidden /> : <Code2 size={13} aria-hidden />}
            </button>
          </span>
        )}
      </div>
      {showingSource ? (
        <pre>{source}</pre>
      ) : (
        <div
          className="mermaid-diagram"
          role="img"
          aria-label="Diagram"
          // Sanitized strict-mode SVG from lib/mermaid — parsed and stripped
          // there before it ever reaches this insertion point.
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
      )}
    </div>
  );
}

export const MemoMermaidBlock = memo(MermaidBlock);
