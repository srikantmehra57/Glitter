import { useEffect, useRef } from "react";
import { ThinkingOrb, type ThinkingOrbProps } from "thinking-orbs";
import { motionReduced } from "../lib/presence";
import { useAppStore } from "../lib/store";

/** Any CSS color → [r, g, b], via a 1×1 canvas so every syntax the browser knows works. */
function toRgb(color: string): [number, number, number] {
  const probe = document.createElement("canvas").getContext("2d");
  if (!probe) return [227, 227, 227];
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/**
 * ThinkingOrb drawn in the theme accent. The orb only paints grey dots on its canvas and
 * offers no color option, and the macOS web view ignores SVG filters on canvas while blend
 * modes depend on what sits behind the orb. So a second canvas mirrors each frame and
 * repaints its dots in the accent color.
 */
export function Orb({ className, ...props }: ThinkingOrbProps) {
  const reduceMotion = useAppStore((state) => state.reduceMotion);
  const wrap = useRef<HTMLSpanElement>(null);
  const tint = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const host = wrap.current;
    const out = tint.current;
    const ctx = out?.getContext("2d", { willReadFrequently: true });
    if (!host || !out || !ctx) return;
    let frame = 0;
    let color = "";
    // The library freezes its source for reduced motion. Copy that frame once,
    // so the tinted orb stays visible without keeping a repaint loop alive.
    const motion = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let checked = 0;
    let parsed = { key: "", rgb: [227, 227, 227] as [number, number, number] };
    let source: HTMLCanvasElement | null = null;
    // The tint loop re-reads and rewrites every pixel each frame — on the
    // main thread with WebKit canvas, that is real frame budget. Pause it
    // while the orb is covered by Settings (`data-settings="open"` on html,
    // the same signal that fades the app away) and throttle it when it is
    // merely offscreen: a hidden orb has no pixels to spend on.
    let covered = document.documentElement.dataset.settings === "open";
    let visible = true;
    const draw = (now: number) => {
      if (!motionReduced() && !props.paused) frame = requestAnimationFrame(draw);
      // Nothing to repaint for a hidden window, a covered orb, or one
      // scrolled out of view — the source canvas is looked up once rather
      // than queried from the DOM on every frame.
      if (document.hidden || covered || !visible) return;
      if (!source || !source.isConnected) source = host.querySelector<HTMLCanvasElement>("canvas:not(.orb-tint)");
      if (!source || !source.width || !source.height) return;
      // Accent and theme can change at any time; re-read the token a couple of times a second.
      if (!color || now - checked > 400) { color = getComputedStyle(host).getPropertyValue("--accent-text").trim() || "#E3E3E3"; checked = now; }
      if (out.width !== source.width || out.height !== source.height) { out.width = source.width; out.height = source.height; }
      out.style.width = `${source.clientWidth}px`;
      out.style.height = `${source.clientHeight}px`;
      if (color !== parsed.key) parsed = { key: color, rgb: toRgb(color) };
      ctx.clearRect(0, 0, out.width, out.height);
      ctx.drawImage(source, 0, 0);
      // Recolor per pixel (WebKit's canvas composite modes proved unreliable here). A dot's
      // strength is its alpha; if the canvas ever paints a backdrop, use distance from it instead.
      const image = ctx.getImageData(0, 0, out.width, out.height);
      const px = image.data;
      const [br, bg, bb, ba] = [px[0], px[1], px[2], px[3]];
      const opaque = ba > 16;
      const range = opaque ? Math.max(br, 255 - br, bg, 255 - bg, bb, 255 - bb) || 255 : 255;
      const [r, g, b] = parsed.rgb;
      for (let i = 0; i < px.length; i += 4) {
        const weight = opaque
          ? Math.max(Math.abs(px[i] - br), Math.abs(px[i + 1] - bg), Math.abs(px[i + 2] - bb)) / range
          : px[i + 3] / 255;
        px[i] = r; px[i + 1] = g; px[i + 2] = b;
        px[i + 3] = Math.min(255, Math.round(weight * 255));
      }
      ctx.putImageData(image, 0, 0);
    };
    const refresh = () => {
      cancelAnimationFrame(frame);
      color = "";
      frame = requestAnimationFrame(draw);
    };
    const theme = new MutationObserver(refresh);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-accent", "data-settings", "data-motion", "class"] });
    motion?.addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Offscreen orbs throttle instead of stopping (their animation state
    // must stay warm for the moment they scroll back), and a covered orb
    // stops repainting entirely until Settings closes.
    covered = document.documentElement.dataset.settings === "open";
    const io = typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => { visible = entries[0]?.isIntersecting ?? true; }, { threshold: 0 })
      : null;
    io?.observe(host);
    const rootObserver = new MutationObserver(() => {
      covered = document.documentElement.dataset.settings === "open";
      if (!covered) refresh();
    });
    rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-settings"] });
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      io?.disconnect();
      rootObserver.disconnect();
      theme.disconnect();
      motion?.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [props.state, props.size, props.paused, props.theme, props.speed]);
  return (
    <span ref={wrap} className={`accent-orb ${className ?? ""}`}>
      <ThinkingOrb {...props} paused={props.paused || reduceMotion} />
      <canvas ref={tint} className="orb-tint" aria-hidden="true" />
    </span>
  );
}
