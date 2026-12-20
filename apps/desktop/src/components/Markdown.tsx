import { isValidElement, memo, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, WrapText } from "lucide-react";
import { openUrl } from "../lib/bridge";
import { relativeToWorkspace } from "../lib/agent";
import { indexedPath } from "../lib/fileTree";
import { copyText } from "../lib/format";
import { activeWorkspace, useAppStore } from "../lib/store";
import { splitMarkdownBlocks } from "../lib/markdownBlocks";
import { SyntaxCode } from "./SyntaxCode";
import { MemoMermaidBlock as MermaidBlock } from "./MermaidBlock";

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current != null) window.clearTimeout(timer.current); }, []);
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
  if (!code) return <pre>{children}</pre>;
  const lang = /language-(\S+)/.exec(code.className ?? "")?.[1];
  const text = textOf(code.children);
  // A fenced diagram renders as SVG. While a reply is still streaming the
  // fence is open and react-markdown emits a plain <pre> (no code element),
  // so this branch only runs for closed fences — the source fallback inside
  // MermaidBlock covers a half-written diagram up to the debounce.
  if (lang?.toLowerCase() === "mermaid" && text.trim()) {
    return <MermaidBlock source={text} />;
  }
  const clean = text.replace(/\n$/, "");
  const lines = clean ? clean.split("\n").length : 0;
  const copy = () => {
    void copyText(clean).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className={`codeblock${wrapped ? " wrapped" : ""}`}>
      <div className="codeblock-head">
        <span className="codeblock-lang">{lang ?? "code"}</span>
        {lines >= 4 ? <span className="codeblock-lines">{lines} lines</span> : null}
        <div className="codeblock-actions">
          <button
            type="button"
            className="codeblock-btn"
            aria-label={wrapped ? "Disable word wrap" : "Wrap lines"}
            aria-pressed={wrapped}
            title={wrapped ? "Disable word wrap" : "Wrap lines"}
            onClick={() => setWrapped((state) => !state)}
          >
            <WrapText size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`codeblock-copy${copied ? " copied" : ""}`}
            aria-label={copied ? "Copied to clipboard" : "Copy code"}
            onClick={copy}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <pre><code className={code.className}><SyntaxCode text={text} language={lang} /></code></pre>
    </div>
  );
}

/**
 * Inline code. When it names a file in the workspace index it opens that file
 * in the viewer; anything else renders as plain code. Fenced blocks never come
 * through here: `CodeBlock` renders its own element.
 */
function InlineCode({ className, children }: { className?: string; children?: ReactNode }) {
  const text = textOf(children);
  const path = useAppStore((state) => {
    const workspace = activeWorkspace(state);
    return workspace && state.fileIndex?.workspaceId === workspace.id ? indexedPath(text, state.fileIndex.paths, (raw) => relativeToWorkspace(raw, workspace.path)) : null;
  });
  const openFile = useAppStore((state) => state.openFile);
  if (!path) return <code className={className}>{children}</code>;
  return <button type="button" className="code-link" title={`Open ${path}`} onClick={() => void openFile(path)}><code className={className}>{children}</code></button>;
}

const REMARK_PLUGINS = [remarkGfm];

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start: { offset?: number } };
};

/**
 * While a reply is written, every word of the block being written is its own
 * span, and a word revealed in the last moment carries `fresh-word`, which fades
 * it in from the left. Every word gets a span — not only the fresh ones — so the
 * spans keep their places as words settle and React never hands one word's
 * half-finished fade to another. Code blocks are left whole; inline code fades
 * as one word.
 */
function freshWords(node: HastNode, from: number) {
  if (!node.children) return;
  const children: HastNode[] = [];
  for (const child of node.children) {
    const offset = child.position?.start.offset;
    if (child.type === "element" && child.tagName === "pre") {
      children.push(child);
    } else if (child.type === "element" && child.tagName === "code") {
      if (offset != null && offset >= from) {
        const existing = child.properties?.className;
        child.properties = { ...child.properties, className: [...(Array.isArray(existing) ? existing : existing ? [existing] : []), "fresh-word"] };
      }
      children.push(child);
    } else if (child.type === "text" && offset != null && child.value && /\S/.test(child.value)) {
      let at = offset;
      for (const part of child.value.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) children.push({ type: "text", value: part });
        else children.push({ type: "element", tagName: "span", properties: at >= from ? { className: ["fresh-word"] } : {}, children: [{ type: "text", value: part }] });
        at += part.length;
      }
    } else {
      freshWords(child, from);
      children.push(child);
    }
  }
  node.children = children;
}

function rehypeFreshWords(options: { from: number }) {
  return (tree: HastNode) => freshWords(tree, options.from);
}

const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      rel="noopener noreferrer"
      onClick={(event) => {
        event.preventDefault();
        if (href) void openUrl(href).catch(() => {});
      }}
    >
      {children}
    </a>
  ),
  pre: CodeBlock,
  code: InlineCode,
  table: ({ children }) => <div className="table-wrap" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
};

/**
 * One top-level block, parsed and rendered on its own; unchanged blocks are
 * skipped outright. `fresh` is set only while some of the block's words are
 * still fading in (an offset into `source`).
 */
function MarkdownBlockView({ source, fresh }: { source: string; fresh?: number }) {
  const rehype = useMemo(() => fresh == null ? undefined : [[rehypeFreshWords, { from: fresh }] as [typeof rehypeFreshWords, { from: number }]], [fresh]);
  if (!rehype) return settledBlock(source);
  return <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehype} components={COMPONENTS}>{source}</ReactMarkdown>;
}

/**
 * Settled blocks, rendered once per source text. A transcript remounts its
 * messages whenever a thread is reopened or a turn scrolls back into view, and
 * react-markdown parses on every mount: the parse was most of that cost. Its
 * `Markdown` is a pure function of its options (no hooks), so the element tree
 * it returns is reused as is. A block still fading in carries its own rehype
 * pass and is never cached. Least recently used blocks go first.
 */
const SETTLED_BLOCKS = new Map<string, ReactElement>();
const SETTLED_BLOCK_LIMIT = 800;

function settledBlock(source: string): ReactElement {
  const cached = SETTLED_BLOCKS.get(source);
  if (cached) {
    SETTLED_BLOCKS.delete(source);
    SETTLED_BLOCKS.set(source, cached);
    return cached;
  }
  const rendered = ReactMarkdown({ children: source, remarkPlugins: REMARK_PLUGINS, components: COMPONENTS });
  SETTLED_BLOCKS.set(source, rendered);
  if (SETTLED_BLOCKS.size > SETTLED_BLOCK_LIMIT) SETTLED_BLOCKS.delete(SETTLED_BLOCKS.keys().next().value as string);
  return rendered;
}

const MarkdownBlock = memo(MarkdownBlockView);

/**
 * A streamed reply is re-rendered on every frame. `fresh` (an offset into the
 * text) marks where words still fading in begin; see `useStreamReveal`. Cut into blocks (see
 * `splitMarkdownBlocks`), only the block being written changes — the rest of the
 * reply is not parsed or rendered again.
 */
function MarkdownView({ children, fresh }: { children: string; fresh?: number }) {
  const blocks = useMemo(() => splitMarkdownBlocks(children), [children]);
  let start = 0;
  return (
    <div className="prose">
      {blocks.map((block, index) => {
        const at = start;
        start += block.length;
        // Only a block with words past `fresh` re-renders; settled blocks keep their memo.
        const from = fresh != null && at + block.length > fresh ? Math.max(0, fresh - at) : undefined;
        return <MarkdownBlock key={index} source={block} fresh={from} />;
      })}
    </div>
  );
}

export const Markdown = memo(MarkdownView);
