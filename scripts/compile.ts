/**
 * Builds Logbook as one file: the server, the command, the web app and Bun itself in a single
 * executable that needs nothing installed.
 *
 *   bun run compile                       for this computer, to build/logbook
 *   bun run compile darwin-arm64 …        for the platforms named, to build/<platform>/logbook
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { $ } from "bun";

export const ROOT = resolve(import.meta.dir, "..");
export const BUILD = join(ROOT, "build");
export const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;
export type Platform = typeof PLATFORMS[number];

/** The web app, and an entry that hands its embedded files to the server before the command runs. */
export async function prepare(): Promise<string> {
  await $`bun run build`.cwd(ROOT).quiet();
  const dist = join(ROOT, "dist");
  const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())
    .map((file) => `/${relative(dist, join(file.parentPath, file.name))}`).sort();
  mkdirSync(BUILD, { recursive: true });
  const entry = join(BUILD, "entry.ts");
  writeFileSync(entry, [
    "// written by scripts/compile.ts",
    ...files.map((file, i) => `import f${i} from ${JSON.stringify(`../dist${file}`)} with { type: "file" };`),
    'import { embedWeb } from "../server/web.ts";',
    `embedWeb(new Map([${files.map((file, i) => `[${JSON.stringify(file)}, f${i}]`).join(", ")}] as unknown as [string, string][]));`,
    'await import("../bin/logbook.ts");', "",
  ].join("\n"));
  return entry;
}

/** Runs in build/, as Bun can leave a temporary copy of itself where it works: see tidy(). */
export async function compile(entry: string, outfile: string, platform?: Platform): Promise<void> {
  await $`bun build ${entry} --compile --minify-syntax --minify-whitespace ${platform === undefined ? [] : [`--target=bun-${platform}`]} --outfile ${outfile}`.cwd(BUILD).quiet();
}

/** Once every compile has ended: the copies of itself Bun left behind, 90 MB each. */
export function tidy(): void {
  for (const name of readdirSync(BUILD)) if (name.endsWith(".bun-build")) rmSync(join(BUILD, name), { force: true });
}

if (import.meta.main) {
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((name) => !(PLATFORMS as readonly string[]).includes(name));
  if (unknown.length > 0) { console.error(`Unknown platform ${unknown.join(", ")}: choose from ${PLATFORMS.join(", ")}.`); process.exit(1); }
  const entry = await prepare();
  if (wanted.length === 0) { await compile(entry, join(BUILD, "logbook")); console.log("build/logbook"); }
  await Promise.all((wanted as Platform[]).map(async (platform) => { await compile(entry, join(BUILD, platform, "logbook"), platform); console.log(`build/${platform}/logbook`); }));
  tidy();
}
