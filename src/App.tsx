import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelLeft } from "lucide-react";
import type { IndexStatus, SessionSummary } from "../shared/types.ts";
import { AgentMark } from "./components/AgentMark.tsx";
import { SessionView } from "./components/SessionView.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { api, type ProfileInfo, type SearchGroup } from "./lib/api.ts";
import { updateSettings, useSettings } from "./lib/settings.ts";
import { toast, useToasts } from "./lib/toast.ts";

interface Route { key: string | null; turn: number | null }

function parseHash(): Route {
  const match = /^#\/s\/([^/]+)(?:\/t\/(\d+))?/.exec(location.hash);
  return match ? { key: decodeURIComponent(match[1]!), turn: match[2] === undefined ? null : Number(match[2]) } : { key: null, turn: null };
}

export function App() {
  const settings = useSettings();
  const [route, setRoute] = useState<Route>(parseHash);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get("q") ?? "");
  const [results, setResults] = useState<SearchGroup[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [liveTick, setLiveTick] = useState(0);
  const filter = useMemo(() => new Set(settings.profileFilter), [settings.profileFilter]);
  const searchRef = useRef<HTMLInputElement>(null);
  const order = useRef<string[]>([]);
  const routeRef = useRef(route);
  routeRef.current = route;

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const loadSessions = useCallback(() => { api.sessions().then(setSessions, (e: unknown) => toast(`Couldn't load sessions: ${String(e)}`, true)); }, []);
  const loadProfiles = useCallback(() => { api.profiles().then(setProfiles, () => undefined); }, []);
  useEffect(() => {
    loadSessions();
    loadProfiles();
    api.status().then((s) => { setStatus(s); setHome(s.home ?? null); }, () => undefined);
  }, [loadSessions, loadProfiles]);

  // live: the server says which sessions changed
  useEffect(() => {
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const events = new EventSource("/api/events");
    events.addEventListener("status", (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as IndexStatus;
      setStatus((previous) => {
        if (previous?.indexing && !next.indexing) { loadSessions(); loadProfiles(); }
        return next;
      });
    });
    events.addEventListener("changed", (event) => {
      const { keys } = JSON.parse((event as MessageEvent<string>).data) as { keys: string[] };
      clearTimeout(refresh);
      refresh = setTimeout(() => { loadSessions(); loadProfiles(); }, 400);
      const open = routeRef.current.key;
      if (open !== null && keys.some((key) => key === open || key.startsWith(`${open}/`))) setLiveTick((t) => t + 1);
    });
    return () => { clearTimeout(refresh); events.close(); };
  }, [loadSessions, loadProfiles]);

  // full-text search, debounced
  useEffect(() => {
    const q = query.trim();
    const url = new URL(location.href);
    if (q) url.searchParams.set("q", q); else url.searchParams.delete("q");
    history.replaceState(null, "", url);
    if (q.length === 0) { setResults(null); setSearching(false); return; }
    const controller = new AbortController();
    setSearching(true);
    const id = setTimeout(() => {
      api.search(q, controller.signal).then((r) => { setResults(r); setSearching(false); }, (e: unknown) => {
        if (controller.signal.aborted) return;
        setSearching(false);
        setResults([]);
        toast(`Search failed: ${e instanceof Error ? e.message : String(e)}`, true);
      });
    }, 180);
    return () => { clearTimeout(id); controller.abort(); };
  }, [query]);

  const open = useCallback((key: string, turn?: number) => {
    const hash = `#/s/${encodeURIComponent(key)}${turn === undefined ? "" : `/t/${turn}`}`;
    if (location.hash === hash) setRoute(parseHash()); else location.hash = hash;
    if (matchMedia("(max-width: 800px)").matches) setSidebarOpen(false);
  }, []);

  const onOrder = useCallback((keys: string[]) => { order.current = keys; }, []);

  // keyboard: / or ⌘K searches, j/k (or ⌥↓/⌥↑) walk the list, [ toggles the sidebar
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable);
      if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (!typing && event.key === "/")) {
        event.preventDefault();
        setSidebarOpen(true);
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (typing && event.key === "ArrowDown" && event.target === searchRef.current && order.current[0]) { event.preventDefault(); open(order.current[0]); return; }
      if (typing || event.metaKey || event.ctrlKey) return;
      const step = event.key === "j" || (event.altKey && event.key === "ArrowDown") ? 1 : event.key === "k" || (event.altKey && event.key === "ArrowUp") ? -1 : 0;
      if (step !== 0) {
        const list = order.current;
        const at = routeRef.current.key === null ? -1 : list.indexOf(routeRef.current.key);
        const next = list[Math.max(0, Math.min(list.length - 1, at + step))];
        if (next) { event.preventDefault(); open(next); }
      } else if (event.key === "[") setSidebarOpen((o) => !o);
      else if (event.key === ",") setSettingsOpen(true);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [open]);

  const onFilter = useCallback((next: Set<string>) => updateSettings({ profileFilter: [...next] }), []);
  const reindex = useCallback(() => { api.reindex().then(() => toast("Rescanning every profile…"), (e: unknown) => toast(String(e), true)); }, []);

  return <div className={`app${sidebarOpen ? "" : " sidebar-hidden"}`}>
    <Sidebar ref={searchRef} sessions={sessions} profiles={profiles} status={status} current={route.key} query={query} onQuery={setQuery}
      results={results} searching={searching} onOpen={open} onSettings={() => setSettingsOpen(true)} onReindex={reindex}
      filter={filter} onFilter={onFilter} onOrder={onOrder} />
    <SidebarResize />
    <main className="main">
      {!sidebarOpen && <button type="button" className="icon-button sidebar-show" title="Show the sidebar ([)" aria-label="Show the sidebar" onClick={() => setSidebarOpen(true)}><PanelLeft /></button>}
      {route.key === null
        ? <Home sessions={sessions} profiles={profiles} status={status} onFilter={onFilter} onOpen={open} />
        : <SessionView key={route.key} sessionKey={route.key} turn={route.turn} home={home} liveTick={liveTick} query={query} />}
    </main>
    {settingsOpen && <SettingsDialog profiles={profiles} onClose={() => setSettingsOpen(false)} onProfilesChanged={() => { loadProfiles(); setTimeout(loadSessions, 800); }} />}
    <Toasts />
  </div>;
}

function SidebarResize() {
  const [dragging, setDragging] = useState(false);
  return <div className={`sidebar-resize${dragging ? " is-dragging" : ""}`} role="separator" aria-orientation="vertical" aria-label="Resize the sidebar"
    style={{ left: `calc(var(--sidebar-w) - 3px)`, position: "fixed" }}
    onDoubleClick={() => updateSettings({ sidebarWidth: 340 })}
    onPointerDown={(event) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
      const move = (e: PointerEvent) => updateSettings({ sidebarWidth: Math.round(Math.max(240, Math.min(640, e.clientX))) });
      const up = () => { setDragging(false); removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    }} />;
}

function Home({ sessions, profiles, status, onFilter, onOpen }: { sessions: SessionSummary[]; profiles: ProfileInfo[]; status: IndexStatus | null; onFilter: (f: Set<string>) => void; onOpen: (key: string) => void }) {
  const latest = sessions[0];
  return <div className="home">
    <div className="home-card">
      <h1>Logbook</h1>
      <p>Every session from Claude Code, Codex, Pi and OpenCode, read straight from their files on this machine. Nothing is sent to a model: open one to read it, and resume it in Rex only when you mean to.</p>
      <div className="home-stats">
        {profiles.filter((p) => p.enabled).map((p) => <button key={p.id} type="button" className="home-stat" title={p.home} onClick={() => onFilter(new Set([p.id]))}>
          <AgentMark agent={p.agent} size={22} /><span><strong>{p.sessions.toLocaleString()}</strong><span className="label">{p.label}</span></span>
        </button>)}
      </div>
      {latest && <p>Latest: <a href={`#/s/${encodeURIComponent(latest.key)}`} onClick={(e) => { e.preventDefault(); onOpen(latest.key); }}>{latest.title}</a></p>}
      {status?.indexing && <p>Indexing {status.done.toLocaleString()} of {status.total.toLocaleString()}…</p>}
      <div className="home-keys">
        <span className="kbd">/</span><span>Search every session (⌘K works too)</span>
        <span className="kbd">j</span><span>Next session · <span className="kbd">k</span> previous</span>
        <span className="kbd">[</span><span>Hide or show the sidebar</span>
        <span className="kbd">,</span><span>Settings: themes, profiles</span>
      </div>
    </div>
  </div>;
}

function Toasts() {
  const toasts = useToasts();
  return <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast${t.error ? " is-error" : ""}`}>{t.text}</div>)}</div>;
}

