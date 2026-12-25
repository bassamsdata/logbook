import type { AgentKind, IndexStatus, Profile, ResumeTargets, SessionDetail, SessionSummary } from "../../shared/types.ts";

export type ProfileInfo = Profile & { sessions: number };

/** what the server says of a folder someone wants to add */
export type ProfileCheck = { ok: true; home: string; label: string; command: string; sessions: number } | { ok: false; reason: string };

export interface SearchGroup {
  key: string;
  title: string;
  agent: SessionSummary["agent"];
  profile: string;
  project: string | null;
  updated_at: string | null;
  hits: { turn: number; role: "user" | "assistant"; snippet: string }[];
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<T>;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok && (data as { message?: string }).message === undefined) throw new Error(data.error ?? `${response.status}`);
  return data;
}

export const api = {
  sessions: () => get<SessionSummary[]>("/api/sessions"),
  profiles: () => get<ProfileInfo[]>("/api/profiles"),
  session: (key: string, signal?: AbortSignal) => get<SessionDetail>(`/api/session?key=${encodeURIComponent(key)}`, signal),
  output: (key: string, ref: string) => get<{ output: string }>(`/api/output?key=${encodeURIComponent(key)}&ref=${encodeURIComponent(ref)}`),
  search: (q: string, signal?: AbortSignal) => get<SearchGroup[]>(`/api/search?q=${encodeURIComponent(q)}`, signal),
  status: () => get<IndexStatus>("/api/status"),
  resumeTargets: () => get<ResumeTargets>("/api/resume-targets"),
  resume: (key: string, target: string) => post<{ ok: boolean; message: string }>("/api/resume", { key, target }),
  saveProfile: (change: Partial<Profile> & { id: string }) => post<{ ok: boolean }>("/api/profiles", change),
  checkProfile: (agent: AgentKind, home: string) => post<ProfileCheck>("/api/profiles/check", { agent, home }),
  addProfile: (entry: { agent: AgentKind; home: string; label: string; command: string }) => post<{ ok: boolean; id: string }>("/api/profiles/add", entry),
  forgetProfile: (id: string) => post<{ ok: boolean }>("/api/profiles/forget", { id }),
  reindex: () => post<{ ok: boolean }>("/api/reindex", {}),
  imageUrl: (key: string, ref: string) => `/api/image?key=${encodeURIComponent(key)}&ref=${encodeURIComponent(ref)}`,
  phone: () => get<{ available: boolean; serving: boolean; url: string | null }>("/api/phone"),
  exportUrl: (key: string, opts: { tools: boolean; thinking: boolean; format?: "md" | "html" }) => `/api/export?key=${encodeURIComponent(key)}&tools=${opts.tools ? 1 : 0}&thinking=${opts.thinking ? 1 : 0}${opts.format === "html" ? "&format=html" : ""}`,
};
