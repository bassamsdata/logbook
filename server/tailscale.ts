/**
 * Reaching Logbook from a phone through Tailscale Serve: `tailscale serve` publishes the local port
 * over HTTPS to this tailnet's own devices (never the internet) and forwards each request here from
 * 127.0.0.1, with the Tailscale identity of the person behind it in Tailscale-User-Login (headers of
 * that name sent by the client are removed first, so they can't be forged through Serve).
 *
 * The server lets such a request in when its Host is this machine's tailnet name and its login is
 * the tailnet account this machine is signed in to: another person's device shared into the
 * tailnet, or a tagged server, is refused.
 */
import { existsSync } from "node:fs";
import { record, str } from "./util.ts";

export interface Tailnet {
  /** this machine's MagicDNS name, without the trailing dot */
  host: string;
  /** the login this machine is signed in with, e.g. someone@github */
  owner: string | null;
}

const CANDIDATES = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/usr/bin/tailscale"];

export function tailscaleBinary(): string | null {
  return Bun.which("tailscale") ?? CANDIDATES.find((path) => existsSync(path)) ?? null;
}

export async function tailscale(args: string[], timeoutMs = 8000): Promise<{ code: number; stdout: string; stderr: string }> {
  const binary = tailscaleBinary();
  if (binary === null) return { code: 127, stdout: "", stderr: "Tailscale is not installed." };
  const proc = Bun.spawn([binary, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, stdout, stderr };
}

export async function readTailnet(): Promise<Tailnet | null> {
  const result = await tailscale(["status", "--json"]);
  if (result.code !== 0) return null;
  try {
    const status = record(JSON.parse(result.stdout));
    if (str(status.BackendState) !== "Running") return null;
    const self = record(status.Self);
    const host = str(self.DNSName)?.replace(/\.$/, "");
    if (!host) return null;
    const user = record(record(status.User)[String(self.UserID)]);
    return { host: host.toLowerCase(), owner: str(user.LoginName) ?? null };
  } catch {
    return null;
  }
}

let current: Tailnet | null = null;

/** Reads the tailnet now and then; the request check uses the last answer, without waiting. */
export function watchTailnet(everyMs = 60_000): void {
  const refresh = () => { readTailnet().then((next) => { current = next; }, () => undefined); };
  refresh();
  setInterval(refresh, everyMs);
}

export function currentTailnet(): Tailnet | null {
  return current;
}

/** True for a request Tailscale Serve brought in from the owner's own device. */
export function fromOwnTailnet(request: Request): boolean {
  if (current === null) return false;
  const host = (request.headers.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
  if (host !== current.host) return false;
  const login = request.headers.get("tailscale-user-login");
  if (login === null) return false;
  return current.owner !== null && login.toLowerCase() === current.owner.toLowerCase();
}

/** The address Serve gives Logbook on the tailnet: the same port number as here, over HTTPS. */
export const phoneUrl = (tailnet: Tailnet, port: number): string => `https://${tailnet.host}${port === 443 ? "" : `:${port}`}/`;

/** Whether Serve forwards that HTTPS port to this server now. */
export async function servingPhone(port: number): Promise<boolean> {
  const result = await tailscale(["serve", "status", "--json"]);
  if (result.code !== 0) return false;
  try {
    const web = record(record(JSON.parse(result.stdout)).Web);
    return Object.entries(web).some(([hostPort, site]) => hostPort.endsWith(`:${port}`)
      && Object.values(record(record(site).Handlers)).some((handler) => new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}/?$`).test(str(record(handler).Proxy) ?? "")));
  } catch {
    return false;
  }
}

export async function startServe(port: number): Promise<{ ok: boolean; message: string }> {
  const result = await tailscale(["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`], 20_000);
  return { ok: result.code === 0, message: (result.stderr || result.stdout).trim() };
}

export async function stopServe(port: number): Promise<{ ok: boolean; message: string }> {
  const result = await tailscale(["serve", `--https=${port}`, "off"]);
  return { ok: result.code === 0, message: (result.stderr || result.stdout).trim() };
}
