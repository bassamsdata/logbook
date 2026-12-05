import type { ConversationTurn, SessionSummary } from "../shared/types.ts";

const fence = (text: string, lang = ""): string => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${lang}\n${text.replace(/\n$/, "")}\n${ticks}`;
};

const quote = (text: string): string => text.split("\n").map((line) => `> ${line}`).join("\n");

/** A session as one Markdown document: prompts as quotes, answers as prose, work folded in <details>. */
export function toMarkdown(session: SessionSummary, turns: ConversationTurn[], options: { tools: boolean; thinking: boolean }): string {
  const out: string[] = [];
  out.push(`# ${session.title}`, "");
  const facts = [
    `**Agent:** ${session.agent} (${session.profile})`,
    session.cwd ? `**Folder:** \`${session.cwd}\`` : null,
    session.git_branch ? `**Branch:** \`${session.git_branch}\`` : null,
    session.model ? `**Model:** ${session.model}` : null,
    session.started_at ? `**Started:** ${session.started_at}` : null,
    `**Session:** \`${session.id}\``,
  ].filter(Boolean);
  out.push(facts.join("  \n"), "", "---", "");
  for (const turn of turns) {
    if (turn.role === "user") {
      for (const part of turn.parts) {
        if (part.kind === "text") out.push("### 🧑 You", "", quote(part.text), "");
        else if (part.kind === "shell") out.push("### 🧑 You ran", "", fence(`$ ${part.command}${part.stdout ? `\n${part.stdout}` : ""}${part.stderr ? `\n${part.stderr}` : ""}`, "console"), "");
        else if (part.kind === "compact") out.push("*— Conversation compacted —*", "", ...(part.text ? ["<details><summary>Summary</summary>", "", part.text, "", "</details>", ""] : []));
        else if (part.kind === "notice") out.push(part.source === "stopped" ? "*— Stopped —*" : `> **Note (${part.source ?? "notice"}):** ${part.text.split("\n").join("\n> ")}`, "");
        else if (part.kind === "task_result") for (const task of part.tasks) out.push(`<details><summary>Background task ended: ${task.title} (${task.status})</summary>`, "", task.result, "", "</details>", "");
        else if (part.kind === "image") out.push("*[image]*", "");
      }
      continue;
    }
    out.push("### 🤖 Agent", "");
    for (const part of turn.parts) {
      if (part.kind === "text") out.push(part.text, "");
      else if (part.kind === "thinking" && options.thinking) out.push("<details><summary>Thinking</summary>", "", part.text, "", "</details>", "");
      else if (part.kind === "tool" && options.tools) {
        out.push(`<details><summary><code>${part.name}</code> ${escapeHtml(part.summary)}${part.error ? " — failed" : ""}</summary>`, "");
        out.push(fence(part.input, "json"), "");
        if (part.diffs?.length) for (const diff of part.diffs) out.push(`\`${diff.path}\``, "", fence(diff.diff, "diff"), "");
        if (part.output) out.push(fence(part.output.length > 20_000 ? `${part.output.slice(0, 20_000)}\n… trimmed` : part.output), "");
        out.push("</details>", "");
      }
    }
  }
  return out.join("\n");
}

const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
