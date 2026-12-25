import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { launchersIn, shellWord } from "../server/harnesses.ts";

const HOME = homedir();
const found = (text: string): string[] => launchersIn(text).map((l) => `${l.command} → ${l.agent} ${l.home.replace(HOME, "~")}`);

test("a shell word ends at the first unquoted break, with its quotes and escapes resolved", () => {
  expect(shellWord(`"a b"'c d'e f`)).toBe("a bc de");
  expect(shellWord(String.raw`"\"\$HOME/x\" y"`)).toBe('"$HOME/x" y');
  expect(shellWord("one;two")).toBe("one");
});

describe("what starts an agent with a home of its own", () => {
  test("aliases, however they are quoted", () => {
    expect(found(`alias claude-work="CLAUDE_CONFIG_DIR=~/.claude-work claude"`)).toEqual(["claude-work → claude ~/.claude-work"]);
    expect(found(String.raw`alias codex-work="CODEX_HOME=\"\$HOME/.codex-work\" codex"`)).toEqual(["codex-work → codex ~/.codex-work"]);
    expect(found(`alias cw='CLAUDE_CONFIG_DIR="\${HOME}/a b" command claude --verbose'`)).toEqual(["cw → claude ~/a b"]);
    expect(found(`alias p2 'env PI_CODING_AGENT_DIR=$HOME/.pi2/agent pi'`)).toEqual(["p2 → pi ~/.pi2/agent"]);
  });
  test("functions, in zsh and in fish", () => {
    expect(found(`claude-work() { CLAUDE_CONFIG_DIR=~/.claude-work claude "$@"; }`)).toEqual(["claude-work → claude ~/.claude-work"]);
    expect(found(`function cx() {\n  local extra=1\n  CODEX_HOME=$HOME/lab/codex codex "$@"\n}\nalias ls=eza`)).toEqual(["cx → codex ~/lab/codex"]);
    expect(found(`function claude-lab\n  set -lx CLAUDE_CONFIG_DIR ~/.claude-lab\n  claude $argv\nend`)).toEqual(["claude-lab → claude ~/.claude-lab"]);
  });
  test("an export moves the plain command", () => {
    expect(found(`export CODEX_HOME="$HOME/state/codex" # moved`)).toEqual(["codex → codex ~/state/codex"]);
    expect(found(`set -gx CLAUDE_CONFIG_DIR ~/.config/claude`)).toEqual(["claude → claude ~/.config/claude"]);
  });
  test("OpenCode, by its data folder or its database", () => {
    expect(found(`alias oc2='XDG_DATA_HOME=~/oc2 opencode'`)).toEqual(["oc2 → opencode ~/oc2/opencode/opencode.db"]);
    expect(found(`alias oc3='OPENCODE_DB=/data/oc.db opencode'`)).toEqual(["oc3 → opencode /data/oc.db"]);
  });
  test("comments, unknown variables and commands that don't start the agent are left out", () => {
    expect(found(`# alias old="CLAUDE_CONFIG_DIR=~/.claude-old claude"`)).toEqual([]);
    expect(found(`alias x='CLAUDE_CONFIG_DIR=$SOMEWHERE_UNSET claude'`)).toEqual([]);
    expect(found(`alias backup='CLAUDE_CONFIG_DIR=~/.claude-work tar cf x.tar'`)).toEqual([]);
    expect(found(`export XDG_DATA_HOME=~/data`)).toEqual([]);
  });
});
