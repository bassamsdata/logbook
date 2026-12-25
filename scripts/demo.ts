/** Logbook over made-up sessions in a temporary home, for trying it out and for screenshots: `bun run demo`. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { makeSampleHome } from "../test/sampleHome.ts";

const home = mkdtempSync(join(tmpdir(), "logbook-demo-"));
makeSampleHome(home);
const { PATH, TERM, LANG, SHELL } = process.env;
const server = Bun.spawn([process.execPath, resolve(import.meta.dir, "../bin/logbook.ts"), "serve"], {
  env: { PATH, TERM, LANG, SHELL, HOME: home, LOGBOOK_PORT: process.env.LOGBOOK_PORT ?? "7431" }, stdout: "inherit", stderr: "inherit",
});
const stop = (): void => { server.kill(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await server.exited;
rmSync(home, { recursive: true, force: true });
