/**
 * How a Mac with nothing of helm's on it joins: it runs one line,
 * `curl -fsSL <home>/join | bash`, and home gives it the rest. The script
 * here installs Deno and helm's code in one directory of its own, links the
 * Mac, and keeps the link running. See `docs/machines.md`, Linking a Mac.
 */

/** Sent by the script's last step, and by no web page (it is not a simple request). */
export const JOIN_HEADER = "x-helm-join";

/** Home's address as the new Mac reached it, or null where that is not plain. */
export function joinAddress(headers: Headers, local: boolean): string | null {
  const host = headers.get("host") ?? "";
  // It goes into a shell script, so it is only ever a host and a port.
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  // `tailscale serve` is HTTPS; only a request from this Mac itself is not.
  return `${local ? "http" : "https"}://${host}`;
}

/** A Mac's own name as a machine's: `Alice's Mac Studio` is `alices-mac-studio`. */
export function machineName(computer: string): string {
  return computer.toLowerCase().replace(/['’]/g, "").replace(/\.local$/, "")
    .replace(/[^a-z0-9]+/g, "-").slice(0, 31).replace(/^-+|-+$/g, "") || "mac";
}

/** The script. Everything is in `main`, so half a download runs nothing. */
export function joinScript(home: string, denoVersion: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(denoVersion)) {
    throw new Error(`not a Deno release: ${denoVersion}`);
  }
  return `#!/bin/bash
# Links this Mac to helm at ${home}, so that agents there can run commands
# here, as you, once you let one. Run it again to update it.
# To undo it: ~/.local/share/helm-link/app/scripts/launchd.sh uninstall machine
set -euo pipefail

main() {
  local home="${home}" deno_version="${denoVersion}"
  local dir="$HOME/.local/share/helm-link" arch
  if [ "$(uname -s)" != Darwin ]; then
    echo "This links a Mac. This computer is not one." >&2
    exit 1
  fi
  if [ "$(id -u)" = 0 ]; then
    echo "Run this as yourself, not with sudo." >&2
    exit 1
  fi
  case "$(uname -m)" in
    arm64) arch=aarch64 ;;
    *) arch=x86_64 ;;
  esac
  mkdir -p "$dir/bin"
  export PATH="$dir/bin:$PATH"

  if [ "$("$dir/bin/deno" --version 2>/dev/null | awk 'NR == 1 { print $2 }')" != "$deno_version" ]; then
    echo "Getting Deno $deno_version"
    curl -fsSL -o "$dir/deno.zip" \\
      "https://dl.deno.land/release/v$deno_version/deno-$arch-apple-darwin.zip"
    unzip -oq "$dir/deno.zip" -d "$dir/bin"
    rm -f "$dir/deno.zip"
  fi

  echo "Getting helm's code from $home"
  rm -rf "$dir/app.new"
  mkdir -p "$dir/app.new"
  curl -fsSL "$home/join/source" | tar -xzf - -C "$dir/app.new"
  # The log stays from one version to the next.
  if [ -d "$dir/app/data" ]; then mv "$dir/app/data" "$dir/app.new/data"; fi
  rm -rf "$dir/app"
  mv "$dir/app.new" "$dir/app"

  cd "$dir/app"
  deno task --quiet machine enrol "$home" "$@" </dev/null
  scripts/launchd.sh install machine
  echo
  echo "Done. In helm, open a session's menu and turn this Mac on under"
  echo "\\"Machines it may use\\". No session can use it until you do."
}

main "$@"
`;
}
