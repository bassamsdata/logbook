/**
 * A conversation drawn as Ovis draws its chat lens (src/components/ChatTurn.tsx and ChatWork.tsx,
 * MIT, © devswha): the person's turns as right-aligned bubbles, the agent's as plain prose, and
 * its tool calls folded into "Worked for …" blocks between the words it answers with.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bot, Check, ChevronDown, ChevronRight, Circle, CircleCheck, CircleX, Copy, CornerDownRight, FileText, Layers, LoaderCircle, SquareTerminal } from "lucide-react";
import type { ConversationPart, ConversationTurn, SessionDetail, TaskResult, ToolPart } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { clockTime, copyText, duration, fullTime } from "../lib/format.ts";
import { diffHtml } from "../lib/markdown.ts";
import { answerText, finalMessage, toolDisplayName, toolVerb, turnSegments, workFailed, workSummary, type TextPart } from "../lib/workBlocks.ts";
import { Markdown } from "./Markdown.tsx";

interface TranscriptProps {
  sessionKey: string;
  turns: ConversationTurn[];
  showThinking: boolean;
  expandWork: boolean;
  /** nested inside a parent's tool row */
  nested?: boolean;
}

export function Transcript({ sessionKey, turns, showThinking, expandWork, nested = false }: TranscriptProps) {
  return <div className={`chat-transcript${nested ? " is-nested" : ""}`}>
    {turns.map((turn, index) => <TurnView key={index} index={index} turn={turn} sessionKey={sessionKey} showThinking={showThinking} expandWork={expandWork}
      signature={signatureOf(turn)} />)}
  </div>;
}

/** What changes when a live turn grows: a re-render is skipped for every turn that did not. */
function signatureOf(turn: ConversationTurn): string {
  const last = turn.parts.at(-1);
  const tail = last === undefined ? "" : last.kind === "tool" ? `${last.state ?? ""}${last.output.length}` : "text" in last ? String(last.text.length) : last.kind;
  return `${turn.parts.length}:${turn.end_ts ?? ""}:${tail}`;
}

const TurnView = memo(function TurnView({ turn, index, sessionKey, showThinking, expandWork }: { turn: ConversationTurn; index: number; sessionKey: string; showThinking: boolean; expandWork: boolean; signature: string }) {
  const time = turn.ts ? <time className="chat-time" dateTime={turn.ts} title={fullTime(turn.ts)}>{clockTime(turn.ts)}</time> : null;
  const first = turn.parts[0];
  if (turn.role === "user" && first !== undefined) {
    if (first.kind === "compact") return <CompactRow part={first} time={time} index={index} />;
    if (first.kind === "notice") return <NoticeRow part={first} time={time} index={index} />;
    if (first.kind === "task_result") return <TaskResults tasks={first.tasks} time={time} index={index} showThinking={showThinking} expandWork={expandWork} />;
    if (first.kind === "shell") {
      return <article className="chat-turn chat-turn-user chat-shell" data-turn={index}>
        <p className="chat-shell-command"><SquareTerminal aria-hidden="true" /><code>{first.command}</code></p>
        {first.stdout ? <pre className="chat-tool-io">{first.stdout}</pre> : null}
        {first.stderr ? <pre className="chat-tool-io chat-shell-stderr">{first.stderr}</pre> : null}
        <div className="chat-turn-meta">{time}</div>
      </article>;
    }
    return <UserTurn turn={turn} index={index} sessionKey={sessionKey} time={time} />;
  }
  return <AgentTurn turn={turn} index={index} sessionKey={sessionKey} time={time} showThinking={showThinking} expandWork={expandWork} />;
}, (a, b) => a.signature === b.signature && a.showThinking === b.showThinking && a.expandWork === b.expandWork && a.sessionKey === b.sessionKey);

export function CopyButton({ text, label, className = "chat-meta-btn", children }: { text: string | (() => string); label: string; className?: string; children?: ReactNode }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1400);
    return () => clearTimeout(timer);
  }, [state]);
  return <button type="button" className={`icon-button ${className}`} title={label} aria-label={label}
    onClick={async () => setState(await copyText(typeof text === "function" ? text() : text) ? "done" : "failed")}>
    {state === "done" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{children}
  </button>;
}

function UserTurn({ turn, index, sessionKey, time }: { turn: ConversationTurn; index: number; sessionKey: string; time: ReactNode }) {
  const text = turn.parts.filter((part): part is TextPart => part.kind === "text").map((part) => part.text).join("\n\n");
  const images = turn.parts.filter((part): part is Extract<ConversationPart, { kind: "image" }> => part.kind === "image");
  const command = /^\/[\w:.-]+(\s|$)/.test(text) && !text.includes("\n");
  return <article className={`chat-turn chat-turn-user${command ? " is-command" : ""}`} data-turn={index}>
    {images.length > 0 && <div className="chat-user-images">{images.map((image) =>
      <a key={image.ref} className="chat-user-image" href={api.imageUrl(sessionKey, image.ref)} target="_blank" rel="noreferrer">
        <img src={api.imageUrl(sessionKey, image.ref)} alt="Attached image" loading="lazy" />
      </a>)}</div>}
    <div className="chat-user-row">
      {text.length > 0 && <UserBubble text={text} />}
      <div className="chat-turn-meta">{time}{text.length > 0 && <CopyButton text={text} label="Copy message" />}</div>
    </div>
  </article>;
}

const FOLD_CHARS = 1400;

function UserBubble({ text }: { text: string }) {
  const canFold = text.length > FOLD_CHARS || text.split("\n").length > 14;
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  const capped = canFold && !open;
  useLayoutEffect(() => {
    const node = body.current;
    if (!capped || node === null) { setClipped(false); return; }
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [capped]);
  return <div className={`chat-bubble${capped ? " is-capped" : ""}${clipped ? " is-folded" : ""}`}>
    <div ref={body} className="chat-bubble-body"><Markdown text={text} typed /></div>
    {(open || clipped) && <div className="chat-bubble-foot">
      <button type="button" className="chat-bubble-fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show full message"}</button>
    </div>}
  </div>;
}

function AgentTurn({ turn, index, sessionKey, time, showThinking, expandWork }: { turn: ConversationTurn; index: number; sessionKey: string; time: ReactNode; showThinking: boolean; expandWork: boolean }) {
  const segments = useMemo(() => turnSegments(turn.parts), [turn.parts]);
  const visible = (parts: ConversationPart[]) => parts.filter((part) => showThinking || part.kind !== "thinking");
  const runs = segments.filter((segment) => segment.kind === "work");
  const head = runs.filter((run) => visible(run.parts).length > 0).at(-1);
  const final = finalMessage(segments);
  const finalText = final === null ? "" : answerText(final.segment.parts);
  const wholeText = segments.flatMap((segment) => segment.kind === "answer" ? [answerText(segment.parts)] : []).filter(Boolean).join("\n\n");
  // only a message that closes some work is set apart: a plain answer is the whole reply already
  const marked = final !== null && final.ended && runs.some((run) => run.start < final.segment.start && run.parts.some((part) => part.kind !== "thinking"));
  return <article className={`chat-turn chat-turn-agent${marked ? " has-final" : ""}`} data-turn={index}>
    {segments.map((segment) => {
      if (segment.kind === "work") {
        return <WorkBlock key={`w${segment.start}`} parts={visible(segment.parts)} all={segment.parts} sessionKey={sessionKey} turnIndex={index} partOffset={segment.start} turnParts={turn.parts}
          duration={segment === head ? duration(turn.ts, turn.end_ts) : null} defaultOpen={expandWork} />;
      }
      return <div key={`a${segment.start}`} className={segment === final?.segment ? "chat-answer is-final" : "chat-answer"}>
        {segment.parts.map((part, at) => part.failed
          ? <p key={at} className="chat-failed-line"><CircleX aria-hidden="true" />{part.text}</p>
          : <Markdown key={at} text={part.text} />)}
      </div>;
    })}
    {finalText.length > 0 && <div className="chat-turn-meta chat-agent-meta">
      <CopyButton text={finalText} label="Copy this message as Markdown"><span className="chat-meta-fmt">MD</span></CopyButton>
      <CopyButton className="chat-meta-btn chat-meta-plain" text={() => plainText(finalText)} label="Copy this message as plain text"><span className="chat-meta-fmt">TXT</span><span className="chat-meta-word">Plain text</span></CopyButton>
      {wholeText !== finalText && <CopyButton className="chat-meta-btn chat-meta-plain" text={wholeText} label="Copy the whole reply, with the messages between its steps"><span className="chat-meta-fmt">ALL</span><span className="chat-meta-word">Whole reply</span></CopyButton>}
      {time}
    </div>}
  </article>;
}

function plainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2");
}

function WorkBlock({ parts, all, sessionKey, turnIndex, partOffset, turnParts, duration: took, defaultOpen }: {
  parts: ConversationPart[]; all: ConversationPart[]; sessionKey: string; turnIndex: number; partOffset: number; turnParts: ConversationPart[]; duration: string | null; defaultOpen: boolean;
}) {
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? defaultOpen;
  if (parts.length === 0) return null;
  const summary = workSummary(all);
  const failed = workFailed(all);
  const pending = all.some((part) => part.kind === "tool" && part.state === "pending");
  // a block of reasoning alone reads as thought, not work; a 0s span means the source has no end time
  const verb = all.every((part) => part.kind === "thinking") ? "Thought" : "Worked";
  const title = took !== null && took !== "0s" ? `${verb} for ${took}` : verb;
  return <section className={`work-block${open ? "" : " is-folded"}`}>
    <div className="work-block-line">
      <button type="button" className="work-block-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="work-block-title">{title}</span>
        {summary.length > 0 && <span className="work-block-summary">· {summary}</span>}
        {failed > 0 && <span className="work-block-failed">· {failed} failed</span>}
        {pending && <span className="work-block-summary">· no result recorded</span>}
      </button>
    </div>
    {open && <div className="work-block-rows">{parts.map((part) => {
      const at = turnParts.indexOf(part);
      const key = `${turnIndex}:${at < 0 ? partOffset : at}`;
      if (part.kind === "thinking") return <ThinkingRow key={key} text={part.text} />;
      if (part.kind === "text") return <div key={key} className="work-narration"><Markdown text={part.text} /></div>;
      if (part.kind === "tool") return <WorkRow key={key} part={part} sessionKey={sessionKey} outputRef={`${turnIndex}:${at}`} />;
      if (part.kind === "skill") return <div key={key} className="work-row"><div className="work-row-line"><span className="work-row-head"><span className="work-row-caret" /><span className="work-row-name is-verb">Skill</span> <span className="work-row-summary">{part.skill.name}</span></span></div></div>;
      return null;
    })}</div>}
  </section>;
}

function ThinkingRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <div className="work-row work-row-thinking">
    <button type="button" className="work-row-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
      <span className="work-row-name">thinking</span>
      {!open && <span className="work-row-summary is-thinking-preview">{text.replace(/\s+/g, " ").slice(0, 140)}</span>}
    </button>
    {open && <div className="work-row-detail work-thinking-text"><Markdown text={text} /></div>}
  </div>;
}

function WorkRow({ part, sessionKey, outputRef }: { part: ToolPart; sessionKey: string; outputRef: string }) {
  const [open, setOpen] = useState(false);
  const [showChild, setShowChild] = useState(false);
  const verb = toolVerb(part);
  const name = toolDisplayName(part.name);
  const summary = part.skill ? part.skill.name : part.summary;
  return <div className={`work-row${part.error ? " is-error" : ""}${part.subagent ? " has-subagent" : ""}`}>
    <div className="work-row-line">
      <button type="button" className="work-row-head" aria-expanded={open} title={`${part.name} · ${part.summary}`} onClick={() => setOpen(!open)}>
        <span className="work-row-caret" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
        {verb !== null ? <span className="work-row-name is-verb">{verb}</span> : <span className="work-row-name">{part.skill ? "Skill" : name}</span>}
        {summary.length > 0 && summary !== part.name && <>{" "}<span className="work-row-summary">{summary}</span></>}
        {part.error && <>{" "}<span className="work-row-failed">failed</span></>}
        {part.state === "pending" && <>{" "}<span className="work-row-state is-pending">no result</span></>}
      </button>
      {part.subagent && <button type="button" className={`subagent-chip${showChild ? " is-open" : ""}`} onClick={() => setShowChild(!showChild)} title="Show this subagent's own conversation">
        <Bot aria-hidden="true" /><span>{showChild ? "Hide transcript" : "Subagent transcript"}</span>
      </button>}
    </div>
    {open && <div className="work-row-detail">
      {(verb !== null || name !== part.name) && <p className="work-row-tool">{part.name}</p>}
      <ToolInput part={part} />
      {part.images && part.images.length > 0 && <div className="chat-user-images is-tool">{part.images.map((image) =>
        <a key={image.ref} className="chat-user-image" href={api.imageUrl(sessionKey, image.ref)} target="_blank" rel="noreferrer"><img src={api.imageUrl(sessionKey, image.ref)} alt="Tool image" loading="lazy" /></a>)}</div>}
      <ToolOutput part={part} sessionKey={sessionKey} outputRef={outputRef} />
    </div>}
    {showChild && part.subagent && <SubagentPanel childKey={part.subagent.key} title={part.subagent.title} agentType={part.subagent.agent_type} />}
  </div>;
}

function ToolInput({ part }: { part: ToolPart }) {
  if (part.diffs && part.diffs.length > 0) {
    return <div className="chat-tool-io">{part.diffs.map((diff) => <div key={diff.path} className="tool-diff">
      <p className="tool-file"><FileText aria-hidden="true" /><span>{diff.path}</span>{diff.kind !== "update" && <span className="tool-file-kind">{diff.kind}</span>}</p>
      <pre className="chat-diff" dangerouslySetInnerHTML={{ __html: diffHtml(diff.diff) }} />
    </div>)}</div>;
  }
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(part.input) as Record<string, unknown>; } catch { return part.input ? <pre className="chat-tool-io">{part.input}</pre> : null; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return <pre className="chat-tool-io">{part.input}</pre>;
  const str = (key: string): string | undefined => typeof parsed[key] === "string" ? parsed[key] as string : undefined;
  const filePath = str("file_path") ?? str("filePath") ?? str("path") ?? str("notebook_path");
  const command = str("command") ?? str("cmd");
  if (command !== undefined) {
    const meta = str("description") ?? str("cwd") ?? str("workdir");
    return <div className="chat-tool-io"><pre className="tool-command">{command}</pre>{meta !== undefined && <p className="chat-tool-io-meta">{meta}</p>}</div>;
  }
  const before = str("old_string") ?? str("oldString");
  const after = str("new_string") ?? str("newString");
  if (before !== undefined || after !== undefined) {
    return <div className="chat-tool-io">{filePath && <p className="tool-file"><FileText aria-hidden="true" /><span>{filePath}</span></p>}<EditDiff before={before ?? ""} after={after ?? ""} /></div>;
  }
  if (Array.isArray(parsed.edits)) {
    return <div className="chat-tool-io">{filePath && <p className="tool-file"><FileText aria-hidden="true" /><span>{filePath}</span></p>}
      {(parsed.edits as Record<string, unknown>[]).map((edit, i) => <EditDiff key={i} before={String(edit.old_string ?? edit.oldText ?? "")} after={String(edit.new_string ?? edit.newText ?? "")} />)}</div>;
  }
  const content = str("content");
  if (content !== undefined && filePath !== undefined) {
    return <div className="chat-tool-io"><p className="tool-file"><FileText aria-hidden="true" /><span>{filePath}</span></p><pre className="chat-diff">{content.split("\n").slice(0, 400).map((line, i) => <span key={i} className="chat-diff-add">{"+" + line + "\n"}</span>)}</pre></div>;
  }
  const prompt = str("prompt");
  if (prompt !== undefined) {
    return <div className="chat-tool-io tool-prompt">{(str("subagent_type") ?? str("description")) && <p className="chat-tool-io-meta">{[str("subagent_type"), str("description")].filter(Boolean).join(" · ")}</p>}<Markdown text={prompt} /></div>;
  }
  if (Array.isArray(parsed.todos) || Array.isArray(parsed.plan)) {
    const items = (Array.isArray(parsed.todos) ? parsed.todos : parsed.plan) as Record<string, unknown>[];
    return <div className="todo-list"><ul>{items.map((item, i) => {
      const status = String(item.status ?? "");
      const Icon = status === "completed" ? CircleCheck : status === "in_progress" ? LoaderCircle : Circle;
      return <li key={i} className={`todo-item is-${status}`}><Icon className="todo-icon" aria-hidden="true" /><span className="todo-label">{String(item.content ?? item.step ?? item.title ?? "")}</span></li>;
    })}</ul></div>;
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0) return null;
  return <pre className="chat-tool-io">{JSON.stringify(parsed, null, 2)}</pre>;
}

/** A line diff of an edit's old and new text (Ovis draws the same as `EditDiff`). */
function EditDiff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return <pre className="chat-diff">{lines.map(([kind, line], i) => <span key={i} className={kind === "+" ? "chat-diff-add" : kind === "-" ? "chat-diff-del" : ""}>{`${kind === " " ? " " : kind}${line}\n`}</span>)}</pre>;
}

function lineDiff(before: string, after: string): ["+" | "-" | " ", string][] {
  const a = before.split("\n"), b = after.split("\n");
  if (a.length * b.length > 250_000) return [...a.map((l) => ["-", l] as ["-", string]), ...b.map((l) => ["+", l] as ["+", string])];
  // longest common subsequence, then walk it
  const n = a.length, m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: ["+" | "-" | " ", string][] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([" ", a[i]!]); i++; j++; }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.push(["-", a[i++]!]);
    else out.push(["+", b[j++]!]);
  }
  while (i < n) out.push(["-", a[i++]!]);
  while (j < m) out.push(["+", b[j++]!]);
  return out;
}

function ToolOutput({ part, sessionKey, outputRef }: { part: ToolPart; sessionKey: string; outputRef: string }) {
  const [whole, setWhole] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const output = whole ?? part.output;
  if (output.length === 0) return part.state === "pending" ? <p className="chat-tool-io-meta">The transcript records no result for this call.</p> : null;
  const lines = output.split("\n");
  const long = lines.length > 40 && !expanded;
  return <section className="chat-tool-output">
    <h4>{part.error ? "Error" : "Output"}</h4>
    <pre className={`chat-tool-io${long ? " is-clipped" : ""}`}>{long ? lines.slice(0, 40).join("\n") : output}</pre>
    {long && <button type="button" className="markdown-code-more" onClick={() => setExpanded(true)}>Show all {lines.length} lines</button>}
    {part.output_ref !== undefined && whole === null && <button type="button" className="btn btn-ghost chat-tool-more" disabled={loading}
      onClick={async () => { setLoading(true); try { setWhole((await api.output(sessionKey, outputRef)).output); setExpanded(true); } finally { setLoading(false); } }}>
      {loading ? "Loading the whole output…" : `Show the whole output (${(part.output_size ?? 0).toLocaleString()} characters)`}
    </button>}
  </section>;
}

function SubagentPanel({ childKey, title, agentType }: { childKey: string; title: string; agentType?: string }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.session(childKey, controller.signal).then(setDetail, (e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    return () => controller.abort();
  }, [childKey]);
  return <div className="subagent-panel">
    <div className="subagent-panel-head">
      <CornerDownRight aria-hidden="true" />
      <span className="subagent-panel-title">{title}</span>
      {agentType && <span className="pill">{agentType}</span>}
      <a className="subagent-panel-open" href={`#/s/${encodeURIComponent(childKey)}`}>Open on its own</a>
    </div>
    {error !== null ? <p className="chat-tool-io-meta">Couldn't load the subagent's transcript: {error}</p>
      : detail === null ? <p className="chat-tool-io-meta">Loading…</p>
        : <Transcript sessionKey={childKey} turns={detail.turns} showThinking expandWork={false} nested />}
  </div>;
}

function CompactRow({ part, time, index }: { part: Extract<ConversationPart, { kind: "compact" }>; time: ReactNode; index: number }) {
  if (!part.text) return <p className="chat-goal-wait chat-stopped" data-turn={index}><span>Conversation compacted{time && <> · {time}</>}</span></p>;
  return <details className="chat-compact" data-turn={index}>
    <summary>Conversation compacted{time && <> · {time}</>}<span className="chat-compact-state"><span className="chat-compact-state-closed">Show summary</span><span className="chat-compact-state-open">Hide summary</span></span></summary>
    <div className="chat-compact-text"><Markdown text={part.text} /></div>
  </details>;
}

const NOTICE_LABELS: Record<string, string> = {
  "local-command": "Command output", informational: "Notice", "away-summary": "While you were away", "api-error": "API error",
  clear: "Context cleared", "branch-summary": "Branch summary", synthetic: "From the agent's runtime", shell: "Shell",
};

function NoticeRow({ part, time, index }: { part: Extract<ConversationPart, { kind: "notice" }>; time: ReactNode; index: number }) {
  if (part.source === "stopped") return <p className="chat-goal-wait chat-stopped" data-turn={index}><span>Stopped{time && <> · {time}</>}</span></p>;
  if (part.source === "clear") return <p className="chat-goal-wait chat-cleared" data-turn={index}><span>Context cleared{time && <> · {time}</>}</span></p>;
  const label = NOTICE_LABELS[part.source ?? ""] ?? (part.source ? part.source.replace(/[-_:]/g, " ") : "Notice");
  const short = part.text.length < 140 && !part.text.includes("\n");
  if (short) return <p className={`chat-notice-line${part.source === "api-error" ? " is-error" : ""}`} data-turn={index}><span className="chat-notice-label">{label}</span> {part.text}{time && <> · {time}</>}</p>;
  return <details className="chat-compact chat-notice" data-turn={index}>
    <summary><span className="chat-notice-label">{label}</span>{time && <> · {time}</>}</summary>
    {part.source === "away-summary" ? <div className="chat-compact-text"><Markdown text={part.text} /></div> : <pre className="chat-compact-text chat-notice-text">{part.text}</pre>}
  </details>;
}

function TaskResults({ tasks, time, index, showThinking, expandWork }: { tasks: TaskResult[]; time: ReactNode; index: number; showThinking: boolean; expandWork: boolean }) {
  const heading = tasks.length === 1 ? "Background task ended" : `${tasks.length} background tasks ended`;
  return <section className="chat-task-results" aria-label={heading} data-turn={index}>
    <p className="chat-task-results-head"><Layers aria-hidden="true" /><span>{heading}</span>{time && <> · {time}</>}</p>
    {tasks.map((task) => <TaskResultRow key={task.id} task={task} showThinking={showThinking} expandWork={expandWork} />)}
  </section>;
}

function TaskResultRow({ task }: { task: TaskResult; showThinking: boolean; expandWork: boolean }) {
  const [open, setOpen] = useState(false);
  const [child, setChild] = useState(false);
  const Icon = task.status === "completed" ? CircleCheck : CircleX;
  return <details className={`chat-task-result is-${task.status}`} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>
      <Icon className="chat-task-result-icon" aria-hidden="true" />
      <span className="chat-task-result-main">
        <span className="chat-task-result-title">{task.title}</span>
        {task.agent && <span className="chat-task-result-meta">{task.agent}</span>}
      </span>
      <span className="chat-task-result-status">{task.status === "completed" ? "done" : task.status}</span>
      <ChevronDown className="chat-skill-caret" aria-hidden="true" />
    </summary>
    {open && <div className="chat-task-result-body">
      {task.result.length > 0 ? <Markdown text={task.result} /> : <p className="chat-task-result-note">The task reported no result</p>}
      {task.subagent && <button type="button" className={`subagent-chip${child ? " is-open" : ""}`} onClick={() => setChild(!child)}><Bot aria-hidden="true" /><span>{child ? "Hide transcript" : "Subagent transcript"}</span></button>}
      {child && task.subagent && <SubagentPanel childKey={task.subagent.key} title={task.subagent.title} />}
    </div>}
  </details>;
}
