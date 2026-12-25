/**
 * The conversation model every agent's transcript is read into. Ported from Ovis
 * (shared/protocol.ts, MIT, © devswha) and trimmed to what a read-only viewer draws.
 */

export type AgentKind = "claude" | "codex" | "pi" | "opencode";

/** One turn of a conversation: the person's (or the runtime speaking in their seat) or the agent's. */
export interface ConversationTurn {
  role: "user" | "assistant";
  ts: string | null;
  /** last recorded assistant activity in the turn */
  end_ts?: string;
  parts: ConversationPart[];
}

export interface SkillActivity {
  name: string;
  status: "requested" | "loaded" | "failed";
}

export interface ToolPart {
  kind: "tool";
  name: string;
  summary: string;
  input: string;
  output: string;
  error?: boolean;
  /** the agent's own id for the call */
  call_id?: string;
  /** `pending` until the transcript records the call's result */
  state?: "pending" | "ok" | "error";
  /** set when `output` was cut: fetch the whole output by this ref */
  output_ref?: string;
  output_size?: number;
  /** a file edit the agent reported apart from the call's arguments (Codex FileChange) */
  diffs?: { path: string; kind: string; diff: string }[];
  /** a subagent this call started, whose own transcript can be opened */
  subagent?: SubagentRef;
  skill?: SkillActivity;
  images?: ImageRef[];
}

export interface ImageRef {
  media_type: string;
  /** opaque ref for GET /api/image */
  ref: string;
}

export interface SubagentRef {
  /** the session key the child transcript is read by */
  key: string;
  title: string;
  agent_type?: string;
}

export type ConversationPart =
  | { kind: "text"; text: string; phase?: "commentary" | "final_answer"; failed?: true }
  | { kind: "thinking"; text: string }
  | { kind: "skill"; skill: SkillActivity }
  | ToolPart
  | { kind: "image"; media_type: string; ref: string }
  /** the summary a compaction left */
  | { kind: "compact"; text: string }
  /** a message the runtime put in the person's seat: nobody typed it. `stopped` is an Esc stop */
  | { kind: "notice"; text: string; source?: string }
  /** a shell command the person ran without the model (Claude Code's `!`) */
  | { kind: "shell"; command: string; stdout?: string; stderr?: string }
  /** a background subagent/task that ended and reported back */
  | { kind: "task_result"; tasks: TaskResult[] };

export interface TaskResult {
  id: string;
  title: string;
  agent: string | null;
  status: "completed" | "failed" | "cancelled";
  result: string;
  subagent?: SubagentRef;
}

/** A profile: one agent's state directory, and the command that resumes its sessions. */
export interface Profile {
  id: string;
  agent: AgentKind;
  label: string;
  /** the state directory (or database file for OpenCode) */
  home: string;
  /** the shell command that starts this profile's agent (an alias or script name works) */
  command: string;
  /** template for resuming one session: {command}, {id}, {path} and {cwd} are filled in */
  resume: string;
  /** every command found that starts it, for choosing another */
  commands: string[];
  /** found by looking, found and then changed in the config, or added there by hand */
  source: "found" | "changed" | "added";
  enabled: boolean;
}

export interface SessionSummary {
  /** unique across profiles: `${profile}:${id}` */
  key: string;
  profile: string;
  agent: AgentKind;
  id: string;
  title: string;
  first_prompt: string;
  cwd: string | null;
  project: string | null;
  git_branch: string | null;
  model: string | null;
  started_at: string | null;
  updated_at: string | null;
  turns: number;
  /** a child session (subagent) names its parent's key */
  parent_key: string | null;
  /** how many child sessions it has */
  children: number;
  /** the file or db the session was read from */
  path: string;
  size: number;
}

export interface SessionDetail {
  session: SessionSummary;
  turns: ConversationTurn[];
  children: SessionSummary[];
  /** the version the client compares on a live update */
  revision: string;
  resume_command: string;
}

export interface SearchHit {
  key: string;
  title: string;
  agent: AgentKind;
  profile: string;
  project: string | null;
  updated_at: string | null;
  turn: number;
  role: "user" | "assistant";
  snippet: string;
}

export interface IndexStatus {
  indexing: boolean;
  done: number;
  total: number;
  sessions: number;
  last_indexed_at: string | null;
  /** the user's home directory, for showing paths with ~ (GET /api/status only) */
  home?: string;
  /** the running server's version (GET /api/status only) */
  version?: string;
}

export interface RexTarget {
  available: boolean;
  sessions: { id: string; label: string }[];
  reason?: string;
}

export interface TerminalApp { id: string; name: string }

/** Where a session can be resumed from the page: Rex, and the terminal apps on this computer. */
export interface ResumeTargets { rex: RexTarget; terminals: TerminalApp[] }
