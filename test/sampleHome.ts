/**
 * A made-up home folder with sessions of every agent, for the tests, the demo (`bun run demo`) and
 * screenshots: nobody's real conversations. Nothing outside `home` is written.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Block = Record<string, unknown>;
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function put(path: string, text: string, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
}
const lines = (rows: unknown[]): string => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

export const FINAL = `## Checkout works again

The total was wrong because **discounts were applied after tax**. It now matches the receipt in every case I tried.

### What changed
- \`cart/total.ts\` applies the discount first, then tax
- Rounding happens **once**, on the last step, in \`roundMoney()\`
- Three new tests cover a discount, a gift card, and both together

### What you need to do
1. Run \`bun run migrate\` before you deploy
2. Check the **two open orders** from this morning: they were charged the old total

| Order | Charged | Should be |
| --- | --- | --- |
| 1042 | $58.31 | $57.24 |
| 1047 | $112.90 | $110.83 |`;

/** One Claude Code session: each step is what the person typed, or the blocks of one reply. */
function claude(id: string, cwd: string, title: string, start: number, steps: (string | Block[])[]): string {
  let parent: string | null = null;
  let n = 0;
  const at = (): string => new Date(start + n * 21_000).toISOString();
  const rows: unknown[] = [{ type: "ai-title", aiTitle: title, sessionId: id }];
  const add = (row: Record<string, unknown>): void => {
    const own = `${id.slice(0, 24)}${String(++n).padStart(12, "0")}`;
    rows.push({ parentUuid: parent, isSidechain: false, ...row, uuid: own, timestamp: at(), cwd, sessionId: id, gitBranch: "main" });
    parent = own;
  };
  for (const step of steps) {
    if (typeof step === "string") { add({ type: "user", message: { role: "user", content: step } }); continue; }
    for (const { result, ...block } of step) {
      add({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", content: [block], stop_reason: block.type === "tool_use" ? "tool_use" : "end_turn" } });
      if (block.type === "tool_use") add({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: block.id, content: result ?? "" }] } });
    }
  }
  return lines(rows);
}

const text = (value: string): Block => ({ type: "text", text: value });
let calls = 0;
const tool = (name: string, input: Block, result: string): Block => ({ type: "tool_use", id: `toolu_${++calls}`, name, input, result });

function codex(id: string, cwd: string, start: number, prompt: string, commentary: string, final: string): string {
  const at = (n: number): string => new Date(start + n * 15_000).toISOString();
  const item = (n: number, value: Block): unknown => ({ timestamp: at(n), type: "event_msg", payload: { type: "item_completed", item: value } });
  return lines([
    { timestamp: at(0), type: "session_meta", payload: { id, cwd, git: { branch: "main" } } },
    { timestamp: at(0), type: "turn_context", payload: { cwd, model: "gpt-6.2-sol" } },
    item(1, { type: "UserMessage", id: "u1", content: [{ type: "text", text: prompt }] }),
    item(2, { type: "AgentMessage", id: "a1", phase: "commentary", content: [{ type: "Text", text: commentary }] }),
    item(3, { type: "CommandExecution", id: "c1", command: ["/bin/zsh", "-lc", "rg -n retry src"], cwd, aggregated_output: "src/queue.ts:41: retry(job)\n", exit_code: 0, status: "completed" }),
    item(5, { type: "AgentMessage", id: "a2", phase: "final_answer", content: [{ type: "Text", text: final }] }),
  ]);
}

export function makeSampleHome(home: string, now = Date.now()): void {
  const hours = (n: number): number => now - n * 3_600_000;
  const shop = join(home, "code/shop"), notes = join(home, "code/notes");
  mkdirSync(shop, { recursive: true });
  mkdirSync(notes, { recursive: true });

  put(join(home, ".claude/projects/-code-shop", `${uuid(1)}.jsonl`), claude(uuid(1), shop, "Fix the checkout total", hours(1), [
    "The checkout total is off by a dollar or so when there's a discount code. Can you find out why and fix it?",
    [
      text("I'll look at how the total is put together first."),
      tool("Read", { file_path: `${shop}/cart/total.ts` }, "export function total(cart: Cart) {\n  const taxed = subtotal(cart) * (1 + TAX);\n  return round(taxed - discount(cart));\n}"),
      tool("Bash", { command: "bun test cart", description: "Run the cart tests" }, "12 pass\n0 fail"),
      text("The tests pass, so nothing covers this. The discount comes off **after** tax, which is the bug. I'll fix `total()` and add the missing tests."),
      tool("Edit", { file_path: `${shop}/cart/total.ts`, old_string: "  const taxed = subtotal(cart) * (1 + TAX);\n  return round(taxed - discount(cart));", new_string: "  const due = subtotal(cart) - discount(cart);\n  return roundMoney(due * (1 + TAX));" }, "The file has been updated."),
      tool("Bash", { command: "bun test cart", description: "Run the cart tests again" }, "15 pass\n0 fail"),
      text(FINAL),
    ],
    "Thanks! Which file has the tax rate?",
    [text("`cart/tax.ts`. It exports **one constant**, `TAX`, which `total.ts` imports.")],
  ]));
  put(join(home, ".claude/projects/-code-notes", `${uuid(2)}.jsonl`), claude(uuid(2), notes, "Search notes by tag", hours(26), [
    "Add a way to search my notes by tag",
    [tool("Bash", { command: "ls src", description: "List the source" }, "index.ts\nnotes.ts"), text("### Done\nType `tag:work` in the search box. **Several tags** narrow it down.")],
  ]));
  put(join(home, ".claude-work/projects/-code-shop", `${uuid(3)}.jsonl`), claude(uuid(3), shop, "Plan the invoice export", hours(5), [
    "How would you add an invoice export?", [text("I'd start with **CSV**, since accounting imports that today.")],
  ]));
  put(join(home, ".codex/sessions/2026/12/20", `rollout-2026-12-20T10-00-00-${uuid(4)}.jsonl`), codex(uuid(4), shop, hours(3), "Why do failed jobs run twice?", "Looking for the retry path.", "## Two retries, one job\n\n`src/queue.ts` retries, and so does the **worker**. I'd remove the one in the worker."));
  put(join(home, "lab/codex/sessions/2026/12/20", `rollout-2026-12-20T11-00-00-${uuid(5)}.jsonl`), codex(uuid(5), notes, hours(30), "Try the new parser", "Trying it on the sample notes.", "It works, and it is **twice as fast**."));
  put(join(home, ".pi/agent/sessions/--code-notes--", `2026-12-20T12-00-00-000Z_${uuid(6)}.jsonl`), lines([
    { type: "session", id: uuid(6), timestamp: new Date(hours(8)).toISOString(), cwd: notes },
    { type: "message", id: "a1", parentId: null, timestamp: new Date(hours(8)).toISOString(), message: { role: "user", content: "Rename the export button" } },
    { type: "message", id: "a2", parentId: "a1", timestamp: new Date(hours(8) + 9000).toISOString(), message: { role: "assistant", model: "claude-sonnet-5-6", content: [{ type: "text", text: "Renamed to **Save a copy** in `Toolbar.tsx`." }] } },
  ]));

  const db = join(home, ".local/share/opencode/opencode.db");
  mkdirSync(dirname(db), { recursive: true });
  const store = new Database(db, { create: true });
  store.exec(`CREATE TABLE session (id TEXT, parent_id TEXT, title TEXT, directory TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT, session_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, data TEXT, time_created INTEGER);`);
  const t = hours(50);
  store.query("INSERT INTO session VALUES (?, NULL, ?, ?, NULL, ?, ?)").run("ses_sample1", "Dark mode for the shop", shop, t, t + 60_000);
  for (const [id, data, part] of [
    ["m1", { role: "user", time: { created: t } }, "Add a dark mode"],
    ["m2", { role: "assistant", modelID: "gpt-6.2-sol", finish: "stop", time: { created: t + 5000, completed: t + 60_000 } }, "Added. It follows the system, and **Settings → Look** overrides it."],
  ] as const) {
    store.query("INSERT INTO message VALUES (?, 'ses_sample1', ?, ?, ?)").run(id, JSON.stringify(data), data.time.created, t + 60_000);
    store.query("INSERT INTO part VALUES (?, ?, 'ses_sample1', ?, ?)").run(`p${id}`, id, JSON.stringify({ type: "text", text: part }), data.time.created);
  }
  store.close();

  put(join(home, ".zshrc"), `# accounts\nalias claude-work="CLAUDE_CONFIG_DIR=\\"\\$HOME/.claude-work\\" claude"\n# alias claude-old="CLAUDE_CONFIG_DIR=~/.claude-old claude"\n`);
  put(join(home, ".local/bin/codex-lab"), `#!/bin/sh\nexport CODEX_HOME="$HOME/lab/codex"\nexec codex "$@"\n`, 0o755);
}
