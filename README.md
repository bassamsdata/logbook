# Logbook

Read your Claude Code, Codex, Pi and OpenCode sessions as chats, without resuming them.

Logbook reads the session files these agents already keep on your machine and shows each session
as a conversation: your prompts, the agent's answers, and its tool calls folded into
"Worked for 2m · 5 commands" blocks you can open. It never writes to those files and never sends
anything to a model. When you want to carry on with a session, Resume opens it in a new
[Rex](https://www.superlogical.com/rex) tab, or copies the command that resumes it.

## What it does

- **Every agent in one list.** Claude Code, Codex, Pi and OpenCode, including extra profiles such as
  a second Claude Code account (`claude-work`) or Codex pointed at another provider. Profiles are
  found on their own; filter the list by profile, and group it by date or project.
- **Search across everything.** Titles, and the full text of every conversation. A hit opens the
  session at that turn with your words highlighted.
- **Chat view.** Markdown with highlighted code, tables and mermaid diagrams; edits as diffs; tool
  output, thinking, compactions, background-task results and subagent transcripts, inline.
- **Live.** A session that is still being written updates as you read it.
- **Resume in Rex.** In a new Rex session or as a tab in one you pick (remembered), in the
  session's folder, through your own shell so aliases work. Without Rex, it copies the command.
- **Export.** Markdown, or a standalone HTML page that opens anywhere: with or without the tool
  calls.
- **Themes.** Light, dark or system, with 25 themes (14 dark, 11 light), two densities and four chat widths.

## Install

You need [Bun](https://bun.sh) (tested with 1.4). Logbook is made for macOS; Linux should work.

```sh
git clone <this repository> ~/repos/logbook
cd ~/repos/logbook
bun install
ln -s "$PWD/bin/logbook" ~/.local/bin/logbook   # any folder on your PATH
```

## Use

```sh
logbook                  # open Logbook (starts the server in the background if needed)
logbook 29b48fa5         # open a session by its id, or the first 6+ characters of it
logbook voice notes      # open Logbook searching for "voice notes"
logbook status           # is it running, how many sessions, which profiles
logbook reindex          # read the profiles again
logbook stop             # stop the background server
logbook serve            # run the server in this terminal instead
logbook url 29b48fa5     # print the address rather than open it
```

The first run builds the web app, and builds it again whenever its source has changed. Inside a
Rex terminal the page opens with `rex open`, so it reaches the computer you're sitting at;
elsewhere it opens in your default browser.

Keys in the page: `/` or `⌘K` search, `j` / `k` next and previous session, `[` hide the
sidebar, `,` settings.

## Profiles

Logbook looks for `~/.claude*`, `~/.codex*`, Pi's sessions and OpenCode's database, and names each
profile after the alias or script in your shell setup that points `CLAUDE_CONFIG_DIR` or
`CODEX_HOME` at it. You can rename a profile, change its command, or change how it resumes in
Settings, or by hand in `~/.config/logbook/config.json`:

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

- The server listens on `127.0.0.1` only, and the session files are only ever read.
- The API answers only this machine's own pages and tools. A request from another website is
  refused, so a page you visit can't read your transcripts or change a profile's resume command.
  Neither can a site whose name points at your machine (DNS rebinding).
- Text in a transcript is shown as text: HTML in a message is never run. An exported HTML page has
  no scripts and loads nothing from the network.

## Develop

```sh
bun run server      # the API on 127.0.0.1:7420
bun run dev         # the web app with hot reload on localhost:5173, using that API
bun run typecheck
bun run build       # the web app into dist/, which the server serves
```

`server/sources/` has one reader per agent; `server/indexer.ts` keeps the SQLite full-text index;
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

## License

MIT. See `LICENSE`.
