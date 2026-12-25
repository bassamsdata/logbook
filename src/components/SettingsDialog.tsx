import { useEffect, useMemo, useState } from "react";
import { CircleCheck, CircleX, Monitor, Moon, Plus, Sun, X } from "lucide-react";
import { renderSVG } from "uqr";
import type { AgentKind } from "../../shared/types.ts";
import { api, type ProfileCheck, type ProfileInfo } from "../lib/api.ts";
import { tildify } from "../lib/format.ts";
import { updateSettings, useSettings } from "../lib/settings.ts";
import { THEMES, type ThemeRow } from "../lib/themes.ts";
import { toast } from "../lib/toast.ts";
import { AgentMark } from "./AgentMark.tsx";
import { Markdown } from "./Markdown.tsx";
import { TextSizeControl } from "./TextSizeControl.tsx";

export type SettingsTab = "appearance" | "profiles" | "phone";

export function SettingsDialog({ profiles, home, tab, onTab, onClose, onProfilesChanged }: { profiles: ProfileInfo[]; home: string | null; tab: SettingsTab; onTab: (tab: SettingsTab) => void; onClose: () => void; onProfilesChanged: () => void }) {
  const settings = useSettings();
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  const dark = THEMES.filter((t) => t.mode === "dark");
  const light = THEMES.filter((t) => t.mode === "light");
  return <div className="modal-scrim" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal settings" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="modal-header">
        <h2 className="modal-title">Settings</h2>
        <Segmented value={tab} options={[["appearance", "Appearance"], ["profiles", "Profiles"], ["phone", "Phone"]]} onChange={onTab} />
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X /></button>
      </div>
      <div className="modal-body">
        {tab === "appearance" && <><section className="settings-section">
          <h3>Text</h3>
          <div className="settings-row">
            <span>Text size</span>
            <TextSizeControl />
          </div>
          <div className="settings-row">
            <span>Text colors<span className="hint">Headings, bold and code in the agent's messages</span></span>
            <Segmented value={settings.textStyle} options={[["colorful", "Colorful"], ["tinted", "Soft"], ["editorial", "Editorial"], ["plain", "Plain"]]} onChange={(textStyle) => updateSettings({ textStyle })} />
          </div>
          <TextSample />
          <Toggle label="Set the final message apart" hint="The summary an agent ends its work with, in a panel of its own" value={settings.markFinal} onChange={(markFinal) => updateSettings({ markFinal })} />
          <Toggle label="Show thinking" hint="The model's reasoning, folded inside the work blocks" value={settings.showThinking} onChange={(showThinking) => updateSettings({ showThinking })} />
          <Toggle label="Unfold tool calls" hint="Open every “Worked for …” block by default" value={settings.expandWork} onChange={(expandWork) => updateSettings({ expandWork })} />
        </section>
        <section className="settings-section">
          <h3>Look</h3>
          <div className="settings-row">
            <span>Mode</span>
            <div className="segmented" role="group">
              {([["system", Monitor, "System"], ["light", Sun, "Light"], ["dark", Moon, "Dark"]] as const).map(([mode, Icon, label]) =>
                <button key={mode} type="button" aria-pressed={settings.mode === mode} onClick={() => updateSettings({ mode })}><Icon />{label}</button>)}
            </div>
          </div>
          <div className="settings-row">
            <span>Density</span>
            <Segmented value={settings.density} options={[["comfortable", "Comfortable"], ["compact", "Compact"]]} onChange={(density) => updateSettings({ density })} />
          </div>
          <div className="settings-row">
            <span>Chat width</span>
            <Segmented value={settings.chatWidth} options={[["narrow", "Narrow"], ["default", "Default"], ["wide", "Wide"], ["full", "Full"]]} onChange={(chatWidth) => updateSettings({ chatWidth })} />
          </div>
          <p className="settings-sub">Dark theme</p>
          <ThemeGrid themes={dark} chosen={settings.darkTheme} onPick={(id) => updateSettings({ darkTheme: id, ...(settings.mode === "light" ? { mode: "dark" } : {}) })} />
          <p className="settings-sub">Light theme</p>
          <ThemeGrid themes={light} chosen={settings.lightTheme} onPick={(id) => updateSettings({ lightTheme: id, ...(settings.mode === "dark" ? { mode: "light" } : {}) })} />
        </section>
        </>}
        {tab === "phone" && <PhoneSection />}
        {tab === "profiles" && <section className="settings-section">
          <p className="settings-intro">Logbook finds each agent's usual folder, others beside it, and any that an alias, function or script of yours starts the agent with. What you change or add here is kept in <code>~/.config/logbook/config.json</code>.</p>
          <div className="profile-table">
            {profiles.map((profile) => <ProfileCard key={profile.id} profile={profile} folder={tildify(profile.home, home)} onSaved={onProfilesChanged} />)}
            <AddProfile userHome={home} onAdded={onProfilesChanged} />
          </div>
        </section>}
      </div>
    </div>
  </div>;
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return <div className="segmented" role="group">{options.map(([v, label]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{label}</button>)}</div>;
}

function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void }) {
  return <div className="settings-row">
    <span>{label}{hint && <span className="hint">{hint}</span>}</span>
    <button type="button" className="switch" role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)} />
  </div>;
}

function ThemeGrid({ themes, chosen, onPick }: { themes: ThemeRow[]; chosen: string; onPick: (id: string) => void }) {
  return <div className="theme-grid">{themes.map((theme) => <button key={theme.id} type="button" className="theme-card" aria-pressed={chosen === theme.id} onClick={() => onPick(theme.id)}>
    <div className="theme-swatch" style={{ border: `1px solid ${theme.border}` }}>
      <div style={{ background: theme.panel }}><i style={{ background: theme.dim, width: "80%" }} /><i style={{ background: theme.dim, width: "60%" }} /><i style={{ background: theme.accent, width: "70%" }} /></div>
      <div style={{ background: theme.bg }}><i style={{ background: theme.text, width: "70%" }} /><i style={{ background: theme.dim, width: "90%" }} /><i style={{ background: theme.elevated, width: "50%", marginLeft: "auto", height: 8, borderRadius: 4 }} /></div>
    </div>
    <span>{theme.name}</span>
  </button>)}</div>;
}

function TextSample() {
  return <div className="text-sample chat-turn-agent" aria-hidden="true">
    <Markdown text={"### The fix is in\nLogin works again. **Restart the server** once, then run `npm test`."} />
  </div>;
}

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const said = (error: unknown): string => error instanceof Error ? error.message : String(error);

function ProfileCard({ profile, folder, onSaved }: { profile: ProfileInfo; folder: string; onSaved: () => void }) {
  const kept = { label: profile.label, command: profile.command, resume: profile.resume };
  const [draft, setDraft] = useState(kept);
  useEffect(() => setDraft(kept), [profile.label, profile.command, profile.resume]);
  const dirty = draft.label !== profile.label || draft.command !== profile.command || draft.resume !== profile.resume;
  const act = async (work: () => Promise<unknown>, done: string) => {
    try { await work(); onSaved(); toast(done); } catch (error) { toast(said(error), true); }
  };
  const save = (change: Partial<ProfileInfo>) => act(() => api.saveProfile({ id: profile.id, ...change }), `Saved ${change.label ?? profile.label}`);
  const field = (name: keyof typeof draft, label: string, title?: string) => <>
    <label htmlFor={`${profile.id}-${name}`} title={title}>{label}</label>
    <input id={`${profile.id}-${name}`} className="input" spellCheck={false} list={name === "command" ? `${profile.id}-commands` : undefined} value={draft[name]} onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} />
  </>;
  return <div className={`profile-card${profile.enabled ? "" : " is-disabled"}`}>
    <div className="profile-card-head">
      <AgentMark agent={profile.agent} size={16} />
      <strong>{profile.label}</strong>
      <span className="dim">{profile.enabled ? plural(profile.sessions, "session") : "hidden"}{profile.source === "added" ? " · added by you" : profile.source === "changed" ? " · changed by you" : ""}</span>
      <button type="button" className="switch" role="switch" aria-checked={profile.enabled} aria-label={`Show ${profile.label}`} title={profile.enabled ? "Hide this profile's sessions" : "Show this profile's sessions"} onClick={() => void save({ enabled: !profile.enabled })} />
    </div>
    <div className="profile-fields">
      {field("label", "Name")}
      {field("command", "Command", "What starts this agent: a command, an alias or a script")}
      <datalist id={`${profile.id}-commands`}>{profile.commands.map((command) => <option key={command} value={command} />)}</datalist>
      {field("resume", "Resume", "{command} {id} {path} {cwd} are filled in")}
      <span className="profile-label">Folder</span>
      <span className="profile-path">{folder}</span>
      {(dirty || profile.source !== "found") && <><span /><span className="profile-actions">
        {dirty && <>
          <button type="button" className="btn btn-primary" onClick={() => void save(draft)}>Save</button>
          <button type="button" className="btn btn-ghost" onClick={() => setDraft(kept)}>Revert</button>
        </>}
        {!dirty && profile.source === "added" && <button type="button" className="btn btn-ghost" title="Its sessions stay where they are" onClick={() => void act(() => api.forgetProfile(profile.id), `Removed ${profile.label} from Logbook`)}>Remove</button>}
        {!dirty && profile.source === "changed" && <button type="button" className="btn btn-ghost" onClick={() => void act(() => api.forgetProfile(profile.id), "Back to what was found")}>Undo my changes</button>}
      </span></>}
    </div>
  </div>;
}

/** What each agent calls the folder, for someone looking for theirs. */
const AGENT_FOLDERS: Record<AgentKind, { name: string; example: string; hint: string }> = {
  claude: { name: "Claude Code", example: "~/.claude-work", hint: "The folder CLAUDE_CONFIG_DIR is set to. It has a “projects” folder in it." },
  codex: { name: "Codex", example: "~/.codex-work", hint: "The folder CODEX_HOME is set to. It has a “sessions” folder in it." },
  pi: { name: "Pi", example: "~/.pi-work/agent", hint: "The folder PI_CODING_AGENT_DIR is set to. It has a “sessions” folder in it." },
  opencode: { name: "OpenCode", example: "~/work/opencode/opencode.db", hint: "Its opencode.db file, or the folder that file is in." },
};

function AddProfile({ userHome, onAdded }: { userHome: string | null; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<AgentKind>("claude");
  const [home, setHome] = useState("");
  const [label, setLabel] = useState("");
  const [command, setCommand] = useState("");
  const [check, setCheck] = useState<ProfileCheck | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    setCheck(null);
    if (home.trim().length === 0) return;
    let current = true;
    const id = setTimeout(() => { api.checkProfile(agent, home).then((found) => { if (current) setCheck(found); }, (error: unknown) => { if (current) setCheck({ ok: false, reason: said(error) }); }); }, 250);
    return () => { current = false; clearTimeout(id); };
  }, [agent, home]);
  const close = () => { setOpen(false); setHome(""); setLabel(""); setCommand(""); };
  if (!open) return <button type="button" className="btn btn-ghost profile-add" onClick={() => setOpen(true)}><Plus />Add a profile</button>;
  const { example, hint } = AGENT_FOLDERS[agent];
  const found = check?.ok === true ? check : null;
  return <form className="profile-card" onSubmit={(event) => {
    event.preventDefault();
    if (found === null || adding) return;
    setAdding(true);
    api.addProfile({ agent, home, label: label.trim() || found.label, command: command.trim() || found.command })
      .then(() => { toast(`Added ${label.trim() || found.label}`); close(); onAdded(); }, (error: unknown) => toast(said(error), true)).finally(() => setAdding(false));
  }}>
    <div className="profile-card-head"><strong>Add a profile</strong></div>
    <div className="profile-agents segmented" role="group" aria-label="Agent">
      {(Object.keys(AGENT_FOLDERS) as AgentKind[]).map((kind) => <button key={kind} type="button" aria-pressed={agent === kind} onClick={() => setAgent(kind)}><AgentMark agent={kind} size={14} />{AGENT_FOLDERS[kind].name}</button>)}
    </div>
    <div className="profile-fields">
      <label htmlFor="add-home">Folder</label>
      <input id="add-home" className="input" autoFocus spellCheck={false} autoCapitalize="off" placeholder={example} value={home} aria-describedby="add-home-note" onChange={(e) => setHome(e.target.value)} />
      <span /><p id="add-home-note" className={`profile-note${check === null ? "" : check.ok ? " is-ok" : " is-bad"}`} role="status">
        {check === null ? hint : check.ok ? <><CircleCheck aria-hidden="true" />{plural(check.sessions, "session")} in {tildify(check.home, userHome)}</> : <><CircleX aria-hidden="true" />{check.reason}</>}
      </p>
      <label htmlFor="add-label">Name</label>
      <input id="add-label" className="input" placeholder={found?.label ?? AGENT_FOLDERS[agent].name} value={label} onChange={(e) => setLabel(e.target.value)} />
      <label htmlFor="add-command" title="What starts this agent: a command, an alias or a script">Command</label>
      <input id="add-command" className="input" spellCheck={false} autoCapitalize="off" placeholder={found?.command ?? "What starts it: an alias, a script, or the agent itself"} value={command} onChange={(e) => setCommand(e.target.value)} />
      <span /><span className="profile-actions">
        <button type="submit" className="btn btn-primary" disabled={found === null || adding}>Add</button>
        <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
      </span>
    </div>
  </form>;
}

/** How to open Logbook on a phone: the tailnet address and its QR code once `logbook phone` shares it. */
function PhoneSection() {
  const [phone, setPhone] = useState<{ available: boolean; serving: boolean; url: string | null } | null>(null);
  useEffect(() => { api.phone().then(setPhone, () => setPhone({ available: false, serving: false, url: null })); }, []);
  const onPhone = location.hostname.endsWith(".ts.net");
  const qr = useMemo(() => phone?.serving && phone.url && !onPhone ? renderSVG(phone.url, { border: 2, pixelSize: 6, whiteColor: "#ffffff", blackColor: "#000000" }) : null, [phone, onPhone]);
  return <section className="settings-section">
    <h3>On your phone</h3>
    {phone === null ? <p className="settings-row"><span className="hint">Checking Tailscale…</span></p>
      : onPhone ? <p className="settings-row"><span className="hint">You're on the tailnet address now. Add this page to your home screen to keep it as an app.</span></p>
      : phone.serving && phone.url ? <div className="phone-share">
        {qr && <div className="phone-qr" dangerouslySetInnerHTML={{ __html: qr }} />}
        <div>
          <p>Scan this with your phone's camera, with Tailscale on and signed in to the same account.</p>
          <p><a href={phone.url} target="_blank" rel="noreferrer" className="mono">{phone.url}</a></p>
          <p className="hint">Only your own devices on your tailnet can open it, over HTTPS. Add it to the home screen to use it as an app. To stop sharing, run <code>logbook phone off</code>.</p>
        </div>
      </div>
      : <p className="settings-row"><span className="hint">{phone.available
        ? <>Run <code>logbook phone</code> in a terminal to share Logbook with your own devices on your tailnet; a QR code to scan shows here and in the terminal.</>
        : <>Logbook reaches your phone through <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale</a>. Install it on this computer and your phone, sign both in to the same account, then run <code>logbook phone</code>.</>}</span></p>}
  </section>;
}
