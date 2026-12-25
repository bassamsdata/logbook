#!/bin/sh
# Installs Logbook, one file, for this computer:
#   curl -fsSL https://raw.githubusercontent.com/bassamsdata/logbook/main/install.sh | sh
# It goes to ~/.local/bin, or to LOGBOOK_BIN if that is set. To remove it, delete that file.
set -eu

from=${LOGBOOK_DOWNLOAD:-https://github.com/bassamsdata/logbook/releases/latest/download}
bin=${LOGBOOK_BIN:-$HOME/.local/bin}

case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "Logbook runs on macOS and Linux." >&2; exit 1 ;;
esac
case $(uname -m) in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "There is no build of Logbook for $(uname -m)." >&2; exit 1 ;;
esac
file=logbook-$os-$arch.tar.gz

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $file…"
curl -fsSL "$from/$file" -o "$tmp/$file"
curl -fsSL "$from/SHA256SUMS" -o "$tmp/SHA256SUMS"

want=$(awk -v file="$file" '$2 == file { print $1 }' "$tmp/SHA256SUMS")
if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$file"); else got=$(shasum -a 256 "$tmp/$file"); fi
if [ -z "$want" ] || [ "$want" != "${got%% *}" ]; then
  echo "The download doesn't match its checksum, so nothing was installed." >&2
  exit 1
fi

tar -xzf "$tmp/$file" -C "$tmp" logbook
mkdir -p "$bin"
mv -f "$tmp/logbook" "$bin/logbook"
echo "Installed Logbook $("$bin/logbook" --version) at $bin/logbook."
case ":$PATH:" in
  *":$bin:"*) echo "Run: logbook" ;;
  *) echo "Run: $bin/logbook  ($bin isn't on your PATH yet)" ;;
esac
