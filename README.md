# Logbook

Read your Claude Code, Codex, Pi and OpenCode sessions as chats, without resuming them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/session-dark.png">
  <img alt="A Claude Code session in Logbook: the list of sessions on the left, and on the right the prompt, two folded work blocks and the agent's final message" src="docs/session-light.png">
</picture>

```sh
brew install bassamsdata/tap/logbook
logbook
```

Logbook reads the session files these agents already keep on your machine and shows each session
as a conversation: your prompts, the agent's answers, and its tool calls folded into
"Worked for 2m · 5 commands" blocks you can open. It never writes to those files and never sends
anything to a model. When you want to carry on with a session, Resume opens it in your terminal.

## What it does

- **Every agent in one list.** Claude Code, Codex, Pi and OpenCode, including extra profiles such as
  a second Claude Code account (`claude-work`) or Codex pointed at another provider. Profiles are
  found on their own, and you can add one yourself; filter the list by profile, and group it by date
  or project.
- **Search across everything.** Titles, and the full text of every conversation. A hit opens the
  session at that turn with your words highlighted.
- **Chat view.** Markdown with highlighted code, tables and mermaid diagrams; edits as diffs; tool
  output, thinking, compactions, background-task results and subagent transcripts, inline.
- **The final message stands out.** What the agent tells you at the end of a reply sits in a panel of
  its own, with headings, bold and code each in their own color. Its copy buttons take that message
  alone, as Markdown or plain text; **Whole reply** takes everything the agent wrote on the way too.
- **Live.** A session that is still being written updates as you read it.
- **Resume.** In Ghostty, iTerm, WezTerm, kitty, Alacritty or Terminal, or in a
  [Rex](https://www.superlogical.com/rex) tab: in the session's folder, through your own shell so
  aliases work. Logbook remembers which you picked, and can copy the command instead.
- **Export.** Markdown, or a standalone HTML page that opens anywhere: with or without the tool
  calls.
- **On your phone.** The list and the open session become two screens with Back between them;
  share it on your own tailnet with `logbook phone` and add it to the home screen as an app.
- **Themes.** Light, dark or system, with 25 themes (14 dark, 11 light), two densities, four chat
  widths, and text from 12 to 24 px.

## Install

Logbook is one file with everything inside, for macOS and Linux, on ARM and Intel. It is made and
tested on macOS on Apple silicon; the other builds are less tried, so please
[say](https://github.com/bassamsdata/logbook/issues) if one gives you trouble.

With [Homebrew](https://brew.sh):

```sh
brew install bassamsdata/tap/logbook
```

Without it, this puts the file in `~/.local/bin`, after checking its checksum:

```sh
curl -fsSL https://raw.githubusercontent.com/bassamsdata/logbook/main/install.sh | sh
```

From source, with [Bun](https://bun.sh) 1.4 or later:

```sh
git clone https://github.com/bassamsdata/logbook
cd logbook
bun install
ln -s "$PWD/bin/logbook" ~/.local/bin/logbook   # any folder on your PATH
```

`logbook` starts its server when you first open it. To have it always running, from login on:
`brew services start logbook`.

## Use

```sh
logbook                  # open Logbook (starts the server in the background if needed)
logbook 29b48fa5         # open a session by its id, or the first 6+ characters of it
logbook voice notes      # open Logbook searching for "voice notes"
logbook status           # is it running, how many sessions, which profiles
logbook reindex          # read the profiles again
logbook stop             # stop the background server
logbook serve            # run the server in this terminal instead
logbook phone            # share it with your own devices on your tailnet, with a QR code
logbook phone off        # stop sharing it
logbook url 29b48fa5     # print the address rather than open it
logbook version          # which version this is
```

After an update, the next `logbook` replaces a server still running the old version. Inside a Rex terminal the page opens with `rex open`, so it reaches the computer you're sitting at;
elsewhere it opens in your default browser.

Keys in the page: `/` or `⌘K` search, `j` / `k` next and previous session, `[` hide the
sidebar, `,` settings, `+` / `-` text size and `0` back to the usual size.

## On your phone

Logbook reaches your phone through [Tailscale](https://tailscale.com/download), as Ovis does
without an account. Install Tailscale on the computer and the phone and sign both in to the same
account, then run:

```sh
logbook phone
```

It shares Logbook with `tailscale serve` at `https://<this computer>.<your tailnet>.ts.net:7420/`
and prints a QR code to scan (Settings → On your phone shows it too). The address works only on
devices in your tailnet, over HTTPS, and the server lets a request in only when Tailscale says it
comes from the account this computer is signed in to: a device someone shared into your tailnet
is refused. In the phone's browser, **Add to Home screen** (Android) or **Share → Add to Home
Screen** (iPhone) makes it an app.

Resume works from the phone too: the new Rex tab opens on the computer. `logbook phone off` stops
sharing; the setting stays in Tailscale across restarts until then.

## Profiles

A profile is one agent with one folder of its own. Logbook finds them from three places:

| Agent | Usual folder | Moved by |
| --- | --- | --- |
| Claude Code | `~/.claude` | `CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex` | `CODEX_HOME` |
| Pi | `~/.pi/agent` | `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, or `sessionDir` in its settings |
| OpenCode | `~/.local/share/opencode` | `XDG_DATA_HOME`, `OPENCODE_DB` |

1. the usual folder, and others named after it, such as `~/.claude-work`;
2. the variables above, in the environment Logbook starts in;
3. the aliases, functions and exports in your zsh, bash or fish setup, and the scripts in your own
   `PATH` folders, that start an agent with one of those variables. This also tells Logbook which
   command resumes the profile's sessions. The files are read as text and never run.

It looks again every two minutes. If it misses one, add it in **Settings → Profiles**: pick the agent
and give its folder, and Logbook says at once whether there are sessions in it. There you can also
rename a profile, turn it off, or change the command that resumes it.

It is all kept in `~/.config/logbook/config.json`, which you can edit by hand:

```json
{
  "port": 7420,
  "profiles": [
    { "id": "claude-work", "label": "Work", "command": "claude-work" },
    { "id": "lab", "agent": "codex", "home": "~/lab/.codex", "command": "codex-lab" }
  ],
  "disabled": ["codex-openrouter"],
  "rex": { "activate_app": true }
}
```

A resume template can use `{command}`, `{id}`, `{path}` and `{cwd}`. The defaults are
`{command} --resume {id}` (Claude Code), `{command} resume {id}` (Codex),
`{command} --session {path}` (Pi) and `{command} --session {id}` (OpenCode).

The search index lives in `~/.cache/logbook/`, with the background server's log and pid.

## Privacy and safety

- The server listens on `127.0.0.1` only, and the session files are only ever read. With
  `logbook phone`, Tailscale forwards requests from your own devices to it; nothing else can.
- The API answers only this machine's own pages and tools. A request from another website is
  refused, so a page you visit can't read your transcripts or change a profile's resume command.
  Neither can a site whose name points at your machine (DNS rebinding).
- Text in a transcript is shown as text: HTML in a message is never run. An exported HTML page has
  no scripts and loads nothing from the network.

## Develop

```sh
bun run demo        # Logbook over invented sessions, away from your own, on 127.0.0.1:7431
bun run server      # the API on 127.0.0.1:7420
bun run dev         # the web app with hot reload on localhost:5173, using that API
bun run typecheck
bun test
bun run build       # the web app into dist/, which the server serves
bun run compile     # the single file, for this computer, to build/logbook
bun run smoke       # builds that file, then starts and uses it over invented sessions
bun run release     # the single file for every platform and the Homebrew formula, to build/release
```

`bun run release --publish` also makes the GitHub release and updates the Homebrew tap. It wants a
new version in `package.json`, and the commit to be on `main` already.

Every push runs the type check, the tests and `bun run smoke` on Linux (x64 and ARM) and on an Intel Mac.

`server/harnesses.ts` holds what Logbook knows about each agent: its command, its folders and the
variables that move them. `server/sources/` has one reader per agent; `server/indexer.ts` keeps the SQLite full-text index;
`src/` is the React app.

## Credits

Logbook's look and much of its chat view come from [Ovis](https://github.com/devswha/ovis) by
devswha, under the MIT License (`licenses/MIT-Ovis.txt`): the design tokens and the themes, the
shared controls, the chat stylesheet, the work blocks and their tool verbs, the agent marks, and
the OpenCode record mapping. The files that came from Ovis say so at the top.

Bundled fonts, under the SIL Open Font License 1.1:
[Pretendard](https://github.com/orioncactus/pretendard) © Kil Hyung-jin
(`licenses/OFL-Pretendard.txt`) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)
© The JetBrains Mono Project Authors (`licenses/OFL-JetBrainsMono.txt`).

The single file also contains [Bun](https://bun.sh), under
[its own licenses](https://bun.sh/docs/project/licensing), and the npm packages whose licenses are in
`licenses/packages.md` of each release.

## License

MIT. See `LICENSE`.
