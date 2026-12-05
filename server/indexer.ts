/**
 * The index: one row per session (what the list shows) and one full-text document per turn
 * (what search finds), in SQLite under ~/.cache/logbook. A session is parsed again only when
 * its version (file size and time, or a row's update time) changed since it was indexed.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ConversationTurn, IndexStatus, Profile, SearchHit, SessionSummary } from "../shared/types.ts";
import { CACHE_DIR } from "./profiles.ts";
import { SOURCES } from "./sources/index.ts";
import type { ParsedSession, SessionUnit } from "./sources/types.ts";
import { projectName } from "./util.ts";

const SCHEMA = 4;

export interface StoredSession extends SessionSummary { unit: SessionUnit }

type Row = {
  key: string; profile: string; agent: string; id: string; version: string; path: string; size: number; unit: string;
  title: string; first_prompt: string; cwd: string | null; project: string | null; git_branch: string | null; model: string | null;
  started_at: string | null; updated_at: string | null; turns: number; parent_key: string | null; children?: number;
};

export const keyOf = (profile: string, id: string): string => `${profile}:${id}`;

export class Index {
  readonly db: Database;
  status: IndexStatus = { indexing: false, done: 0, total: 0, sessions: 0, last_indexed_at: null };
  private running: Promise<string[]> | null = null;
  private again = false;

  constructor(path = join(CACHE_DIR, "index.db")) {
    mkdirSync(CACHE_DIR, { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const version = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
    if (version !== SCHEMA) {
      this.db.exec("DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS docs;");
      this.db.exec(`PRAGMA user_version = ${SCHEMA}`);
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (
      key TEXT PRIMARY KEY, profile TEXT NOT NULL, agent TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL,
      path TEXT NOT NULL, size INTEGER NOT NULL, unit TEXT NOT NULL, title TEXT NOT NULL, first_prompt TEXT NOT NULL,
      cwd TEXT, project TEXT, git_branch TEXT, model TEXT, started_at TEXT, updated_at TEXT, turns INTEGER NOT NULL, parent_key TEXT)`);
    this.db.exec("CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_key)");
    this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(key UNINDEXED, turn UNINDEXED, role UNINDEXED, body, tokenize = 'unicode61 remove_diacritics 2')");
    this.status.sessions = this.count();
  }

  private count(): number {
    return this.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sessions WHERE turns > 0").get()?.n ?? 0;
  }

  /**
   * Bring the index up to date with the profiles' sessions; resolves to the keys that changed.
   * Calls while one runs coalesce into one more run after it.
   */
  sync(profiles: Profile[]): Promise<string[]> {
    if (this.running !== null) { this.again = true; return this.running; }
    this.running = (async () => {
      const changed: string[] = [];
      try {
        do {
          this.again = false;
          changed.push(...await this.pass(profiles));
        } while (this.again);
      } finally {
        this.running = null;
      }
      return changed;
    })();
    return this.running;
  }

  private async pass(profiles: Profile[]): Promise<string[]> {
    const known = new Map(this.db.query<{ key: string; version: string }, []>("SELECT key, version FROM sessions").all().map((row) => [row.key, row.version]));
    const work: { profile: Profile; unit: SessionUnit; key: string }[] = [];
    const present = new Set<string>();
    for (const profile of profiles) {
      if (!profile.enabled) continue;
      let units: SessionUnit[] = [];
      try { units = SOURCES[profile.agent].list(profile); } catch (error) { console.warn(`listing ${profile.id} failed:`, error); }
      for (const unit of units) {
        const key = keyOf(profile.id, unit.id);
        present.add(key);
        if (known.get(key) !== unit.version) work.push({ profile, unit, key });
      }
    }
    const gone = [...known.keys()].filter((key) => !present.has(key));
    const changed: string[] = [...gone];
    if (gone.length > 0) {
      const drop = this.db.transaction((keys: string[]) => {
        for (const key of keys) {
          this.db.query("DELETE FROM sessions WHERE key = ?").run(key);
          this.db.query("DELETE FROM docs WHERE key = ?").run(key);
        }
      });
      drop(gone);
    }
    if (work.length === 0) {
      this.status = { ...this.status, sessions: this.count(), last_indexed_at: new Date().toISOString() };
      return changed;
    }
    this.status = { ...this.status, indexing: true, done: 0, total: work.length };
    // the newest first, so what was just used is searchable soonest
    work.sort((a, b) => b.unit.version.localeCompare(a.unit.version));
    let batch: { key: string; profile: Profile; unit: SessionUnit; parsed: ParsedSession }[] = [];
    let since = performance.now();
    const flush = this.db.transaction((items: typeof batch) => { for (const item of items) this.store(item.key, item.profile, item.unit, item.parsed); });
    for (const item of work) {
      try {
        const parsed = SOURCES[item.profile.agent].read(item.profile, item.unit, (id) => keyOf(item.profile.id, id));
        batch.push({ ...item, parsed });
      } catch (error) {
        console.warn(`indexing ${item.key} failed:`, error);
      }
      changed.push(item.key);
      this.status.done++;
      if (performance.now() - since > 40 || batch.length >= 50) {
        flush(batch);
        batch = [];
        // let the server answer between stretches
        await Bun.sleep(0);
        since = performance.now();
      }
    }
    flush(batch);
    this.status = { indexing: false, done: work.length, total: work.length, sessions: this.count(), last_indexed_at: new Date().toISOString() };
    return changed;
  }

  private store(key: string, profile: Profile, unit: SessionUnit, parsed: ParsedSession): void {
    const { meta, turns } = parsed;
    const prompts = turns.filter((turn) => turn.role === "user" && turn.parts.some((part) => part.kind === "text" || part.kind === "image" || part.kind === "shell")).length;
    this.db.query(`INSERT OR REPLACE INTO sessions (key, profile, agent, id, version, path, size, unit, title, first_prompt, cwd, project, git_branch, model, started_at, updated_at, turns, parent_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      key, profile.id, profile.agent, unit.id, unit.version, unit.path, unit.size, JSON.stringify(unit),
      meta.title ?? (meta.first_prompt.slice(0, 100) || "Untitled session"), meta.first_prompt.slice(0, 600),
      meta.cwd, projectName(meta.cwd), meta.git_branch, meta.model, meta.started_at, meta.updated_at, prompts,
      meta.parent_id === null ? null : keyOf(profile.id, meta.parent_id),
    );
    this.db.query("DELETE FROM docs WHERE key = ?").run(key);
    const insert = this.db.query("INSERT INTO docs (key, turn, role, body) VALUES (?, ?, ?, ?)");
    turns.forEach((turn, index) => {
      const body = searchText(turn);
      if (body.length > 0) insert.run(key, index, turn.role, body);
    });
  }

  private summary(row: Row): SessionSummary {
    return {
      key: row.key, profile: row.profile, agent: row.agent as SessionSummary["agent"], id: row.id, title: row.title, first_prompt: row.first_prompt,
      cwd: row.cwd, project: row.project, git_branch: row.git_branch, model: row.model, started_at: row.started_at, updated_at: row.updated_at,
      turns: row.turns, parent_key: row.parent_key, children: row.children ?? 0, path: row.path, size: row.size,
    };
  }

  /** Every top-level session with a conversation, newest first; a child shows only under its parent. */
  list(): SessionSummary[] {
    return this.db.query<Row, []>(`SELECT s.*, (SELECT count(*) FROM sessions c WHERE c.parent_key = s.key AND c.turns > 0) AS children
      FROM sessions s WHERE s.turns > 0 AND (s.parent_key IS NULL OR s.parent_key NOT IN (SELECT key FROM sessions WHERE turns > 0))
      ORDER BY s.updated_at DESC`).all().map((row) => this.summary(row));
  }

  get(key: string): StoredSession | null {
    const row = this.db.query<Row, [string]>(`SELECT s.*, (SELECT count(*) FROM sessions c WHERE c.parent_key = s.key AND c.turns > 0) AS children FROM sessions s WHERE key = ?`).get(key);
    return row === null ? null : { ...this.summary(row), unit: JSON.parse(row.unit) as SessionUnit };
  }

  children(key: string): SessionSummary[] {
    return this.db.query<Row, [string]>("SELECT * FROM sessions WHERE parent_key = ? AND turns > 0 ORDER BY started_at").all(key).map((row) => this.summary(row));
  }

  search(query: string, limit = 400): SearchHit[] {
    const match = ftsQuery(query);
    if (match === null) return [];
    try {
      return this.db.query<Row & { turn: number; role: string; snip: string }, [string, number]>(
        `SELECT d.key, d.turn, d.role, snippet(docs, 3, char(1), char(2), '…', 20) AS snip, s.title, s.agent, s.profile, s.project, s.updated_at
         FROM docs d JOIN sessions s ON s.key = d.key WHERE docs MATCH ? ORDER BY bm25(docs) LIMIT ?`).all(match, limit)
        .map((row) => ({ key: row.key, title: row.title, agent: row.agent as SearchHit["agent"], profile: row.profile, project: row.project, updated_at: row.updated_at, turn: Number(row.turn), role: row.role as SearchHit["role"], snippet: row.snip }));
    } catch {
      return [];
    }
  }
}

/** The searchable words of a turn: what was said, the calls' lines and inputs, and the start of their outputs. */
function searchText(turn: ConversationTurn): string {
  const pieces: string[] = [];
  for (const part of turn.parts) {
    if (part.kind === "text" || part.kind === "thinking" || part.kind === "compact" || part.kind === "notice") pieces.push(part.text);
    else if (part.kind === "shell") pieces.push(part.command, (part.stdout ?? "").slice(0, 2000));
    else if (part.kind === "task_result") for (const task of part.tasks) pieces.push(task.title, task.result.slice(0, 4000));
    else if (part.kind === "tool") pieces.push(part.name, part.summary, part.input.slice(0, 3000), part.output.slice(0, 3000));
  }
  return pieces.join("\n").slice(0, 200_000);
}

/**
 * The person's words as an FTS5 query: each word must appear, as a prefix (`deplo` finds
 * `deploy`); a "quoted phrase" must appear as written; `-word` must not.
 */
export function ftsQuery(input: string): string | null {
  const terms: string[] = [];
  const negated: string[] = [];
  for (const match of input.matchAll(/(-?)"([^"]+)"|(-?)(\S+)/g)) {
    if (match[2] !== undefined) {
      const words = match[2].replace(/"/g, " ").trim();
      if (words) (match[1] ? negated : terms).push(`"${words}"`);
      continue;
    }
    const words = match[4]!.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
    if (words.length === 0) continue;
    const term = words.length === 1 ? `"${words[0]}"*` : `"${words.join(" ")}"`;
    (match[3] ? negated : terms).push(term);
  }
  if (terms.length === 0) return null;
  return terms.join(" AND ") + negated.map((term) => ` NOT ${term}`).join("");
}
