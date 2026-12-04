/**
 * How a streamed reply is shown while it is being written.
 *
 * Providers send text in uneven bursts: nothing for 200ms, then forty
 * characters at once. Drawn as it arrives, a reply lurches forward a line at a
 * time and its half-written markdown (`**bold`, an unclosed code fence, the
 * first row of a table) flips between shapes, which shakes the whole thread.
 *
 * This module decides what to draw instead: a reveal that moves at a steady,
 * reading pace and catches up smoothly when the stream runs ahead
 * (`revealStep`), whole words at a time, and a version of the partial markdown
 * that already has the shape it will end with (`stableMarkdown`).
 *
 * Pure: no React, no timers. `useStreamReveal` drives it once per frame.
 */

/** The slowest the reveal moves while text is waiting, in characters a second. */
export const MIN_CPS = 55;
/** While streaming, the reveal aims to clear its backlog within this long. */
export const CATCH_UP_MS = 420;
/** After the stream ends, the rest drains on this time constant, never slower than FINISH_CPS. */
export const FINISH_MS = 200;
export const FINISH_CPS = 320;
/** A word stays "fresh" (still fading in) this long after it is revealed. */
export const FRESH_MS = 520;
/** A word longer than this is revealed as it arrives, without waiting on a boundary. */
const MAX_WORD = 24;

/**
 * The next revealed length, given how much is shown, how much has arrived, the
 * time since the last frame and whether the stream has finished. It never goes
 * backwards, never passes the text, and ends on a word boundary when one is
 * near so a word appears whole rather than letter by letter.
 */
export function revealStep(text: string, shown: number, elapsedMs: number, done: boolean): number {
  const target = text.length;
  if (shown >= target) return target;
  const backlog = target - shown;
  const window = done ? FINISH_MS : CATCH_UP_MS;
  // The pace eases out as the backlog shrinks: fast when far behind, a calm reading pace when close.
  const cps = Math.max(done ? FINISH_CPS : MIN_CPS, (backlog * 1000) / window);
  const step = Math.max(1, Math.round((cps * Math.max(0, Math.min(elapsedMs, 100))) / 1000));
  let next = Math.min(target, shown + step);
  const inWord = (at: number) => at > 0 && at < text.length && !/\s/.test(text[at - 1]) && !/\s/.test(text[at]);
  if (inWord(next)) {
    // Finish the word in progress so it fades in whole.
    const rest = text.slice(next, next + MAX_WORD + 1);
    const end = rest.search(/\s/);
    if (end >= 0) next += end;
    else if (next + rest.length >= target) next = target;
  }
  if (!done && next === target && inWord(next - 1) && !/\s$/.test(text)) {
    // The last word may still be arriving: hold it back until it is whole.
    const start = text.slice(0, next).search(/\S+$/);
    if (start >= 0 && target - start <= MAX_WORD) next = Math.max(shown, start);
  }
  return Math.min(target, next);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A line that is nothing yet but the start of a block: a heading's hashes, a bullet, a quote mark or a list number. */
const BARE_MARKER = /^ {0,3}(#{1,6}|[-*+]|>|\d{1,9}[.)])\s*$/;
const TABLE_ROW = /^ {0,3}\|/;
const TABLE_RULE = /^ {0,3}\|?\s*:?-{3,}/;

/**
 * Partial markdown as it will look once finished, so the layout does not flip
 * as the rest arrives:
 *
 * - an open code fence is closed, so code renders as code from its first line;
 * - a line holding only a block marker (`##`, `-`, `1.`) is held back until it
 *   has words;
 * - a table shows complete rows only, and appears once its rule line is in;
 * - an unclosed `**` or inline code span in the last paragraph is closed.
 *
 * Only the tail changes: everything before the last line keeps its offsets, so
 * the reveal's word positions stay valid.
 */
export function stableMarkdown(text: string): string {
  const lines = text.split("\n");
  let open: string | null = null;
  for (const line of lines.slice(0, -1)) {
    const fence = FENCE.exec(line)?.[1];
    if (!fence) continue;
    if (!open) open = fence;
    else if (fence[0] === open[0] && fence.length >= open.length) open = null;
  }
  const last = lines[lines.length - 1] ?? "";
  if (open) {
    // Inside a fence: the last line is code. A half-typed closing fence is held back.
    const tail = /^ {0,3}[`~]{1,}$/.test(last) && last.trim()[0] === open[0] ? "" : last;
    return `${[...lines.slice(0, -1), tail].join("\n")}\n${open}`;
  }
  if (FENCE.test(last)) {
    // A fence just opening: show it as an empty block of code.
    const fence = FENCE.exec(last)![1];
    return `${text}\n${fence}`;
  }
  let body = lines.slice(0, -1);
  let tail = last;
  if (BARE_MARKER.test(tail)) tail = "";
  if (TABLE_ROW.test(tail)) tail = "";
  // A table's header row stays back until its own rule line has arrived. Only
  // the trailing run of rows is considered: an earlier, complete table must not
  // make a new one look ruled.
  if (body.length && TABLE_ROW.test(body[body.length - 1])) {
    let start = body.length;
    while (start > 0 && TABLE_ROW.test(body[start - 1])) start -= 1;
    const ruled = body.slice(start + 1).some((line) => TABLE_RULE.test(line));
    if (!ruled) {
      body = body.slice(0, start);
      tail = "";
    }
  }
  let result = [...body, tail].join("\n");
  // Close emphasis and inline code still open in the last paragraph.
  const paragraph = result.slice(result.lastIndexOf("\n\n") + 1);
  const ticks = (paragraph.match(/`/g) ?? []).length;
  if (ticks % 2 === 1) {
    result += "`";
  } else {
    const strong = (paragraph.replace(/`[^`]*`/g, "").match(/\*\*/g) ?? []).length;
    if (strong % 2 === 1) result = result.replace(/\*\*\s*$/, "") + (/\*\*\s*$/.test(result) ? "" : "**");
  }
  return result;
}

/**
 * The revealed length a moment ago: words past it are still fading in. `history`
 * holds the length revealed at each frame, oldest first; `base` is the length
 * already settled before the oldest entry kept.
 */
export function freshFrom(history: Array<{ at: number; length: number }>, now: number, base = 0): number {
  let from = base;
  for (const entry of history) {
    if (now - entry.at >= FRESH_MS) from = entry.length;
    else break;
  }
  return from;
}
