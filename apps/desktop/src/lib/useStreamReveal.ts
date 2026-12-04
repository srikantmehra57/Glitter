import { useEffect, useRef, useState } from "react";
import { motionReduced } from "./presence";
import { FRESH_MS, freshFrom, revealStep } from "./streamText";

export type StreamReveal = {
  /** The text to draw this frame. */
  text: string;
  /** Characters before this are settled; words after it are still fading in. */
  fresh: number;
  /** Still writing: the stream is open or the reveal has not caught up. */
  writing: boolean;
};

/**
 * Reveal a streamed reply at a steady reading pace, one frame at a time (see
 * `lib/streamText.ts`). A reply that is already finished when it mounts — a
 * thread opened from history, a remount while scrolling — shows whole at once
 * and never animates. Reduced motion shows text as it arrives.
 */
export function useStreamReveal(text: string, streaming: boolean): StreamReveal {
  const reduced = motionReduced();
  // A reply mounted mid-stream starts from what is already there, unless that is only its first words.
  const [initial] = useState(() => (!streaming || reduced ? text.length : text.length > 160 ? text.length : 0));
  const shown = useRef(initial);
  const history = useRef<Array<{ at: number; length: number }>>([]);
  const base = useRef(initial);
  const [, setFrame] = useState(0);
  const latest = useRef({ text, streaming });
  latest.current = { text, streaming };
  const frame = useRef<number | null>(null);
  const last = useRef(0);

  useEffect(() => {
    if (reduced) {
      shown.current = text.length;
      return;
    }
    if (frame.current != null) return;
    const settled = () => shown.current >= latest.current.text.length && !history.current.length;
    if (settled() && !latest.current.streaming) return;
    last.current = performance.now();
    const tick = (now: number) => {
      const { text: target, streaming: open } = latest.current;
      const before = shown.current;
      shown.current = Math.min(revealStep(target, Math.min(before, target.length), now - last.current, !open), target.length);
      last.current = now;
      if (shown.current !== before) history.current.push({ at: now, length: shown.current });
      // Keep only the frames still inside the fade window; older ones fold into the base.
      while (history.current.length && now - history.current[0].at >= FRESH_MS) base.current = history.current.shift()!.length;
      setFrame((count) => count + 1);
      if (shown.current >= target.length && !history.current.length && !open) {
        frame.current = null;
        return;
      }
      if (shown.current >= target.length && !history.current.length && open) {
        // Caught up and settled: idle until more text arrives.
        frame.current = null;
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }, [text, streaming, reduced]);

  // Cleared, not just cancelled: a remount (StrictMode, a virtual list) must be able to start the loop again.
  useEffect(() => () => {
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  if (reduced) return { text, fresh: text.length, writing: streaming };
  const length = Math.min(shown.current, text.length);
  const fresh = Math.min(length, freshFrom(history.current, typeof performance !== "undefined" ? performance.now() : Date.now(), base.current));
  return { text: text.slice(0, length), fresh, writing: streaming || length < text.length };
}
