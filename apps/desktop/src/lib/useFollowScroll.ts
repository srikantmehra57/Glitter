import { useCallback, useEffect, useRef, useState } from "react";
import { motionReduced } from "./presence";

const SHOW_LATEST_GAP = 80;
const REENGAGE_GAP = 24;
/** Exponential smoothing time constant (~20% per 60Hz frame, refresh-rate independent). */
const GLIDE_TAU_MS = 75;
/** Jumps larger than two viewports land at once instead of scrolling across pages. */
const SNAP_GAP_VIEWPORTS = 2;
const MAX_SAVED_POSITIONS = 30;

function canInnerScrollUp(target: EventTarget | null, container: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== container) {
    if (el.scrollTop > 0) {
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return true;
    }
    el = el.parentElement;
  }
  return false;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function canScrollUp(node: HTMLDivElement): boolean {
  return node.scrollTop > 0 && node.scrollHeight > node.clientHeight + 2;
}

export interface FollowScrollOptions {
  /** Current thread id, used to remember each thread's scroll position. */
  sessionId?: string;
  /** True when the scrollable transcript element is mounted. */
  active: boolean;
  /** Changes when the user sends a new message in the current thread, re-engaging follow. */
  turnSignal?: string;
  /** Structural transcript changes that should nudge follow if ResizeObserver hasn't fired yet. */
  contentSignal?: string;
}

/**
 * Keeps a streaming transcript smoothly pinned to its latest output without
 * fighting user scroll gestures or losing lock during layout/collapse shifts.
 */
export function useFollowScroll({ sessionId, active, turnSignal, contentSignal }: FollowScrollOptions) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const jumpButton = useRef<HTMLButtonElement>(null);

  const following = useRef(true);
  const positions = useRef(new Map<string, { top: number; follow: boolean }>());
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const glide = useRef<number | null>(null);
  const glideLastTime = useRef<number | null>(null);
  const virtualTop = useRef<number | null>(null);
  const glidedTo = useRef<number | null>(null);
  const lastScrollTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const pointerActive = useRef(false);
  const touchY = useRef<number | null>(null);

  const [showLatest, setShowLatest] = useState(false);

  const savePosition = useCallback((node: HTMLDivElement) => {
    const id = sessionIdRef.current;
    if (id) positions.current.set(id, { top: node.scrollTop, follow: following.current });
  }, []);

  const stopGlide = useCallback(() => {
    if (glide.current != null) {
      cancelAnimationFrame(glide.current);
      glide.current = null;
    }
    glideLastTime.current = null;
    virtualTop.current = null;
  }, []);

  const snapToBottom = useCallback((node: HTMLDivElement, rawHeight = false) => {
    stopGlide();
    node.scrollTop = rawHeight ? node.scrollHeight : Math.max(0, node.scrollHeight - node.clientHeight);
    glidedTo.current = node.scrollTop;
    lastScrollTop.current = node.scrollTop;
    lastScrollHeight.current = node.scrollHeight;
    savePosition(node);
  }, [savePosition, stopGlide]);

  const glideToBottom = useCallback((node: HTMLDivElement) => {
    if (!following.current) return;
    if (node.clientHeight <= 0 && node.scrollHeight <= 0) return;
    const initialTarget = Math.max(0, node.scrollHeight - node.clientHeight);
    const initialGap = initialTarget - node.scrollTop;
    if (initialGap <= 0.5) {
      if (initialGap > 0.01) {
        node.scrollTop = initialTarget;
        glidedTo.current = node.scrollTop;
        lastScrollTop.current = node.scrollTop;
        lastScrollHeight.current = node.scrollHeight;
      }
      return;
    }
    if (motionReduced() || node.clientHeight <= 0 || initialGap > node.clientHeight * SNAP_GAP_VIEWPORTS) {
      snapToBottom(node);
      return;
    }
    if (glide.current != null) return;
    virtualTop.current = node.scrollTop;
    glideLastTime.current = null;
    const step = (now: number) => {
      if (!following.current || !node.isConnected) {
        stopGlide();
        return;
      }
      const target = Math.max(0, node.scrollHeight - node.clientHeight);
      const actualGap = target - node.scrollTop;
      if (actualGap <= 0.5) {
        if (actualGap > 0.01) {
          node.scrollTop = target;
          glidedTo.current = node.scrollTop;
          lastScrollTop.current = node.scrollTop;
          lastScrollHeight.current = node.scrollHeight;
        }
        stopGlide();
        return;
      }
      if (motionReduced() || node.clientHeight <= 0 || actualGap > node.clientHeight * SNAP_GAP_VIEWPORTS) {
        snapToBottom(node);
        return;
      }
      const ts = Number.isFinite(now) ? now : performance.now();
      const dt = glideLastTime.current == null ? 16.67 : Math.max(1, Math.min(ts - glideLastTime.current, 250));
      glideLastTime.current = ts;
      const current = virtualTop.current != null && Math.abs(node.scrollTop - virtualTop.current) <= 2
        ? virtualTop.current
        : node.scrollTop;
      const remaining = target - current;
      const alpha = 1 - Math.exp(-dt / GLIDE_TAU_MS);
      const next = Math.min(target, current + Math.max(0.25, remaining * alpha));
      virtualTop.current = next;
      node.scrollTop = next;
      glidedTo.current = node.scrollTop;
      lastScrollTop.current = node.scrollTop;
      lastScrollHeight.current = node.scrollHeight;
      savePosition(node);
      if (target - next <= 0.5) {
        node.scrollTop = target;
        glidedTo.current = node.scrollTop;
        lastScrollTop.current = node.scrollTop;
        lastScrollHeight.current = node.scrollHeight;
        savePosition(node);
        stopGlide();
        return;
      }
      glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  }, [savePosition, snapToBottom, stopGlide]);

  const pauseFollowing = useCallback(() => {
    following.current = false;
    stopGlide();
    glidedTo.current = null;
    const node = scroller.current;
    if (node) {
      lastScrollTop.current = node.scrollTop;
      lastScrollHeight.current = node.scrollHeight;
      const gap = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
      if (gap > SHOW_LATEST_GAP) setShowLatest(true);
      savePosition(node);
    }
  }, [savePosition, stopGlide]);

  const jump = useCallback(() => {
    following.current = true;
    setShowLatest(false);
    const node = scroller.current;
    if (node) {
      snapToBottom(node, true);
      node.focus({ preventScroll: true });
    }
  }, [snapToBottom]);

  // Clear any in-flight glide on unmount (StrictMode-safe: resets glide.current = null).
  useEffect(() => stopGlide, [stopGlide]);

  // Clear pointerActive if released outside the scroller.
  useEffect(() => {
    const release = () => { pointerActive.current = false; };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);

  // If the Jump to latest button held focus while disappearing (e.g. user scrolled down),
  // move focus cleanly to the scroller rather than dropping it onto <body>.
  useEffect(() => {
    if (!showLatest && jumpButton.current && document.activeElement === jumpButton.current) {
      scroller.current?.focus({ preventScroll: true });
    }
  }, [showLatest]);

  // Restore scroll position on thread switch / transcript mount and observe all growth.
  useEffect(() => {
    stopGlide();
    const saved = sessionId ? positions.current.get(sessionId) : undefined;
    following.current = saved?.follow ?? true;
    setShowLatest(!following.current);
    if (positions.current.size > MAX_SAVED_POSITIONS) {
      const oldest = Array.from(positions.current.keys()).slice(0, positions.current.size - MAX_SAVED_POSITIONS);
      for (const key of oldest) positions.current.delete(key);
    }
    if (!active) return;
    const node = scroller.current;
    const inner = content.current;
    if (!node || !inner) return;
    if (following.current) {
      snapToBottom(node);
    } else {
      node.scrollTop = saved?.top ?? 0;
      glidedTo.current = node.scrollTop;
      lastScrollTop.current = node.scrollTop;
      lastScrollHeight.current = node.scrollHeight;
      setShowLatest(node.scrollHeight - node.scrollTop - node.clientHeight > SHOW_LATEST_GAP);
    }
    const follow = () => {
      if (node.clientHeight === 0 && node.scrollHeight === 0) return;
      if (following.current) {
        setShowLatest(false);
        glideToBottom(node);
      } else {
        setShowLatest(node.scrollHeight - node.scrollTop - node.clientHeight > SHOW_LATEST_GAP);
      }
    };
    const observer = new ResizeObserver(follow);
    observer.observe(inner);
    observer.observe(node);
    return () => {
      observer.disconnect();
      stopGlide();
    };
  }, [sessionId, active, glideToBottom, snapToBottom, stopGlide]);

  // Re-engage following smoothly whenever the user sends a new message in the open thread.
  const lastTurn = useRef<{ sessionId?: string; active: boolean; signal?: string }>({ sessionId, active, signal: turnSignal });
  useEffect(() => {
    const prev = lastTurn.current;
    lastTurn.current = { sessionId, active, signal: turnSignal };
    if (!active || !prev.active || !sessionId || prev.sessionId !== sessionId || !turnSignal || prev.signal === turnSignal) return;
    following.current = true;
    setShowLatest(false);
    const node = scroller.current;
    if (node) glideToBottom(node);
  }, [active, sessionId, turnSignal, glideToBottom]);

  // Nudge follow on structural transcript updates in case height changes without a ResizeObserver tick.
  useEffect(() => {
    if (!active || !following.current) return;
    const node = scroller.current;
    if (node) glideToBottom(node);
  }, [active, contentSignal, glideToBottom]);

  const onScroll = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    if (node.clientHeight === 0 && node.scrollHeight === 0) return;
    const top = node.scrollTop;
    const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
    const gap = Math.max(0, maxTop - top);
    const prevTop = lastScrollTop.current;
    const prevHeight = lastScrollHeight.current;
    const ours = glidedTo.current != null && Math.abs(top - glidedTo.current) <= 2;

    if (following.current) {
      if (ours || gap <= 2) {
        glidedTo.current = top;
        setShowLatest(false);
        if (gap > 0.5 && glide.current == null) glideToBottom(node);
      } else if (Math.abs(top - prevTop) <= 1) {
        // Layout/content growth fired a scroll event without scrollTop moving.
        setShowLatest(false);
        glideToBottom(node);
      } else if (top > prevTop && (glide.current != null || gap < SHOW_LATEST_GAP)) {
        // Moving downward toward the bottom while gliding or already near the bottom.
        setShowLatest(false);
        glideToBottom(node);
      } else if (!pointerActive.current && top < prevTop && (glide.current != null || node.scrollHeight !== prevHeight)) {
        // Layout collapse clamped scrollTop downward (e.g. live status closing as reply grows)
        // with no user pointer/wheel/key gesture: keep following and glide smoothly.
        setShowLatest(false);
        glideToBottom(node);
      } else if (pointerActive.current && top < prevTop - 1) {
        // User dragged the scrollbar thumb or drag-selected upward.
        following.current = false;
        stopGlide();
        glidedTo.current = null;
        setShowLatest(gap > SHOW_LATEST_GAP);
      } else if (gap >= SHOW_LATEST_GAP) {
        // Programmatic/external jump away from bottom.
        following.current = false;
        stopGlide();
        glidedTo.current = null;
        setShowLatest(true);
      } else {
        setShowLatest(false);
        glideToBottom(node);
      }
    } else {
      const movedDown = top > prevTop + 0.5;
      if (maxTop <= 2 || (movedDown && gap <= REENGAGE_GAP)) {
        following.current = true;
        setShowLatest(false);
        if (gap > 0.5) glideToBottom(node);
      } else {
        setShowLatest(gap > SHOW_LATEST_GAP);
      }
    }

    lastScrollTop.current = top;
    lastScrollHeight.current = node.scrollHeight;
    savePosition(node);
  }, [glideToBottom, savePosition, stopGlide]);

  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const node = scroller.current;
    if (!node) return;
    // Ignore horizontal-dominant trackpad swipes (e.g. scrolling wide code blocks or tables).
    if (event.deltaY < 0 && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
      if (canScrollUp(node) && !canInnerScrollUp(event.target, node)) pauseFollowing();
    }
  }, [pauseFollowing]);

  const onPointerDown = useCallback(() => {
    pointerActive.current = true;
  }, []);

  const onTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    touchY.current = event.touches[0]?.clientY ?? null;
  }, []);

  const onTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const node = scroller.current;
    const y = event.touches[0]?.clientY;
    if (!node || y == null) return;
    if (touchY.current != null && y - touchY.current > 2) {
      if (canScrollUp(node) && !canInnerScrollUp(event.target, node)) pauseFollowing();
    }
    touchY.current = y;
  }, [pauseFollowing]);

  const onTouchEnd = useCallback(() => {
    touchY.current = null;
  }, []);

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target)) return;
    const node = scroller.current;
    if (!node) return;
    if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home" || (event.key === " " && event.shiftKey)) {
      if (canScrollUp(node)) pauseFollowing();
    } else if (event.key === "End") {
      following.current = true;
      setShowLatest(false);
      glideToBottom(node);
    }
  }, [glideToBottom, pauseFollowing]);

  return {
    scroller,
    content,
    jumpButton,
    showLatest,
    jump,
    pauseFollowing,
    scrollerProps: {
      onScroll,
      onWheel,
      onPointerDown,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onKeyDown,
    },
  };
}
