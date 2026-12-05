import { useEffect, useMemo, useState } from "react";
import { Monitor, Moon, Smartphone, Sun, X } from "lucide-react";
import { renderSVG } from "uqr";
import { api, type ProfileInfo } from "../lib/api.ts";
import { updateSettings, useSettings } from "../lib/settings.ts";
import { THEMES, type ThemeRow } from "../lib/themes.ts";
import { toast } from "../lib/toast.ts";
import { AgentMark } from "./AgentMark.tsx";

export function SettingsDialog({ profiles, onClose, onProfilesChanged }: { profiles: ProfileInfo[]; onClose: () => void; onProfilesChanged: () => void }) {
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
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X /></button>
      </div>
      <div className="modal-body">
        <section className="settings-section">
          <h3>Appearance</h3>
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
        <section className="settings-section">
          <h3>Transcript</h3>
          <Toggle label="Show thinking" hint="The model's reasoning, folded inside the work blocks" value={settings.showThinking} onChange={(showThinking) => updateSettings({ showThinking })} />
          <Toggle label="Unfold tool calls" hint="Open every “Worked for …” block by default" value={settings.expandWork} onChange={(expandWork) => updateSettings({ expandWork })} />
        </section>
        <PhoneSection />
        <section className="settings-section">
          <h3>Profiles</h3>
          <p className="settings-row"><span className="hint">Found from your agents' default folders and from aliases or scripts that set CLAUDE_CONFIG_DIR, CODEX_HOME or PI_CODING_AGENT_DIR. Changes are saved to ~/.config/logbook/config.json, where you can also add profiles.</span></p>
          <div className="profile-table">
            {profiles.map((profile) => <ProfileCard key={profile.id} profile={profile} onSaved={onProfilesChanged} />)}
          </div>
        </section>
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

function ProfileCard({ profile, onSaved }: { profile: ProfileInfo; onSaved: () => void }) {
  const [draft, setDraft] = useState({ label: profile.label, command: profile.command, resume: profile.resume });
  useEffect(() => setDraft({ label: profile.label, command: profile.command, resume: profile.resume }), [profile.label, profile.command, profile.resume]);
  const dirty = draft.label !== profile.label || draft.command !== profile.command || draft.resume !== profile.resume;
  const save = async (change: Partial<ProfileInfo>) => {
    try {
      await api.saveProfile({ id: profile.id, ...change });
      onSaved();
      toast(`Saved ${profile.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  return <div className={`profile-card${profile.enabled ? "" : " is-disabled"}`}>
    <div className="profile-card-head">
      <AgentMark agent={profile.agent} size={16} />
      <strong>{profile.id}</strong>
      <span className="dim">{profile.sessions} sessions · {profile.source}</span>
      <button type="button" className="switch" role="switch" aria-checked={profile.enabled} aria-label={`Include ${profile.id}`} onClick={() => void save({ enabled: !profile.enabled })} />
    </div>
    <div className="profile-fields">
      <label htmlFor={`${profile.id}-label`}>Label</label>
      <input id={`${profile.id}-label`} className="input" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
      <label htmlFor={`${profile.id}-command`}>Command</label>
      <input id={`${profile.id}-command`} className="input" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
      <label htmlFor={`${profile.id}-resume`} title="{command} {id} {path} {cwd} are filled in">Resume</label>
      <input id={`${profile.id}-resume`} className="input" value={draft.resume} onChange={(e) => setDraft({ ...draft, resume: e.target.value })} />
      <label>Folder</label>
      <span className="profile-path">{profile.home}</span>
      {dirty && <><span /><span style={{ display: "flex", gap: 6 }}>
        <button type="button" className="btn btn-primary" onClick={() => void save(draft)}>Save</button>
        <button type="button" className="btn btn-ghost" onClick={() => setDraft({ label: profile.label, command: profile.command, resume: profile.resume })}>Revert</button>
      </span></>}
    </div>
  </div>;
}

/** How to open Logbook on a phone: the tailnet address and its QR code once `logbook phone` shares it. */
function PhoneSection() {
  const [phone, setPhone] = useState<{ available: boolean; serving: boolean; url: string | null } | null>(null);
  useEffect(() => { api.phone().then(setPhone, () => setPhone({ available: false, serving: false, url: null })); }, []);
  const onPhone = location.hostname.endsWith(".ts.net");
  const qr = useMemo(() => phone?.serving && phone.url && !onPhone ? renderSVG(phone.url, { border: 2, pixelSize: 6, whiteColor: "#ffffff", blackColor: "#000000" }) : null, [phone, onPhone]);
  return <section className="settings-section">
    <h3><Smartphone className="settings-h3-icon" aria-hidden="true" />On your phone</h3>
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
