import type { ReactNode, SVGProps } from "react";

/**
 * Seam glyphs: the app's own marks for its chrome — the title bar, the sidebar
 * and the composer. One 16-unit grid, a 1.35 hairline stroke with round ends,
 * open counters and no fills except where a mark is a solid (Stop). Content
 * icons (step kinds, file types, menus) stay on lucide, drawn at the same
 * weight by the stylesheet, so the two sets read as one.
 */
type GlyphProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function glyph(name: string, body: ReactNode, strokeWidth = 1.35) {
  function Glyph({ size = 16, className, ...rest }: GlyphProps) {
    return (
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={`glyph glyph-${name}${className ? ` ${className}` : ""}`}
        {...rest}
      >
        {body}
      </svg>
    );
  }
  Glyph.displayName = `Glyph(${name})`;
  return Glyph;
}

/** Show or hide the sidebar: a slab with its narrow leaf. */
export const SidebarGlyph = glyph("sidebar", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="M6 2.75v10.5" />
  <path d="M3.6 5.4h0.9M3.6 7.4h0.9" />
</>);

/** Search: a lens whose handle is the seam's angle. */
export const SearchGlyph = glyph("search", <>
  <circle cx="7" cy="7" r="4.4" />
  <path d="m10.3 10.3 3.2 3.2" />
</>);

/** New thread: an open sheet and the stroke that starts it. */
export const ComposeGlyph = glyph("compose", <>
  <path d="M13.25 8.75v2.5a2 2 0 0 1-2 2h-6.5a2 2 0 0 1-2-2v-6.5a2 2 0 0 1 2-2h2.5" />
  <path d="m7.4 8.6 5.5-5.5a1.06 1.06 0 0 1 1.5 1.5L8.9 10.1l-2 .5z" />
</>);

/** Open a workspace. */
export const PlusGlyph = glyph("plus", <path d="M8 3v10M3 8h10" />, 1.45);

/** Settings: two tuning sliders rather than a gear. */
export const TuneGlyph = glyph("tune", <>
  <path d="M2.5 5h5.6M12.1 5h1.4M2.5 11h1.4M7.9 11h5.6" />
  <circle cx="10.1" cy="5" r="1.75" />
  <circle cx="5.9" cy="11" r="1.75" />
</>);

/** Usage: three measures of different heights. */
export const MeasureGlyph = glyph("measure", <path d="M3.5 13V9.5M8 13V3.5M12.5 13V7" />, 1.5);

/** Browser: a globe with one meridian. */
export const BrowserGlyph = glyph("browser", <>
  <circle cx="8" cy="8" r="5.9" />
  <ellipse cx="8" cy="8" rx="2.5" ry="5.9" />
  <path d="M2.3 6.4h11.4M2.3 9.6h11.4" />
</>);

/** Terminal: a slab with a prompt. */
export const TerminalGlyph = glyph("terminal", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="m4.75 6.25 1.9 1.75-1.9 1.75M8.6 10h2.6" />
</>);

/** Files: a folder with its tab. */
export const FolderGlyph = glyph("folder", <path d="M1.75 5.25v-.5a2 2 0 0 1 2-2h2.1a1.5 1.5 0 0 1 1.2.6l.75 1h4.45a2 2 0 0 1 2 2v4.9a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2z M1.75 6.6h12.5" />);

/** Monitor: the trace of a pulse. */
export const PulseGlyph = glyph("pulse", <path d="M1.75 8.4h2.6l1.4-3.9 2.9 7.4 1.6-4.6.9 1.1h3.1" />);

/** Changes: the slab with its right-hand leaf, where the changes open. */
export const PanelGlyph = glyph("panel", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="M10 2.75v10.5" />
  <path d="M11.6 5.4h0.9M11.6 7.4h0.9" />
</>);

/** Attach: a plain plus, for files and images. */
export const AttachGlyph = glyph("attach", <path d="M8 3.25v9.5M3.25 8h9.5" />, 1.45);

/** Reference a file. */
export const MentionGlyph = glyph("mention", <>
  <circle cx="8" cy="8" r="2.35" />
  <path d="M10.35 5.9v2.95a1.75 1.75 0 0 0 3.5 0V8a5.85 5.85 0 1 0-2.3 4.65" />
</>);

/** Send: one stroke rising. */
export const SendGlyph = glyph("send", <path d="M8 12.75V3.5M4 7.4 8 3.4l4 4" />, 1.75);

/** Stop: the one solid glyph. */
export function StopGlyph({ size = 16, className, ...rest }: GlyphProps) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={`glyph glyph-stop${className ? ` ${className}` : ""}`} {...rest}>
      <rect x="4.5" y="4.5" width="7" height="7" rx="1.6" fill="currentColor" />
    </svg>
  );
}

/** A git branch. */
export const BranchGlyph = glyph("branch", <>
  <circle cx="4.75" cy="3.75" r="1.6" />
  <circle cx="4.75" cy="12.25" r="1.6" />
  <circle cx="11.25" cy="5.25" r="1.6" />
  <path d="M4.75 5.35v5.3M11.25 6.85c0 2.6-2.2 3.25-4.6 3.75-.8.17-1.4.5-1.75 1" />
</>);

/** Caret for selectors: a short, shallow chevron. */
export const CaretGlyph = glyph("caret", <path d="m5 6.5 3 3 3-3" />, 1.4);
