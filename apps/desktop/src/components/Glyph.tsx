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

/** Show or hide the sidebar: a slab with its narrow leaf, the leaf softly filled. */
export const SidebarGlyph = glyph("sidebar", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="M6.25 2.75v10.5" />
  <path d="M4.25 2.75a2.5 2.5 0 0 0-2.5 2.5v5.5a2.5 2.5 0 0 0 2.5 2.5h2V2.75z" fill="currentColor" fillOpacity="0.16" stroke="none" />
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

/** Settings: a gear, the mark everyone already reads as settings. */
export const SettingsGlyph = glyph("settings", <>
  <path d="M7.02 3.25L7.25 1.69A6.35 6.35 0 0 1 8.75 1.69L8.98 3.25A4.85 4.85 0 0 1 10.66 3.95L11.93 3.01A6.35 6.35 0 0 1 12.99 4.07L12.05 5.34A4.85 4.85 0 0 1 12.75 7.02L14.31 7.25A6.35 6.35 0 0 1 14.31 8.75L12.75 8.98A4.85 4.85 0 0 1 12.05 10.66L12.99 11.93A6.35 6.35 0 0 1 11.93 12.99L10.66 12.05A4.85 4.85 0 0 1 8.98 12.75L8.75 14.31A6.35 6.35 0 0 1 7.25 14.31L7.02 12.75A4.85 4.85 0 0 1 5.34 12.05L4.07 12.99A6.35 6.35 0 0 1 3.01 11.93L3.95 10.66A4.85 4.85 0 0 1 3.25 8.98L1.69 8.75A6.35 6.35 0 0 1 1.69 7.25L3.25 7.02A4.85 4.85 0 0 1 3.95 5.34L3.01 4.07A6.35 6.35 0 0 1 4.07 3.01L5.34 3.95A4.85 4.85 0 0 1 7.02 3.25Z" />
  <circle cx="8" cy="8" r="1.9" />
</>);

/** Usage: three measures of different heights, on a shared baseline. */
export const MeasureGlyph = glyph("measure", <path d="M3.75 12.5V9.25M8 12.5V3.5M12.25 12.5V6.75" />, 1.6);

/** Browser: a globe — one meridian and the equator, nothing more. */
export const BrowserGlyph = glyph("browser", <>
  <circle cx="8" cy="8" r="6" />
  <path d="M8 2c-1.7 1.6-2.55 3.6-2.55 6S6.3 12.4 8 14c1.7-1.6 2.55-3.6 2.55-6S9.7 3.6 8 2z" />
  <path d="M2 8h12" />
</>);

/** Terminal: a slab with a prompt and its cursor. */
export const TerminalGlyph = glyph("terminal", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="m4.75 6.1 2 1.9-2 1.9M8.75 9.9h2.5" />
</>);

/** Files: a folder with its tab. */
export const FolderGlyph = glyph("folder", <path d="M1.75 5.25v-.5a2 2 0 0 1 2-2h2.1a1.5 1.5 0 0 1 1.2.6l.75 1h4.45a2 2 0 0 1 2 2v4.9a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2z M1.75 6.6h12.5" />);

/** The side panel: the slab with its right-hand leaf, where Changes, Files and Overview open. */
export const PanelGlyph = glyph("panel", <>
  <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
  <path d="M9.75 2.75v10.5" />
  <path d="M11.75 2.75a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-2.5 2.5h-2V2.75z" fill="currentColor" fillOpacity="0.16" stroke="none" />
</>);

/** Attach: a plain plus, for files and images. */
export const AttachGlyph = glyph("attach", <path d="M8 3.25v9.5M3.25 8h9.5" />, 1.45);

/** Reference a file. */
export const MentionGlyph = glyph("mention", <>
  <circle cx="8" cy="8" r="2.35" />
  <path d="M10.35 5.9v2.95a1.75 1.75 0 0 0 3.5 0V8a5.85 5.85 0 1 0-2.3 4.65" />
</>);

/** Enhance: a draft's lines growing longer, and the stroke that opens them out. */
export const EnhanceGlyph = glyph("enhance", <>
  <path d="M2.75 4.5h4.25M2.75 8.25h7M2.75 12h10.5" />
  <path d="m10.25 5.75 3-3M10.9 2.75h2.35V5.1" />
</>);

/** Hand off: a slab, and the stroke that leaves it for a new one. */
export const HandoffGlyph = glyph("handoff", <>
  <path d="M7.25 2.75h-2.5a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h6.5a2 2 0 0 0 2-2v-2.5" />
  <path d="M7.5 8.5 13.25 2.75M9.6 2.75h3.65V6.4" />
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
