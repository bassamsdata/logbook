import type { AgentKind, ConversationTurn, Profile } from "../../shared/types.ts";

/** One session as stored: a transcript file, or a row of OpenCode's database. */
export interface SessionUnit {
  id: string;
  path: string;
  /** changes whenever the session's content changes (size and mtime, or a row's update time) */
  version: string;
  size: number;
  /** the parent session's id, for a subagent's own transcript */
  parentId?: string;
  /** what listing already knows of the session, so a reader needn't look it up again */
  hint?: Record<string, unknown>;
}

export interface SessionMeta {
  title: string | null;
  first_prompt: string;
  cwd: string | null;
  git_branch: string | null;
  model: string | null;
  started_at: string | null;
  updated_at: string | null;
  parent_id: string | null;
}

export interface ParsedSession {
  meta: SessionMeta;
  turns: ConversationTurn[];
  /** pictures by the ref their image parts carry: base64 bytes, kept out of the page */
  images: Map<string, { media_type: string; data: string }>;
}

export interface Source {
  agent: AgentKind;
  /** every session of a profile, cheaply: no transcript is parsed */
  list(profile: Profile): SessionUnit[];
  /** the whole session */
  read(profile: Profile, unit: SessionUnit, keyOf: (id: string) => string): ParsedSession;
  /** the paths whose changes mean a profile's sessions changed, for watching */
  watchRoots(profile: Profile): string[];
}

export const emptyMeta = (): SessionMeta => ({
  title: null, first_prompt: "", cwd: null, git_branch: null, model: null, started_at: null, updated_at: null, parent_id: null,
});
