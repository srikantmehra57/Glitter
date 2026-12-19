import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { UI_FONT_COPY, UI_FONT_STACKS } from "../lib/fonts";
import { applyTheme, hasWindowMaterial, useAppStore } from "../lib/store";
import { DARK_INTENSITIES, SIDEBAR_DENSITIES, THINKING_ORBS, UI_FONTS, type AccentColor, type DarkIntensity, type SidebarDensity, type ThemeMode, type ThinkingOrbStyle } from "../lib/types";
import { ZOOM_LEVELS } from "../lib/zoom";
import { Orb } from "./Orb";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { Group, Row, Segmented, SwitchRow } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

const ACCENTS: Array<{ id: AccentColor; label: string; hex: string }> = [
  { id: "ember", label: "Ember", hex: "#F5A524" },
  { id: "mono", label: "Monochrome", hex: "#E3E3E3" },
  { id: "blue", label: "Glacier Mist", hex: "#9DBCF4" },
  { id: "violet", label: "Lavender Fog", hex: "#C5B0E8" },
  { id: "pink", label: "Rosewater", hex: "#E9B3C8" },
  { id: "orange", label: "Peach Sorbet", hex: "#F0B78F" },
  { id: "yellow", label: "Buttercream", hex: "#E9D48F" },
  { id: "green", label: "Sage Leaf", hex: "#A8CEB0" },
  { id: "teal", label: "Sea Glass", hex: "#96CECA" },
];

const ORB_NAMES: Record<ThinkingOrbStyle, string> = {
  auto: "Automatic",
  working: "Working",
  searching: "Searching",
  solving: "Solving",
  listening: "Listening",
  connecting: "Connecting",
  weaving: "Weaving",
  composing: "Composing",
  breathing: "Breathing",
  shaping: "Shaping",
};

const DARK_NAMES: Record<DarkIntensity, string> = { subtle: "Basalt", mid: "Obsidian", black: "Black" };
const DENSITY_NAMES: Record<SidebarDensity, string> = { compact: "Compact", standard: "Standard", comfortable: "Roomy" };
const FONT_OPTIONS: SelectMenuOption[] = UI_FONTS.map((value) => ({ value, ...UI_FONT_COPY[value], fontFamily: UI_FONT_STACKS[value], ...(value === "system" ? { tag: "Default" } : {}) }));

const THEMES: Array<{ id: ThemeMode; label: string }> = [
  { id: "system", label: "Automatic" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

/** Settings → Appearance: theme and color first, then type, display, the sidebar and the thinking animation. */
export function AppearancePage({ draft, edit }: SettingsPageProps) {
  const zoom = useAppStore((state) => state.zoom);
  const zoomBy = useAppStore((state) => state.zoomBy);
  // Only where the window has a material to show: elsewhere nothing sits behind the sidebar.
  const translucent = hasWindowMaterial();
  const [reducedTransparency] = useState(() => translucent && window.matchMedia("(prefers-reduced-transparency: reduce)").matches);
  const accent = ACCENTS.find((item) => item.id === draft.accentColor) ?? ACCENTS[0];
  const densities = [...SIDEBAR_DENSITIES].sort((a, b) => ["compact", "standard", "comfortable"].indexOf(a) - ["compact", "standard", "comfortable"].indexOf(b));

  return <>
    <section className="settings-group" aria-label="Theme" data-setting="theme" data-setting-section="theme">
      <div className="theme-choices" role="radiogroup" aria-label="Theme">
        {THEMES.map(({ id, label }) => <label key={id} className={`theme-choice${draft.theme === id ? " selected" : ""}`}>
          <input type="radio" name="settings-theme" value={id} checked={draft.theme === id} onChange={() => edit({ theme: id })} />
          <span className={`theme-preview theme-preview-${id} theme-preview-dark-${draft.darkIntensity}`} aria-hidden="true">
            <span className="theme-preview-half is-light"><span className="tp-side"><i /><i /><i /></span><span className="tp-main"><i /><i /><b /></span></span>
            <span className="theme-preview-half is-dark"><span className="tp-side"><i /><i /><i /></span><span className="tp-main"><i /><i /><b /></span></span>
          </span>
          <span className="theme-choice-label">{label}</span>
        </label>)}
      </div>
    </section>

    <Group label="Color and type" dataSection="color">
      <Row setting="accent" label="Accent color" help={accent.label}>
        <div className="accent-choices" role="radiogroup" aria-label="Accent color">
          {ACCENTS.map((item) => <label key={item.id} className={`accent-choice${draft.accentColor === item.id ? " selected" : ""}`} style={{ "--swatch": item.hex } as CSSProperties} data-tooltip={item.label}>
            <input type="radio" name="settings-accent" value={item.id} aria-label={item.label} checked={draft.accentColor === item.id} onChange={() => edit({ accentColor: item.id })} />
            <span className="accent-swatch"><Check size={10} strokeWidth={3.2} aria-hidden="true" /></span>
          </label>)}
        </div>
      </Row>
      <Row setting="dark-style" label={<span id="dark-style-label" className="setting-label">Dark style</span>} help="How deep the dark theme goes.">
        <Segmented ariaLabel="Dark style" value={draft.darkIntensity} options={DARK_INTENSITIES.map((value) => ({ value, label: DARK_NAMES[value] }))} onChange={(darkIntensity) => edit({ darkIntensity })} />
      </Row>
      <Row setting="font" label={<label htmlFor="ui-font">Font</label>} help="Code, diffs and the terminal keep a monospace face.">
        <SelectMenu id="ui-font" ariaLabel="Font" value={draft.uiFont} placeholder="System" options={FONT_OPTIONS} onChange={(value) => {
          const font = UI_FONTS.find((candidate) => candidate === value);
          if (font) edit({ uiFont: font });
        }} />
      </Row>
    </Group>

    <Group title="Display" dataSection="display">
      <Row setting="zoom" label="Interface zoom" help="The View menu and its shortcuts change it too.">
        <div className="stepper" role="group" aria-label="Interface zoom">
          <button type="button" aria-label="Zoom out" disabled={zoom <= ZOOM_LEVELS[0]} onClick={() => zoomBy(-1)}><Minus size={13} aria-hidden="true" /></button>
          <output aria-live="polite" aria-atomic="true">{Math.round(zoom * 100)}%</output>
          <button type="button" aria-label="Zoom in" disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]} onClick={() => zoomBy(1)}><Plus size={13} aria-hidden="true" /></button>
        </div>
        {zoom !== 1 ? <button type="button" className="text-btn" onClick={() => zoomBy(0)}>Reset</button> : null}
      </Row>
      <SwitchRow setting="motion" label="Reduce motion" help="Limit animation throughout Glitter. Your Mac’s own setting is always honored." checked={draft.reduceMotion} onChange={(reduceMotion) => edit({ reduceMotion })} />
    </Group>

    <Group title="Sidebar" dataSection="sidebar">
      <Row setting="density" label="Density" help="How much room each workspace and thread takes.">
        <Segmented ariaLabel="Sidebar density" value={draft.sidebarDensity} options={densities.map((value) => ({ value, label: DENSITY_NAMES[value] }))} onChange={(sidebarDensity) => edit({ sidebarDensity })} />
      </Row>
      {translucent ? <Row setting="translucency" label={<label htmlFor="sidebar-translucency">Translucency</label>} help={reducedTransparency ? "Off while Reduce transparency is on in System Settings." : "Let your desktop show through."}>
        <TranslucencySlider id="sidebar-translucency" value={draft.sidebarTranslucency} disabled={reducedTransparency} onPreview={(value) => applyTheme({ ...draft, sidebarTranslucency: value })} onCommit={(sidebarTranslucency) => edit({ sidebarTranslucency })} />
      </Row> : null}
      <SwitchRow setting="tint" label="Tint with accent color" help="A soft wash of your accent behind the sidebar." checked={draft.accentSidebar} onChange={(accentSidebar) => edit({ accentSidebar })} />
    </Group>

    <Group title="Thinking animation" dataSection="orb" footer="Shown while the agent works, in your accent color. Automatic uses Working, and Solving at the highest effort.">
      <OrbGallery value={draft.thinkingOrb ?? "auto"} onChange={(thinkingOrb) => edit({ thinkingOrb })} />
    </Group>
  </>;
}

/** Every thinking animation as a tile. Only the chosen one and the one under the pointer move. */
function OrbGallery({ value, onChange }: { value: ThinkingOrbStyle; onChange: (value: ThinkingOrbStyle) => void }) {
  const [hovered, setHovered] = useState<ThinkingOrbStyle | null>(null);
  return <div className="orb-gallery" role="radiogroup" aria-label="Thinking animation" data-setting="orb">
    {THINKING_ORBS.map((style) => {
      const state = style === "auto" ? "working" : style;
      return <label key={style} className={`orb-choice${value === style ? " selected" : ""}`} onMouseEnter={() => setHovered(style)} onMouseLeave={() => setHovered((current) => current === style ? null : current)}>
        <input type="radio" name="thinking-orb" value={style} checked={value === style} onChange={() => onChange(style)} />
        <span className="orb-stage"><Orb state={state} size={32} paused={value !== style && hovered !== style} aria-hidden="true" /></span>
        <span className="orb-name">{ORB_NAMES[style]}</span>
      </label>;
    })}
  </div>;
}

/**
 * The sidebar's translucency. Dragging repaints the window at once; the value
 * is saved when the gesture ends, so a drag is one write and not one per step.
 */
function TranslucencySlider({ id, value, disabled, onPreview, onCommit }: { id: string; value: number; disabled: boolean; onPreview: (value: number) => void; onCommit: (value: number) => void }) {
  const [live, setLive] = useState(value);
  const latest = useRef(value);
  useEffect(() => { latest.current = value; setLive(value); }, [value]);
  const commit = () => { if (latest.current !== value) onCommit(latest.current); };
  return <div className="slider-control">
    <input id={id} className="slider" type="range" min={0} max={100} step={1} value={live} disabled={disabled}
      aria-valuetext={live === 0 ? "Solid" : `${live}%`}
      style={{ "--fill": `${live}%` } as CSSProperties}
      onChange={(event) => { const next = Number(event.target.value); latest.current = next; setLive(next); onPreview(next); }}
      onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
    <output htmlFor={id}>{live === 0 ? "Solid" : `${live}%`}</output>
  </div>;
}
