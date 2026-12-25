/**
 * The built web app's files: dist/ in a checkout, or the copies inside the single-file build
 * (scripts/compile.ts), which hands them over here before the server starts.
 */
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");
const DIST = join(ROOT, "dist");

let embedded: ReadonlyMap<string, string> | null = null;
export const embedWeb = (files: ReadonlyMap<string, string>): void => { embedded = files; };
/** true in the single-file build: there is no checkout to build from or run */
export const isCompiled = (): boolean => embedded !== null;

/** The file on disk (or in the executable) for a path of the web app, or null. */
function fileAt(path: string): string | null {
  if (embedded !== null) return embedded.get(path) ?? null;
  const wanted = resolve(DIST, `.${path}`);
  return wanted.startsWith(`${DIST}/`) && existsSync(wanted) && statSync(wanted).isFile() ? wanted : null;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml",
  png: "image/png", woff2: "font/woff2", webmanifest: "application/manifest+json", json: "application/json",
};

export function webFile(pathname: string): Response {
  let path: string;
  try { path = decodeURIComponent(pathname); } catch { return new Response("Bad request", { status: 400 }); }
  const found = fileAt(path);
  const file = found ?? fileAt("/index.html");
  if (file === null) return new Response("Logbook's web app is not built yet: run `bun run build`, or use `bun run dev` while developing.", { status: 503 });
  // an embedded file's own name doesn't always keep its extension
  const type = TYPES[(found === null ? "html" : path.split(".").at(-1)!).toLowerCase()] ?? "application/octet-stream";
  return new Response(Bun.file(file), { headers: { "content-type": type, "cache-control": path.startsWith("/assets/") && found !== null ? "public, max-age=31536000, immutable" : "no-cache" } });
}
