import { memo, useEffect, useMemo, useRef } from "react";
import { renderMarkdown } from "../lib/markdown.ts";
import { resolvedMode } from "../lib/settings.ts";

let mermaidLoading: Promise<typeof import("mermaid").default> | null = null;
let mermaidTheme: string | null = null;
let mermaidCount = 0;

async function drawMermaid(root: HTMLElement): Promise<void> {
  const nodes = [...root.querySelectorAll<HTMLElement>(".markdown-mermaid[data-mermaid]:not([data-drawn])")];
  if (nodes.length === 0) return;
  mermaidLoading ??= import("mermaid").then((module) => module.default);
  const mermaid = await mermaidLoading;
  const theme = resolvedMode() === "dark" ? "dark" : "default";
  if (mermaidTheme !== theme) {
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: "strict", fontFamily: "inherit" });
    mermaidTheme = theme;
  }
  for (const node of nodes) {
    node.dataset.drawn = "1";
    try {
      const { svg } = await mermaid.render(`logbook-mermaid-${++mermaidCount}`, node.dataset.mermaid ?? "");
      node.innerHTML = svg;
    } catch {
      node.dataset.failed = "1";
    }
  }
}

export const Markdown = memo(function Markdown({ text, typed = false, className = "" }: { text: string; typed?: boolean; className?: string }) {
  const html = useMemo(() => renderMarkdown(text, typed ? "typed" : "prose"), [text, typed]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current !== null && html.includes("data-mermaid")) void drawMermaid(ref.current);
  }, [html]);
  return <div ref={ref} className={`markdown ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
});
