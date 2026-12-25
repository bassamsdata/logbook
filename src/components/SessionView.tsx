import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ALargeSmall, ArrowDownToLine, ArrowUpToLine, Bot, Brain, ChevronDown, ChevronLeft, ClipboardCopy, Download, FileText, Folder, GitBranch, Hash, ListCollapse, ListTree, MoreHorizontal, Play, Plus, SquareTerminal } from "lucide-react";
import type { ResumeTargets, SessionDetail } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { copyText, fullTime, relativeTime, tildify } from "../lib/format.ts";
import { updateSettings, useSettings } from "../lib/settings.ts";
import { toast } from "../lib/toast.ts";
import { AgentMark } from "./AgentMark.tsx";
import { Popover } from "./Popover.tsx";
import { TextSizeControl } from "./TextSizeControl.tsx";
import { Transcript } from "./Transcript.tsx";

const LIVE_MS = 3 * 60_000;
const FIRST_CHUNK = 80;
const CHUNK = 160;

export function SessionView({ sessionKey, turn, home, liveTick, query, onBack }: { sessionKey: string; turn: number | null; home: string | null; liveTick: number; query: string; onBack: () => void }) {
  const settings = useSettings();
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(FIRST_CHUNK);
  const view = useRef<HTMLDivElement>(null);
  const stick = useRef(false);
  const loadedKey = useRef<string | null>(null);

  // the first load of a session, and a reload when the index says it changed (live tail)
  useEffect(() => {
    const controller = new AbortController();
    const fresh = loadedKey.current !== sessionKey;
    if (fresh) { setDetail(null); setError(null); }
    api.session(sessionKey, controller.signal).then((next) => {
      if (!fresh && view.current) {
        const v = view.current;
        stick.current = v.scrollHeight - v.scrollTop - v.clientHeight < 80;
      }
      loadedKey.current = sessionKey;
      setDetail((previous) => previous !== null && !fresh && previous.revision === next.revision ? previous : next);
      if (fresh) setLimit(Math.max(FIRST_CHUNK, turn === null ? 0 : turn + 30));
      else setLimit((l) => Math.max(l, next.turns.length));
    }, (e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    return () => controller.abort();
  }, [sessionKey, liveTick]);

  // render a long transcript in chunks, so the first screen shows at once
  const total = detail?.turns.length ?? 0;
  useEffect(() => {
    if (limit >= total) return;
    const id = setTimeout(() => setLimit((l) => Math.min(total, l + CHUNK)), 16);
    return () => clearTimeout(id);
  }, [limit, total]);

  // jump to a turn (from search), else start at the top
  const jumped = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (detail === null || detail.session.key !== sessionKey) return;
    const want = `${sessionKey}#${turn ?? ""}`;
    if (jumped.current === want) return;
    if (turn !== null && limit <= turn) { setLimit(turn + 30); return; }
    jumped.current = want;
    const v = view.current;
    if (v === null) return;
    if (turn === null) { v.scrollTop = 0; return; }
    const node = v.querySelector<HTMLElement>(`:scope > .chat-transcript > [data-turn="${turn}"]`);
    if (node === null) return;
    node.scrollIntoView({ block: "start" });
    // content-visibility estimates sizes: settle once more after layout
    requestAnimationFrame(() => node.scrollIntoView({ block: "start" }));
    node.classList.remove("is-target");
    void node.offsetWidth;
    node.classList.add("is-target");
  }, [detail, sessionKey, turn, limit]);

  // live: stay pinned to the bottom when already there
  useLayoutEffect(() => {
    if (stick.current && view.current) { view.current.scrollTop = view.current.scrollHeight; stick.current = false; }
  }, [detail]);

  useSearchHighlight(view, query, detail, limit);

  const [targets, setTargets] = useState<ResumeTargets | null>(null);
  const loadTargets = useCallback(() => { api.resumeTargets().then(setTargets, () => setTargets({ rex: { available: false, sessions: [] }, terminals: [] })); }, []);
  useEffect(loadTargets, [loadTargets]);

  const resume = useCallback(async (target: string) => {
    updateSettings({ resumeTarget: target });
    try {
      const result = await api.resume(sessionKey, target);
      toast(result.message, !result.ok);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  }, [sessionKey]);

  // delegated clicks inside rendered markdown: copy a code block, unfold a long one
  const onClick = useCallback((event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    const copy = target.closest("[data-copy-code]");
    if (copy) {
      const code = copy.closest(".markdown-code")?.querySelector("code")?.textContent ?? "";
      void copyText(code).then((ok) => toast(ok ? "Code copied" : "Couldn't copy", !ok));
      return;
    }
    const unfold = target.closest("[data-unfold]");
    if (unfold) unfold.closest(".markdown-code")?.classList.add("is-unfolded");
  }, []);

  if (error !== null) return <div className="chat-empty"><p>Couldn't open this session: {error}</p></div>;
  if (detail === null) return <div className="chat-loading">Loading…</div>;

  const { session } = detail;
  const live = session.updated_at !== null && Date.now() - Date.parse(session.updated_at) < LIVE_MS;
  const { rex, terminals } = targets ?? { rex: { available: false, sessions: [] }, terminals: [] };
  const target = resumeTarget(settings.resumeTarget, targets);
  const targetName = target === null ? "" : target === "new" ? "a new Rex session" : target.startsWith("app:") ? terminals.find((app) => `app:${app.id}` === target)!.name : `Rex · ${rex.sessions.find((s) => s.id === target)!.label}`;
  const turns = limit >= detail.turns.length ? detail.turns : detail.turns.slice(0, limit);

  return <>
    <header className="session-head">
      <button type="button" className="icon-button session-back" aria-label="Back to the sessions" title="Sessions" onClick={onBack}><ChevronLeft /></button>
      <div className="session-head-main">
        <h1 className="session-title"><AgentMark agent={session.agent} size={18} /><span title={session.title}>{session.title}</span>{live && <span className="live-dot" title="Active in the last few minutes: updates live" />}</h1>
        <div className="session-meta">
          <span className="session-meta-group">
            <span title={`Profile ${session.profile}`}><span className="pill">{session.profile}</span></span>
            {session.cwd && <span className="session-meta-cwd" title={session.cwd}><Folder aria-hidden="true" /><span>{tildify(session.cwd, home)}</span></span>}
            {session.git_branch && session.git_branch !== "HEAD" && <span><GitBranch aria-hidden="true" />{session.git_branch}</span>}
            {session.model && <span className="session-meta-model" title={session.model}><Bot aria-hidden="true" /><span>{session.model}</span></span>}
          </span>
          <span className="session-meta-group">
            <span title={`Started ${fullTime(session.started_at)}\nLast activity ${fullTime(session.updated_at)}`}>{fullTime(session.started_at)}{session.updated_at && ` · ${ago(session.updated_at)}`}</span>
            <span>{session.turns} {session.turns === 1 ? "prompt" : "prompts"}</span>
            <span><Hash aria-hidden="true" /><button type="button" className="mono" title="Copy the session id" onClick={() => void copyText(session.id).then(() => toast("Session id copied"))}>{session.id.length > 14 ? `${session.id.slice(0, 8)}…` : session.id}</button></span>
          </span>
        </div>
      </div>
      <div className="session-actions">
        <button type="button" className="icon-button session-toggle" aria-pressed={settings.showThinking} title={settings.showThinking ? "Hide thinking" : "Show thinking"} onClick={() => updateSettings({ showThinking: !settings.showThinking })}><Brain /></button>
        <button type="button" className="icon-button session-toggle" aria-pressed={settings.expandWork} title={settings.expandWork ? "Fold tool calls" : "Unfold tool calls"} onClick={() => updateSettings({ expandWork: !settings.expandWork })}>{settings.expandWork ? <ListCollapse /> : <ListTree />}</button>
        {detail.children.length > 0 && <Popover trigger={({ toggle, open }) => <button type="button" className="btn btn-ghost" aria-expanded={open} onClick={toggle}><Bot /><span className="btn-label">{detail.children.length} sub</span></button>}>
          {(close) => <>
            <div className="menu-heading">Subagent sessions</div>
            {detail.children.map((child) => <a key={child.key} className="menu-item" href={`#/s/${encodeURIComponent(child.key)}`} onClick={close}>
              <AgentMark agent={child.agent} size={14} /><span className="menu-item-main">{child.title}</span><span className="menu-item-hint">{child.turns}</span>
            </a>)}
          </>}
        </Popover>}
        {target !== null ? <Popover className="split-button" onOpen={loadTargets} trigger={({ toggle, open }) => <>
          <button type="button" className="btn btn-primary split-main" title={`Resume in ${targetName}:\n${detail.resume_command}`} onClick={() => void resume(target)}><Play /><span className="btn-label">Resume</span></button>
          <button type="button" className="btn btn-primary split-toggle" aria-label="Where to resume" aria-expanded={open} onClick={toggle}><ChevronDown /></button>
        </>}>
          {(close) => {
            const item = (id: string, icon: React.ReactNode, name: string) => <button key={id} type="button" className={`menu-item${target === id ? " is-chosen" : ""}`} onClick={() => { close(); void resume(id); }}>
              {icon}<span className="menu-item-main">{name}</span>{target === id && <span className="menu-item-hint">default</span>}
            </button>;
            return <>
              {rex.available && <><div className="menu-heading">Resume in Rex</div>
                {item("new", <Plus />, "New Rex session")}
                {rex.sessions.map((s) => item(s.id, <SquareTerminal />, `New tab in “${s.label}”`))}</>}
              {terminals.length > 0 && <><div className="menu-heading">Resume in a terminal</div>
                {terminals.map((app) => item(`app:${app.id}`, <SquareTerminal />, app.name))}</>}
              <div className="menu-sep" />
              <button type="button" className="menu-item" onClick={() => { close(); void copyText(detail.resume_command).then(() => toast("Resume command copied")); }}><ClipboardCopy /><span className="menu-item-main">Copy resume command</span></button>
              <code className="menu-command">{detail.resume_command}</code>
            </>;
          }}
        </Popover> : targets === null ? <button type="button" className="btn btn-primary" disabled><Play /><span className="btn-label">Resume</span></button>
        : <button type="button" className="btn btn-primary" title={detail.resume_command}
          onClick={() => void copyText(detail.resume_command).then(() => toast(`Copied: ${detail.resume_command}`))}><ClipboardCopy /><span className="btn-label">Copy resume</span></button>}
        <Popover trigger={({ toggle, open }) => <button type="button" className="icon-button" aria-label="More" aria-expanded={open} onClick={toggle}><MoreHorizontal /></button>}>
          {(close) => <>
            <div className="menu-heading">View</div>
            <div className="menu-item menu-row"><ALargeSmall /><span className="menu-item-main">Text size</span><TextSizeControl /></div>
            <button type="button" className="menu-item" onClick={() => { close(); updateSettings({ showThinking: !settings.showThinking }); }}><Brain /><span className="menu-item-main">{settings.showThinking ? "Hide thinking" : "Show thinking"}</span></button>
            <button type="button" className="menu-item" onClick={() => { close(); updateSettings({ expandWork: !settings.expandWork }); }}>{settings.expandWork ? <ListCollapse /> : <ListTree />}<span className="menu-item-main">{settings.expandWork ? "Fold tool calls" : "Unfold tool calls"}</span></button>
            <div className="menu-sep" />
            <div className="menu-heading">Export</div>
            <a className="menu-item" href={api.exportUrl(sessionKey, { tools: true, thinking: false })} download onClick={close}><Download /><span className="menu-item-main">Markdown, with tool calls</span></a>
            <a className="menu-item" href={api.exportUrl(sessionKey, { tools: false, thinking: false })} download onClick={close}><Download /><span className="menu-item-main">Markdown, conversation only</span></a>
            <a className="menu-item" href={api.exportUrl(sessionKey, { tools: true, thinking: settings.showThinking, format: "html" })} download onClick={close}><Download /><span className="menu-item-main">HTML page, with tool calls</span></a>
            <a className="menu-item" href={api.exportUrl(sessionKey, { tools: false, thinking: false, format: "html" })} download onClick={close}><Download /><span className="menu-item-main">HTML page, conversation only</span></a>
            <button type="button" className="menu-item" onClick={() => { close(); void copyFetched(api.exportUrl(sessionKey, { tools: false, thinking: false })); }}><FileText /><span className="menu-item-main">Copy conversation as Markdown</span></button>
            <div className="menu-sep" />
            <button type="button" className="menu-item" onClick={() => { close(); void copyText(detail.resume_command).then(() => toast("Resume command copied")); }}><ClipboardCopy /><span className="menu-item-main">Copy resume command</span></button>
            <button type="button" className="menu-item" onClick={() => { close(); void copyText(session.path).then(() => toast("Transcript path copied")); }}><ClipboardCopy /><span className="menu-item-main">Copy transcript path</span></button>
            {session.cwd && <button type="button" className="menu-item" onClick={() => { close(); void copyText(session.cwd!).then(() => toast("Working directory copied")); }}><Folder /><span className="menu-item-main">Copy working directory</span></button>}
            {session.parent_key && <a className="menu-item" href={`#/s/${encodeURIComponent(session.parent_key)}`} onClick={close}><Bot /><span className="menu-item-main">Open the parent session</span></a>}
          </>}
        </Popover>
      </div>
    </header>
    <div className={`chat-scroller${settings.markFinal ? " mark-final" : ""}`}>
      <div ref={view} className="chat-view" onClick={onClick}>
        {detail.turns.length === 0 ? <div className="chat-empty">This session has no messages.</div> : <>
          <Transcript sessionKey={sessionKey} turns={turns} showThinking={settings.showThinking} expandWork={settings.expandWork} />
          {turns.length === detail.turns.length && <p className="chat-end">{live ? "Live: new messages appear here" : `End of session · ${fullTime(session.updated_at)}`}</p>}
        </>}
      </div>
      <div className="scroll-buttons">
        <button type="button" className="icon-button" title="Top" aria-label="Scroll to top" onClick={() => view.current?.scrollTo({ top: 0 })}><ArrowUpToLine /></button>
        <button type="button" className="icon-button" title="Latest" aria-label="Scroll to the latest message" onClick={() => { setLimit(detail.turns.length); requestAnimationFrame(() => view.current?.scrollTo({ top: view.current.scrollHeight })); }}><ArrowDownToLine /></button>
      </div>
    </div>
  </>;
}

/** Where Resume goes: the place chosen last, while it is still there; else Rex, else the first terminal, else nowhere (copy). */
function resumeTarget(chosen: string, targets: ResumeTargets | null): string | null {
  if (targets === null) return null;
  const { rex, terminals } = targets;
  if (chosen.startsWith("app:") ? terminals.some((app) => `app:${app.id}` === chosen) : rex.available && (chosen === "new" || rex.sessions.some((s) => s.id === chosen))) return chosen;
  return rex.available ? "new" : terminals[0] !== undefined ? `app:${terminals[0].id}` : null;
}

function ago(iso: string): string {
  const r = relativeTime(iso);
  return r === "now" ? "just now" : /^\d+[mhd]$/.test(r) ? `${r} ago` : `last active ${r}`;
}

async function copyFetched(url: string): Promise<void> {
  try {
    // ClipboardItem with a promise keeps the click's user activation through the fetch (Safari)
    const blob = fetch(url).then((r) => r.text()).then((text) => new Blob([text], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    toast("Conversation copied as Markdown");
  } catch {
    const text = await fetch(url).then((r) => r.text());
    toast((await copyText(text)) ? "Conversation copied as Markdown" : "Couldn't copy", false);
  }
}

/** Marks the search's words in the open transcript (CSS Custom Highlight API, where the browser has it). */
function useSearchHighlight(view: React.RefObject<HTMLDivElement | null>, query: string, detail: SessionDetail | null, limit: number) {
  const words = useMemo(() => query.toLowerCase().match(/"[^"]+"|[^\s"]+/g)?.filter((w) => !w.startsWith("-")).map((w) => w.replace(/"/g, "")).filter((w) => w.length > 1) ?? [], [query]);
  useEffect(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HighlightCtor = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (registry === undefined || HighlightCtor === undefined) return;
    registry.delete("logbook-search");
    const root = view.current;
    if (root === null || words.length === 0) return;
    const id = setTimeout(() => {
      const ranges: Range[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null && ranges.length < 2000; node = walker.nextNode()) {
        const text = node.textContent?.toLowerCase() ?? "";
        for (const word of words) {
          let at = text.indexOf(word);
          while (at >= 0 && ranges.length < 2000) {
            const range = new Range();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            ranges.push(range);
            at = text.indexOf(word, at + word.length);
          }
        }
      }
      registry.set("logbook-search", new HighlightCtor(...ranges));
    }, 120);
    return () => { clearTimeout(id); registry.delete("logbook-search"); };
  }, [view, words, detail, limit]);
}
