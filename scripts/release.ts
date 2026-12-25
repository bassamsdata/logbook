/**
 * A release: one archive per platform (the single-file build with its licenses), their checksums,
 * and the Homebrew formula that installs them, all in build/release.
 *
 *   bun run release              builds them, publishes nothing
 *   bun run release --publish    then makes the GitHub release v<version> of the commit on main, and
 *                                puts the formula in the tap: `brew install bassamsdata/tap/logbook`
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import pkg from "../package.json";
import { BUILD, compile, PLATFORMS, prepare, ROOT, tidy, type Platform } from "./compile.ts";

const REPO = "bassamsdata/logbook";
const TAP = "bassamsdata/homebrew-tap";
const VERSION = pkg.version;
const TAG = `v${VERSION}`;
const OUT = join(BUILD, "release");
const archive = (platform: Platform): string => `logbook-${platform}.tar.gz`;

export function formula(sums: Record<Platform, string>, base = `https://github.com/${REPO}/releases/download/${TAG}`): string {
  const source = (platform: Platform): string => `      url "${base}/${archive(platform)}"\n      sha256 "${sums[platform]}"`;
  return `# Written by scripts/release.ts in https://github.com/${REPO}
class Logbook < Formula
  desc "Read your Claude Code, Codex, Pi and OpenCode sessions as chats"
  homepage "https://github.com/${REPO}"
  version "${VERSION}"
  license "MIT"

  on_macos do
    on_arm do
${source("darwin-arm64")}
    end
    on_intel do
${source("darwin-x64")}
    end
  end

  on_linux do
    on_arm do
${source("linux-arm64")}
    end
    on_intel do
${source("linux-x64")}
    end
  end

  def install
    bin.install "logbook"
    pkgshare.install "licenses"
  end

  service do
    run [opt_bin/"logbook", "serve"]
    keep_alive true
    log_path var/"log/logbook.log"
    error_log_path var/"log/logbook.log"
  end

  def caveats
    <<~EOS
      Run \`logbook\` to open it: it finds your agents' sessions on its own.
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/logbook --version")
  end
end
`;
}

async function build(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const entry = await prepare();
  const sums = Object.fromEntries(await Promise.all(PLATFORMS.map(async (platform) => {
    const dir = join(BUILD, platform);
    mkdirSync(dir, { recursive: true });
    await compile(entry, join(dir, "logbook"), platform);
    await $`cp -R ${join(ROOT, "LICENSE")} ${join(ROOT, "README.md")} ${join(ROOT, "licenses")} ${dir}`;
    await $`cp ${join(ROOT, "dist", "licenses.md")} ${join(dir, "licenses", "packages.md")}`;
    await $`tar -czf ${join(OUT, archive(platform))} -C ${dir} logbook LICENSE README.md licenses`.env({ ...process.env, COPYFILE_DISABLE: "1" });
    const bytes = await Bun.file(join(OUT, archive(platform))).arrayBuffer();
    return [platform, new Bun.CryptoHasher("sha256").update(bytes).digest("hex")];
  }))) as Record<Platform, string>;
  tidy();
  writeFileSync(join(OUT, "SHA256SUMS"), PLATFORMS.map((platform) => `${sums[platform]}  ${archive(platform)}\n`).join(""));
  writeFileSync(join(OUT, "logbook.rb"), formula(sums));
  console.log(`Logbook ${VERSION} is in build/release.`);
}

function refuse(reason: string): never {
  console.error(`Not published: ${reason}`);
  process.exit(1);
}

/** What has to be true before anything is made public. */
async function ready(): Promise<string> {
  if ((await $`git status --porcelain`.cwd(ROOT).text()).trim()) refuse("there are uncommitted changes.");
  await $`git fetch origin main --tags`.cwd(ROOT).quiet();
  const head = (await $`git rev-parse HEAD`.cwd(ROOT).text()).trim();
  if (head !== (await $`git rev-parse origin/main`.cwd(ROOT).text()).trim()) refuse("this commit isn't the one on GitHub's main.");
  if ((await $`gh repo view ${REPO} --json visibility -q .visibility`.text()).trim() !== "PUBLIC") refuse(`${REPO} is private, so nobody could download the release.`);
  if ((await $`gh release view ${TAG} --repo ${REPO}`.quiet().nothrow()).exitCode === 0) refuse(`${TAG} is already released: raise the version in package.json.`);
  return head;
}

async function publish(head: string): Promise<void> {
  const files = [...PLATFORMS.map(archive), "SHA256SUMS"].map((name) => join(OUT, name));
  await $`gh release create ${TAG} ${files} --repo ${REPO} --target ${head} --title ${`Logbook ${VERSION}`} --generate-notes`;
  const tap = mkdtempSync(join(tmpdir(), "logbook-tap-"));
  try {
    await $`gh repo clone ${TAP} ${tap} -- --depth 1`.quiet();
    await $`mkdir -p Formula && cp ${join(OUT, "logbook.rb")} Formula/logbook.rb && git add Formula/logbook.rb && git commit -m ${`logbook ${VERSION}`} && git push`.cwd(tap);
  } finally {
    rmSync(tap, { recursive: true, force: true });
  }
  console.log(`Released. Anyone can now run: brew install ${TAP.replace("homebrew-", "")}/logbook`);
}

const publishing = process.argv.includes("--publish");
const head = publishing ? await ready() : "";
await build();
if (publishing) await publish(head);
