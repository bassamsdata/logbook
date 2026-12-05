/**
 * Markdown to HTML for the chat, in the markup Ovis's chat stylesheet draws (`.markdown-h2`,
 * `.markdown-list`, `.markdown-code`…). Raw HTML in a message is shown as text, never run.
 */
import createMarkdown, { type MarkdownIt, type MarkdownItOptions as Options } from "markdown-it";
import hljs from "highlight.js/lib/common";

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const LANG_ALIAS: Record<string, string> = { sh: "bash", shell: "bash", zsh: "bash", console: "bash", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", py: "python", rs: "rust", yml: "yaml", md: "markdown", kt: "kotlin", "c++": "cpp", objc: "objectivec", jsonc: "json", json5: "json", patch: "diff" };

export function highlight(code: string, lang: string): string {
  const name = LANG_ALIAS[lang.toLowerCase()] ?? lang.toLowerCase();
  if (code.length > 100_000) return escapeHtml(code);
  try {
    if (name && hljs.getLanguage(name)) return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
  } catch { /* plain */ }
  return escapeHtml(code);
}

const FOLD_LINES = 30;
const FOLD_SHOWN = 20;

function configure(md: MarkdownIt): MarkdownIt {
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]!;
    const lang = token.info.trim().split(/\s+/)[0] ?? "";
    const code = token.content;
    if (lang === "mermaid") {
      return `<div class="markdown-mermaid-frame"><div class="markdown-mermaid" data-mermaid="${escapeHtml(code)}"><pre class="hl-code"><code>${escapeHtml(code)}</code></pre></div></div>`;
    }
    const lines = code.replace(/\n$/, "").split("\n").length;
    const long = lines > FOLD_LINES;
    const body = lang === "diff" || (!lang && /^(diff --git|--- |@@ )/m.test(code)) ? diffHtml(code) : highlight(code, lang);
    return `<div class="markdown-code${long ? " is-long" : ""}" style="--fold-lines:${FOLD_SHOWN}">`
      + `<div class="markdown-code-header"><span class="markdown-code-lang">${escapeHtml(lang || "text")}</span>`
      + `<button type="button" class="icon-button markdown-code-copy" data-copy-code title="Copy code" aria-label="Copy code">${COPY_SVG}</button></div>`
      + `<pre class="hl-code"><code class="hljs">${body}</code></pre>`
      + (long ? `<button type="button" class="markdown-code-more" data-unfold>Show all ${lines} lines</button>` : "")
      + `</div>`;
  };
  md.renderer.rules.code_block = (tokens, idx) => `<div class="markdown-code"><pre class="hl-code"><code>${escapeHtml(tokens[idx]!.content)}</code></pre></div>`;
  md.renderer.rules.table_open = () => '<div class="markdown-table-wrap"><table>';
  md.renderer.rules.table_close = () => "</table></div>";
  md.renderer.rules.heading_open = (tokens, idx) => `<${tokens[idx]!.tag} class="markdown-${tokens[idx]!.tag}">`;
  const list = (tokens: { attrJoin(name: string, value: string): void }[], idx: number, options: Options, _env: unknown, self: { renderToken: (...a: never[]) => string }) => {
    tokens[idx]!.attrJoin("class", "markdown-list");
    return (self.renderToken as unknown as (t: unknown, i: number, o: Options) => string)(tokens, idx, options);
  };
  md.renderer.rules.bullet_list_open = list as never;
  md.renderer.rules.ordered_list_open = list as never;
  const defaultLink = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx]!.attrGet("href") ?? "");
    if (/^https?:/i.test(href)) {
      tokens[idx]!.attrSet("target", "_blank");
      tokens[idx]!.attrSet("rel", "noopener noreferrer");
    }
    return defaultLink(tokens, idx, options, env, self);
  };
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx]!;
    let src = String(token.attrGet("src") ?? "");
    if (src.startsWith("file://")) src = decodeURIComponent(src.slice(7));
    if (src.startsWith("/") && !src.startsWith("//")) src = `/api/file?path=${encodeURIComponent(src)}`;
    if (!/^(https?:|\/api\/|data:image\/)/.test(src)) return escapeHtml(`![${token.content}](${String(token.attrGet("src") ?? "")})`);
    return `<img class="markdown-image" loading="lazy" src="${escapeHtml(src)}" alt="${escapeHtml(token.content)}">`;
  };
  // task list items: - [ ] / - [x]
  md.core.ruler.after("inline", "tasks", (state) => {
    for (let i = 2; i < state.tokens.length; i++) {
      const inline = state.tokens[i]!;
      if (inline.type !== "inline" || state.tokens[i - 2]?.type !== "list_item_open") continue;
      const match = /^\[([ xX])\]\s+/.exec(inline.content);
      if (match === null) continue;
      const first = inline.children?.[0];
      if (first?.type === "text") first.content = first.content.replace(/^\[([ xX])\]\s+/, "");
      const checked = match[1] !== " ";
      const box = new state.Token("html_inline", "", 0);
      box.content = `<span class="markdown-task-box" role="checkbox" aria-checked="${checked}">${checked ? CHECK_SVG : ""}</span>`;
      inline.children?.unshift(box);
      state.tokens[i - 2]!.attrJoin("class", "markdown-task");
    }
  });
  return md;
}

const COPY_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

const prose = configure(createMarkdown({ html: false, linkify: true, typographer: false, breaks: false }));
/** a person's message keeps its line breaks, as they typed it */
const typed = configure(createMarkdown({ html: false, linkify: true, typographer: false, breaks: true }));
// markdown-it's html_inline is only produced by our own rules: raw HTML in the source stays text

const cache = new Map<string, string>();
const CACHE_SIZE = 3000;

export function renderMarkdown(text: string, kind: "prose" | "typed" = "prose"): string {
  const key = kind + "\u0000" + text;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const html = (kind === "typed" ? typed : prose).render(text);
  cache.set(key, html);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return html;
}

export function diffHtml(diff: string): string {
  return diff.replace(/\n$/, "").split("\n").map((line) => {
    const cls = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ") ? "chat-diff-head"
      : line.startsWith("@@") ? "chat-diff-hunk" : line.startsWith("+") ? "chat-diff-add" : line.startsWith("-") ? "chat-diff-del" : "";
    return cls ? `<span class="${cls}">${escapeHtml(line)}</span>` : escapeHtml(line);
  }).join("\n");
}

export { escapeHtml };
