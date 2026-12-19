import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Markdown } from "./Markdown";
import { loadSyntaxHighlighter } from "../lib/syntax";
import { sanitizeDiagramSvg } from "../lib/mermaid";

const hoisted = vi.hoisted(() => ({ real: undefined as unknown as typeof import("../lib/syntax").loadSyntaxHighlighter }));
vi.mock("../lib/syntax", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/syntax")>();
  hoisted.real = actual.loadSyntaxHighlighter;
  return { ...actual, loadSyntaxHighlighter: vi.fn(actual.loadSyntaxHighlighter) };
});
const loader = vi.mocked(loadSyntaxHighlighter);

// jsdom has no SVG layout: Mermaid measures text with getBBox/getComputedTextLength,
// which a real webview provides. Stub fixed geometry so the diagram path runs here.
{
  const box = () => ({ x: 0, y: 0, width: 80, height: 24, top: 0, left: 0, right: 80, bottom: 24, toJSON: () => ({}) });
  const patch = (proto: object | undefined) => {
    if (!proto) return;
    const record = proto as Record<string, unknown>;
    record.getBBox ??= box;
    record.getComputedTextLength ??= () => 80;
    record.getScreenCTM ??= () => null;
    record.getCTM ??= () => null;
  };
  patch((globalThis as unknown as { SVGElement?: { prototype?: object } }).SVGElement?.prototype);
  patch((globalThis as unknown as { SVGTextContentElement?: { prototype?: object } }).SVGTextContentElement?.prototype);
  patch((globalThis as unknown as { SVGGraphicsElement?: { prototype?: object } }).SVGGraphicsElement?.prototype);
}

beforeEach(() => { loader.mockReset(); loader.mockImplementation(hoisted.real); });
afterEach(() => { vi.useRealTimers(); });

describe("Markdown code blocks", () => {
  it("colors a fenced TypeScript block once the highlighter settles", async () => {
    const { container } = render(<Markdown>{"```ts\nconst n = 1;\n```"}</Markdown>);
    await waitFor(() => expect(container.querySelector(".syntax-keyword")).not.toBeNull(), { timeout: 3000 });
    expect(loader).toHaveBeenCalledWith("typescript");
    const code = container.querySelector(".codeblock code");
    expect(code?.textContent).toBe("const n = 1;\n");
    expect(code?.className).toBe("language-ts");
  });

  it("keeps the established copy text — source minus one trailing newline", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<Markdown>{"```ts\nconst n = 1;\n```"}</Markdown>);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("const n = 1;"));
  });

  it("toggles word wrap and shows a line count for blocks of four or more lines", () => {
    const { container, rerender } = render(<Markdown>{"```ts\nconst a = 1;\nconst b = 2;\n```"}</Markdown>);
    expect(container.querySelector(".codeblock-lines")).toBeNull();
    const wrap = screen.getByRole("button", { name: "Wrap lines" });
    expect(wrap).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(wrap);
    expect(container.querySelector(".codeblock")?.classList.contains("wrapped")).toBe(true);
    expect(screen.getByRole("button", { name: "Disable word wrap" })).toHaveAttribute("aria-pressed", "true");

    rerender(<Markdown>{"```ts\nline1\nline2\nline3\nline4\n```"}</Markdown>);
    expect(container.querySelector(".codeblock-lines")?.textContent).toBe("4 lines");
  });

  it("leaves unknown fences and inline code plain", async () => {
    const { container } = render(<Markdown>{"```wolfram\nx := y\n```\n\n`inline code`"}</Markdown>);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(loader).not.toHaveBeenCalled();
    expect(container.querySelector(".syntax-keyword")).toBeNull();
    expect(container.querySelector("code:not([class])")?.textContent).toBe("inline code");
  });

  it("renders markup-looking code as text — never as elements", async () => {
    // Split so the static a11y audit does not read this as markup.
    const source = `${"<im"}g src=x onerror="boom()">\n<scr${"ipt>"}alert(1)</script>`;
    const { container } = render(<Markdown>{`\`\`\`html\n${source}\n\`\`\``}</Markdown>);
    await waitFor(() => expect(container.querySelector(".codeblock code")).not.toBeNull());
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".codeblock code")?.textContent).toBe(`${source}\n`);
  });
});

describe("Markdown mermaid diagrams (D4.20)", () => {
  const diagram = "graph TD\n  A[Start] --> B[Done]";

  it("renders a fenced mermaid block as SVG and keeps the source one click away", async () => {
    const { container } = render(<Markdown>{`\`\`\`mermaid\n${diagram}\n\`\`\``}</Markdown>);
    await waitFor(() => expect(container.querySelector(".mermaid-diagram svg")).not.toBeNull(), { timeout: 10000 });
    expect(container.querySelector(".codeblock-lang")?.textContent).toBe("Mermaid");
    expect(container.querySelector(".mermaid-diagram")?.textContent).toContain("Start");
    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(container.querySelector(".mermaid-block pre")?.textContent).toContain("graph TD");
    fireEvent.click(screen.getByRole("button", { name: "Show diagram" }));
    expect(container.querySelector(".mermaid-diagram svg")).not.toBeNull();
  }, 30000);

  it("falls back to the fenced source for a malformed diagram, with no console error", async () => {
    const bad = "graph TD\n  A[Start] -->>>\n  ???";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { container } = render(<Markdown>{`\`\`\`mermaid\n${bad}\n\`\`\``}</Markdown>);
      await waitFor(() => expect(container.querySelector(".mermaid-block pre")?.textContent).toContain(">>>"), { timeout: 10000 });
      expect(container.querySelector(".mermaid-diagram")).toBeNull();
      expect(screen.queryByRole("button", { name: "Show source" })).toBeNull();
      const errors = error.mock.calls.map((args) => args.map(String).join(" ")).join("\n");
      expect(errors).not.toMatch(/mermaid/i);
    } finally {
      error.mockRestore();
    }
  });

  it("does not parse diagrams to HTML — labels stay text under strict security", async () => {
    const { container } = render(<Markdown>{"```mermaid\ngraph TD\n  A[<b>bold</b>] --> B\n```"}</Markdown>);
    await waitFor(() => expect(container.querySelector(".mermaid-diagram svg")).not.toBeNull(), { timeout: 10000 });
    expect(container.querySelector(".mermaid-block b")).toBeNull();
    expect(container.querySelector(".mermaid-block [onclick], .mermaid-block script")).toBeNull();
  }, 30000);

  it("rejects scripts and handlers, and strips style, foreignObject and external links", () => {
    expect(sanitizeDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).toBeNull();
    expect(sanitizeDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')).toBeNull();
    const stripped = sanitizeDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>.x{}</style><foreignObject><body>x</body></foreignObject><a href="https://example.com"><text>ok</text></a></svg>');
    expect(stripped).not.toBeNull();
    expect(stripped).not.toMatch(/<style|<foreignObject|example\.com/i);
    expect(stripped).toContain("<text>ok</text>");
    expect(sanitizeDiagramSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>ok</text></svg>')).toContain("<text>ok</text>");
    expect(sanitizeDiagramSvg("<div>not a diagram</div>")).toBeNull();
  });
});

describe("Markdown file links", () => {
  it("turns inline code naming an indexed file into a link to the viewer, and nothing else", async () => {
    const { useAppStore } = await import("../lib/store");
    const openFile = vi.fn(async () => {});
    useAppStore.setState({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w", fileIndex: { workspaceId: "w", paths: ["src/app.ts", "README.md"], loadedAt: 1 }, openFile });
    render(<Markdown>{"See `src/app.ts:42`, `/repo/README.md` and `a/b`, or `user.name`.\n\n```\nsrc/app.ts\n```"}</Markdown>);
    fireEvent.click(screen.getByRole("button", { name: "src/app.ts:42" }));
    expect(openFile).toHaveBeenLastCalledWith("src/app.ts");
    fireEvent.click(screen.getByRole("button", { name: "/repo/README.md" }));
    expect(openFile).toHaveBeenLastCalledWith("README.md");
    expect(screen.queryByRole("button", { name: "a/b" })).toBeNull();
    expect(screen.queryByRole("button", { name: "user.name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "src/app.ts" }), "a fenced block is not a link").toBeNull();
  });
});


describe("Markdown tables", () => {
  it("wraps GFM tables in a keyboard-scrollable region", () => {
    const { container } = render(
      <Markdown>{"| Phase | Status |\n| --- | --- |\n| D1 Live evidence | **Open** |"}</Markdown>,
    );
    const region = screen.getByRole("region", { name: "Table" });
    expect(region).toHaveClass("table-wrap");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(container.querySelectorAll(".table-wrap th")).toHaveLength(2);
    expect(container.querySelectorAll(".table-wrap td")).toHaveLength(2);
  });
});

describe("Markdown while a reply is written", () => {
  it("fades in only the words past the fresh offset, and leaves settled text plain", () => {
    const { container, rerender } = render(<Markdown fresh={6}>{"Hello there **bold** friend"}</Markdown>);
    const fresh = [...container.querySelectorAll(".fresh-word")].map((node) => node.textContent);
    expect(fresh).toEqual(["there", "bold", "friend"]);
    expect(container.querySelector("p")).toHaveTextContent("Hello there bold friend");
    rerender(<Markdown>{"Hello there **bold** friend"}</Markdown>);
    expect(container.querySelector(".fresh-word")).toBeNull();
    expect(container.querySelectorAll("p span")).toHaveLength(0);
  });

  it("keeps an earlier, settled block out of the fade and leaves code blocks whole", () => {
    const source = "First block.\n\n```ts\nconst a = 1;\n```\n\nLast words";
    const { container } = render(<Markdown fresh={source.indexOf("```")}>{source}</Markdown>);
    expect(container.querySelector("p")?.querySelector(".fresh-word")).toBeNull();
    expect(container.querySelector("pre .fresh-word")).toBeNull();
    expect([...container.querySelectorAll(".fresh-word")].map((node) => node.textContent)).toEqual(["Last", "words"]);
  });
});
