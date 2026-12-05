import { forwardRef, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, LoaderCircle, RefreshCw, Search, Settings2, X } from "lucide-react";
import type { IndexStatus, SessionSummary } from "../../shared/types.ts";
import type { ProfileInfo, SearchGroup } from "../lib/api.ts";
import { dayGroup, relativeTime } from "../lib/format.ts";
import { updateSettings, useSettings } from "../lib/settings.ts";
import { AgentMark } from "./AgentMark.tsx";

interface SidebarProps {
  sessions: SessionSummary[];
  profiles: ProfileInfo[];
  status: IndexStatus | null;
  current: string | null;
  query: string;
  onQuery: (query: string) => void;
  results: SearchGroup[] | null;
  searching: boolean;
  onOpen: (key: string, turn?: number) => void;
  onSettings: () => void;
  onReindex: () => void;
  filter: Set<string>;
  onFilter: (filter: Set<string>) => void;
  /** visible session keys in list order, for j/k */
  onOrder: (keys: string[]) => void;
}

export const Sidebar = forwardRef<HTMLInputElement, SidebarProps>(function Sidebar(props, searchRef) {
  const { sessions, profiles, status, current, query, onQuery, results, searching, onOpen, onSettings, onReindex, filter, onFilter, onOrder } = props;
  const settings = useSettings();
  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const visible = useMemo(() => sessions.filter((s) => filter.size === 0 || filter.has(s.profile)), [sessions, filter]);
  const trimmed = query.trim();

  const titleMatches = useMemo(() => {
    if (trimmed.length === 0) return [];
    const words = trimmed.toLowerCase().split(/\s+/).filter((w) => !w.startsWith("-") && w.length > 0).map((w) => w.replace(/^"|"$/g, ""));
    return visible.filter((s) => {
      const hay = `${s.title}\n${s.first_prompt}\n${s.project ?? ""}\n${s.cwd ?? ""}\n${s.id}\n${s.git_branch ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }).slice(0, 40);
  }, [trimmed, visible]);

  const groups = useMemo(() => {
    if (trimmed.length > 0) return [];
    const out: { name: string; items: SessionSummary[] }[] = [];
    const byName = new Map<string, SessionSummary[]>();
    for (const session of visible) {
      const name = settings.groupBy === "date" ? dayGroup(session.updated_at) : settings.groupBy === "project" ? (session.project ?? "No project") : "All sessions";
      let items = byName.get(name);
      if (items === undefined) { items = []; byName.set(name, items); out.push({ name, items }); }
      items.push(session);
    }
    if (settings.groupBy === "project") out.sort((a, b) => (b.items[0]?.updated_at ?? "").localeCompare(a.items[0]?.updated_at ?? ""));
    return out;
  }, [visible, trimmed, settings.groupBy]);

  const searchGroups = useMemo(() => (results ?? []).filter((g) => filter.size === 0 || filter.has(g.profile)), [results, filter]);

  useEffect(() => {
    onOrder(trimmed.length > 0
      ? [...titleMatches.map((s) => s.key), ...searchGroups.map((g) => g.key).filter((k) => !titleMatches.some((s) => s.key === k))]
      : groups.flatMap((g) => g.items.map((s) => s.key)));
  }, [groups, titleMatches, searchGroups, trimmed, onOrder]);

  const [limit, setLimit] = useState(400);
  useEffect(() => setLimit(400), [filter, settings.groupBy]);

  const counted = profiles.filter((p) => p.enabled && p.sessions > 0);
  const toggle = (id: string, only: boolean) => {
    const nextFilter = new Set(only ? [] : filter);
    if (only) { if (!(filter.size === 1 && filter.has(id))) nextFilter.add(id); }
    else if (nextFilter.has(id)) nextFilter.delete(id); else nextFilter.add(id);
    onFilter(nextFilter);
  };

  let shown = 0;
  return <aside className="sidebar">
    <div className="sidebar-head">
      <a className="brand" href="#/"><BookOpen aria-hidden="true" />Logbook</a>
      {status?.indexing ? <span className="index-status" title="Indexing sessions"><LoaderCircle aria-hidden="true" />{status.done}/{status.total}</span> : null}
      <button type="button" className="icon-button" title="Settings" aria-label="Settings" onClick={onSettings}><Settings2 /></button>
    </div>
    <div className="sidebar-search">
      <Search className="search-icon" aria-hidden="true" />
      <input ref={searchRef} className="search-input" type="search" placeholder="Search all sessions…" value={query} spellCheck={false}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { onQuery(""); event.currentTarget.blur(); } }} />
      {query.length > 0
        ? <button type="button" className="icon-button search-clear" aria-label="Clear search" onClick={() => onQuery("")}><X /></button>
        : <span className="kbd search-kbd">/</span>}
    </div>
    {counted.length > 1 && <div className="filters" role="toolbar" aria-label="Profiles">
      {counted.map((profile) => <button key={profile.id} type="button" className="filter-chip" aria-pressed={filter.has(profile.id)}
        title={`${profile.label} · ${profile.home}\nClick to toggle · ⌥-click to show only this`}
        onClick={(event) => toggle(profile.id, event.altKey)}>
        <AgentMark agent={profile.agent} size={12} />{profile.id}<span className="filter-chip-count">{profile.sessions}</span>
      </button>)}
    </div>}
    {trimmed.length === 0 && <div className="list-toolbar">
      <span>{visible.length.toLocaleString()} sessions</span>
      <div className="segmented" role="group" aria-label="Group by">
        {(["date", "project", "none"] as const).map((g) => <button key={g} type="button" aria-pressed={settings.groupBy === g} onClick={() => updateSettings({ groupBy: g })}>{g === "none" ? "flat" : g}</button>)}
      </div>
    </div>}
    <nav className="session-list" aria-label="Sessions">
      {trimmed.length > 0 ? <>
        {titleMatches.length > 0 && <>
          <div className="list-group-head">Sessions<span className="count">{titleMatches.length}</span></div>
          {titleMatches.map((s) => <SessionRow key={s.key} session={s} profile={profileById.get(s.profile)?.id ?? s.profile} current={s.key === current} onOpen={onOpen} />)}
        </>}
        <div className="list-group-head">In conversations{searching ? <LoaderCircle className="spin-inline" width={12} height={12} /> : null}<span className="count">{results === null ? "" : searchGroups.length}</span></div>
        {searchGroups.map((group) => <SearchResult key={group.key} group={group} current={group.key === current} onOpen={onOpen} />)}
        {results !== null && !searching && searchGroups.length === 0 && titleMatches.length === 0 && <p className="list-empty">Nothing matches “{trimmed}”.<br />Words match as prefixes; use "quotes" for a phrase, -word to exclude.</p>}
      </> : <>
        {groups.map((group) => {
          if (shown >= limit) return null;
          const items = group.items.slice(0, limit - shown);
          shown += items.length;
          return <section key={group.name}>
            {settings.groupBy !== "none" && <div className="list-group-head" title={group.name}><span className="group-name">{group.name}</span><span className="count">{group.items.length}</span></div>}
            {items.map((s) => <SessionRow key={s.key} session={s} profile={s.profile} current={s.key === current} onOpen={onOpen} showProject={settings.groupBy !== "project"} />)}
          </section>;
        })}
        {visible.length > limit && <button type="button" className="btn btn-ghost list-more" onClick={() => setLimit(limit + 600)}>Show more ({(visible.length - limit).toLocaleString()} left)</button>}
        {visible.length === 0 && <p className="list-empty">{sessions.length === 0 ? (status?.indexing ? "Indexing your sessions…" : "No sessions found yet.") : "No sessions in the chosen profiles."}</p>}
      </>}
    </nav>
    <div className="sidebar-foot">
      <span>{status ? `${status.sessions.toLocaleString()} indexed` : ""}</span>
      <span className="spacer" />
      <button type="button" className="icon-button" title="Rescan every profile now" aria-label="Rescan" onClick={onReindex}><RefreshCw /></button>
    </div>
  </aside>;
});

const SessionRow = memo(function SessionRow({ session, profile, current, onOpen, showProject = true }: { session: SessionSummary; profile: string; current: boolean; onOpen: (key: string) => void; showProject?: boolean }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => { if (current) ref.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  const defaultProfile = profile === session.agent;
  return <a ref={ref} className="session-row" href={`#/s/${encodeURIComponent(session.key)}`} aria-current={current ? "page" : undefined}
    title={`${session.title}\n${session.cwd ?? ""}`} onClick={(event) => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); onOpen(session.key); } }}>
    <AgentMark agent={session.agent} size={16} />
    <span className="session-row-title">{session.title}</span>
    <span className="session-row-time">{relativeTime(session.updated_at)}</span>
    <span className="session-row-meta">
      {!defaultProfile && <span className="profile-tag">{profile}</span>}
      {showProject && session.project && <span>{session.project}</span>}
      {session.git_branch && session.git_branch !== "HEAD" && <span className="dim">⎇ {session.git_branch}</span>}
      <span className="dim">· {session.turns} {session.turns === 1 ? "prompt" : "prompts"}</span>
      {session.children > 0 && <span className="dim">· {session.children} sub</span>}
    </span>
  </a>;
});

function Snippet({ text }: { text: string }): ReactNode {
  // \u0001 … \u0002 mark the matched words (server: FTS snippet())
  const parts = text.split(/(\u0001[^\u0002]*\u0002)/);
  return <>{parts.map((part, i) => part.startsWith("\u0001") ? <mark key={i}>{part.slice(1, -1)}</mark> : part)}</>;
}

function SearchResult({ group, current, onOpen }: { group: SearchGroup; current: boolean; onOpen: (key: string, turn?: number) => void }) {
  const [all, setAll] = useState(false);
  const hits = all ? group.hits : group.hits.slice(0, 3);
  return <div className="search-group">
    <a className="session-row" href={`#/s/${encodeURIComponent(group.key)}`} aria-current={current ? "page" : undefined}
      onClick={(event) => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); onOpen(group.key, group.hits[0]?.turn); } }}>
      <AgentMark agent={group.agent} size={16} />
      <span className="session-row-title">{group.title}</span>
      <span className="session-row-time">{relativeTime(group.updated_at)}</span>
      <span className="session-row-meta">{group.profile !== group.agent && <span className="profile-tag">{group.profile}</span>}{group.project && <span>{group.project}</span>}<span className="dim">· {group.hits.length}{group.hits.length >= 20 ? "+" : ""} {group.hits.length === 1 ? "match" : "matches"}</span></span>
    </a>
    {hits.map((hit, i) => <button key={i} type="button" className="search-hit" onClick={() => onOpen(group.key, hit.turn)}>
      <span className="search-hit-role">{hit.role === "user" ? "you" : "agent"}</span><Snippet text={hit.snippet} />
    </button>)}
    {!all && group.hits.length > 3 && <button type="button" className="search-hit search-more" onClick={() => setAll(true)}>{group.hits.length - 3} more…</button>}
  </div>;
}
