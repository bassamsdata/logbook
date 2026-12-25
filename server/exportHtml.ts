/**
 * A session as one standalone HTML page: readable offline, light or dark with the system, the
 * work folded into <details>. Everything is inline (styles, pasted images), nothing is fetched,
 * and no script runs: raw HTML inside a message is shown as text, never as markup.
 */
import createMarkdown from "markdown-it";
import hljs from "highlight.js/lib/common";
import type { ConversationPart, ConversationTurn, SessionSummary, ToolPart } from "../shared/types.ts";

const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const ALIAS: Record<string, string> = { sh: "bash", shell: "bash", zsh: "bash", console: "bash", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", py: "python", rs: "rust", yml: "yaml", md: "markdown", patch: "diff" };

function highlight(code: string, lang: string): string {
  const name = ALIAS[lang.toLowerCase()] ?? lang.toLowerCase();
  if (code.length <= 100_000 && name && hljs.getLanguage(name)) {
    try { return hljs.highlight(code, { language: name, ignoreIllegals: true }).value; } catch { /* plain */ }
  }
  return escape(code);
}

function markdown(breaks: boolean) {
  const md = createMarkdown({ html: false, linkify: true, breaks });
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]!;
    const lang = token.info.trim().split(/\s+/)[0] ?? "";
    return `<pre class="code"${lang ? ` data-lang="${escape(lang)}"` : ""}><code class="hljs">${highlight(token.content.replace(/\n$/, ""), lang)}</code></pre>`;
  };
  const defaultLink = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx]!.attrGet("href") ?? "");
    if (!/^(https?:|mailto:|#)/i.test(href)) tokens[idx]!.attrSet("href", "#");
    else if (/^https?:/i.test(href)) { tokens[idx]!.attrSet("target", "_blank"); tokens[idx]!.attrSet("rel", "noopener noreferrer"); }
    return defaultLink(tokens, idx, options, env, self);
  };
  // a page on its own can't reach this machine's files: a picture that isn't on the web stays its Markdown
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx]!;
    const src = String(token.attrGet("src") ?? "");
    return /^(https:|data:image\/(png|jpeg|gif|webp);)/i.test(src)
      ? `<img src="${escape(src)}" alt="${escape(token.content)}" loading="lazy">`
      : `<code>${escape(`![${token.content}](${src})`)}</code>`;
  };
  return md;
}

const prose = markdown(false);
const typed = markdown(true);

const OUTPUT_LIMIT = 20_000;
const clip = (text: string): string => text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n… trimmed (${text.length.toLocaleString("en")} characters in all)` : text;

function diff(text: string): string {
  return text.replace(/\n$/, "").split("\n").map((line) => {
    const cls = /^(\+\+\+|---|diff |index )/.test(line) ? "d-head" : line.startsWith("@@") ? "d-hunk" : line.startsWith("+") ? "d-add" : line.startsWith("-") ? "d-del" : "";
    return cls ? `<span class="${cls}">${escape(line)}</span>` : escape(line);
  }).join("\n");
}

function tool(part: ToolPart): string {
  const body: string[] = [];
  if (part.input && part.input !== "{}") body.push(`<pre class="code"><code class="hljs">${highlight(part.input, "json")}</code></pre>`);
  for (const d of part.diffs ?? []) body.push(`<div class="path">${escape(d.path)}</div><pre class="code"><code>${diff(d.diff)}</code></pre>`);
  if (part.output) body.push(`<pre class="code output"><code>${escape(clip(part.output))}</code></pre>`);
  const failed = part.error ? ' <span class="failed">failed</span>' : "";
  return `<details class="tool"><summary><span class="name">${escape(part.name)}</span>${part.summary && part.summary !== part.name ? ` ${escape(part.summary)}` : ""}${failed}</summary>${body.join("")}</details>`;
}

type Images = Map<string, { media_type: string; data: string }>;

function image(part: Extract<ConversationPart, { kind: "image" }>, images: Images): string {
  const found = images.get(part.ref);
  return found !== undefined && /^image\/(png|jpeg|gif|webp)$/.test(found.media_type)
    ? `<img class="pasted" src="data:${found.media_type};base64,${found.data}" alt="Pasted image">`
    : '<p class="muted">[image]</p>';
}

export function toHtml(session: SessionSummary, turns: ConversationTurn[], images: Images, options: { tools: boolean; thinking: boolean }): string {
  const out: string[] = [];
  for (const turn of turns) {
    if (turn.role === "user") {
      for (const part of turn.parts) {
        if (part.kind === "text") out.push(`<div class="you"><div class="bubble">${typed.render(part.text)}</div></div>`);
        else if (part.kind === "image") out.push(`<div class="you">${image(part, images)}</div>`);
        else if (part.kind === "shell") out.push(`<pre class="code"><code>${escape(`$ ${part.command}${part.stdout ? `\n${part.stdout}` : ""}${part.stderr ? `\n${part.stderr}` : ""}`)}</code></pre>`);
        else if (part.kind === "compact") out.push(`<details class="divider"><summary>Conversation compacted</summary>${prose.render(part.text)}</details>`);
        else if (part.kind === "notice") out.push(part.source === "stopped" ? '<p class="divider">Stopped</p>' : `<p class="notice">${escape(part.text)}</p>`);
        else if (part.kind === "task_result") for (const task of part.tasks) out.push(`<details class="tool"><summary>Background task ${escape(task.status)}: ${escape(task.title)}</summary>${prose.render(task.result)}</details>`);
      }
      continue;
    }
    const agent: string[] = [];
    for (const part of turn.parts) {
      if (part.kind === "text") agent.push(part.failed ? `<p class="failed-line">${escape(part.text)}</p>` : `<div class="answer">${prose.render(part.text)}</div>`);
      else if (part.kind === "thinking" && options.thinking) agent.push(`<details class="thinking"><summary>Thinking</summary>${prose.render(part.text)}</details>`);
      else if (part.kind === "tool" && options.tools) agent.push(tool(part));
      else if (part.kind === "skill" && options.tools) agent.push(`<details class="tool"><summary><span class="name">skill</span> ${escape(part.skill.name)}</summary></details>`);
      else if (part.kind === "image") agent.push(image(part, images));
    }
    if (agent.length > 0) out.push(`<div class="agent">${agent.join("")}</div>`);
  }

  const facts = [
    `${escape(session.agent)} · ${escape(session.profile)}`,
    session.cwd ? `<code>${escape(session.cwd)}</code>` : null,
    session.git_branch ? `branch <code>${escape(session.git_branch)}</code>` : null,
    session.model ? escape(session.model) : null,
    session.started_at ? `<time datetime="${escape(session.started_at)}">${escape(new Date(session.started_at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }))}</time>` : null,
    `<code>${escape(session.id)}</code>`,
  ].filter(Boolean).join(" · ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'">
<meta name="generator" content="Logbook">
<title>${escape(session.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header><h1>${escape(session.title)}</h1><p class="facts">${facts}</p></header>
${out.join("\n")}
<footer>Exported from Logbook on ${escape(new Date().toLocaleString("en", { dateStyle: "medium", timeStyle: "short" }))}</footer>
</main>
</body>
</html>
`;
}

const STYLE = `
:root { color-scheme: light dark; --bg: #fff; --text: #1f2328; --dim: #656d76; --line: #d8dee4; --panel: #f6f8fa; --bubble: #eef4ff; --bubble-line: #c9dcff; --accent: #0969da; --strong: #7d4e00; --add: #1a7f37; --del: #cf222e; --kw: #cf222e; --str: #0a3069; --num: #0550ae; --fn: #8250df; --com: #6e7781; }
@media (prefers-color-scheme: dark) { :root { --bg: #16181d; --text: #e6e8eb; --dim: #8b929b; --line: #2d3139; --panel: #1e2128; --bubble: #1d2635; --bubble-line: #2c3b55; --accent: #6cb6ff; --strong: #e8b86d; --add: #57ab5a; --del: #e5534b; --kw: #f47067; --str: #96d0ff; --num: #6cb6ff; --fn: #dcbdfb; --com: #768390; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
main { max-width: 820px; margin: 0 auto; padding: 32px 20px 64px; }
header { border-bottom: 1px solid var(--line); margin-bottom: 24px; padding-bottom: 12px; }
h1 { font-size: 1.5rem; line-height: 1.3; margin: 0 0 6px; }
.facts, footer, .muted { color: var(--dim); font-size: 0.85rem; }
footer { margin-top: 40px; border-top: 1px solid var(--line); padding-top: 12px; }
code, pre { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.85em; }
:not(pre) > code { background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
a { color: var(--accent); }
.you { display: flex; justify-content: flex-end; margin: 28px 0 16px; }
.bubble { max-width: 85%; background: var(--bubble); border: 1px solid var(--bubble-line); border-radius: 14px; padding: 10px 16px; overflow-wrap: anywhere; }
.bubble > :first-child, .answer > :first-child { margin-top: 0; }
.bubble > :last-child, .answer > :last-child { margin-bottom: 0; }
.agent { display: flex; flex-direction: column; gap: 10px; }
.answer { overflow-wrap: anywhere; }
.answer h1, .answer h2, .answer h3 { line-height: 1.3; margin: 1.2em 0 0.4em; }
.answer :is(h1, h2, h3, h4) { color: var(--accent); }
.answer strong { color: var(--strong); } .answer :is(h1, h2, h3, h4, a) strong { color: inherit; }
.answer :not(pre) > code { color: var(--kw); }
.answer h1 { font-size: 1.35rem; } .answer h2 { font-size: 1.2rem; } .answer h3 { font-size: 1.05rem; }
table { border-collapse: collapse; display: block; overflow-x: auto; font-size: 0.9rem; }
th, td { border: 1px solid var(--line); padding: 4px 10px; text-align: left; }
blockquote { margin: 0; padding-left: 12px; border-left: 3px solid var(--line); color: var(--dim); }
pre.code { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; overflow-x: auto; line-height: 1.5; margin: 8px 0; }
pre.code[data-lang]::before { content: attr(data-lang); display: block; color: var(--dim); font-size: 0.75rem; margin-bottom: 4px; }
pre.output { max-height: 420px; overflow: auto; }
details { border-left: 2px solid var(--line); padding-left: 12px; }
details > summary { cursor: pointer; color: var(--dim); font-size: 0.9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
details[open] > summary { white-space: normal; margin-bottom: 6px; }
details.tool .name { font-family: ui-monospace, Menlo, monospace; color: var(--text); }
details.thinking { font-style: italic; color: var(--dim); }
.path { font-family: ui-monospace, Menlo, monospace; font-size: 0.8rem; color: var(--dim); margin-top: 6px; }
.failed { color: var(--del); font-size: 0.75rem; border: 1px solid var(--del); border-radius: 4px; padding: 0 4px; }
.failed-line { color: var(--del); }
.divider { text-align: center; color: var(--dim); font-size: 0.85rem; border: 0; margin: 20px 0; }
.notice { color: var(--dim); font-size: 0.9rem; border-left: 3px solid var(--line); padding-left: 10px; }
img { max-width: 100%; border-radius: 8px; }
img.pasted { max-height: 360px; border: 1px solid var(--line); }
.d-add { color: var(--add); } .d-del { color: var(--del); } .d-hunk, .d-head { color: var(--dim); }
.hljs-keyword, .hljs-literal, .hljs-built_in, .hljs-section, .hljs-selector-tag { color: var(--kw); }
.hljs-string, .hljs-regexp, .hljs-link, .hljs-symbol { color: var(--str); }
.hljs-number, .hljs-attr, .hljs-attribute, .hljs-variable, .hljs-property { color: var(--num); }
.hljs-title, .hljs-title.function_, .hljs-type, .hljs-title.class_ { color: var(--fn); }
.hljs-comment, .hljs-quote { color: var(--com); font-style: italic; }
.hljs-addition { color: var(--add); } .hljs-deletion { color: var(--del); }
@media print { details { break-inside: avoid; } pre.output { max-height: none; } }
`;
