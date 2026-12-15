#!/bin/bash
# Installs or removes a launchd agent that keeps helm running for this user:
# started at login, restarted if it exits.
#
# The agent runs this checkout, so install it from the checkout that should
# serve (the primary one on `main`, not a worktree that will be deleted). It
# runs with the PATH of the shell that installs it, which is the PATH helm's
# agents see, so install from a shell where `claude`, `git` and `deno` resolve.
#
#   scripts/launchd.sh install
#   scripts/launchd.sh uninstall
#   scripts/launchd.sh status
#
# Output goes to data/helm.log.
set -euo pipefail

label="dev.helm.server"
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
root="$(cd "$(dirname "$0")/.." && pwd)"

escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

case "${1:-}" in
  install)
    deno="$(command -v deno)" || {
      echo "deno is not on PATH" >&2
      exit 1
    }
    mkdir -p "$root/data" "$(dirname "$plist")"
    # Replace a previous install rather than fail on it.
    launchctl bootout "$domain/$label" 2>/dev/null || true
    cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>WorkingDirectory</key><string>$(escape "$root")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(escape "$deno")</string>
    <string>task</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(escape "$PATH")</string>
    <key>HOME</key><string>$(escape "$HOME")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(escape "$root/data/helm.log")</string>
  <key>StandardErrorPath</key><string>$(escape "$root/data/helm.log")</string>
</dict>
</plist>
EOF
    launchctl bootstrap "$domain" "$plist"
    echo "Installed $label, running $root. Log: $root/data/helm.log"
    ;;
  uninstall)
    launchctl bootout "$domain/$label" 2>/dev/null || true
    rm -f "$plist"
    echo "Removed $label."
    ;;
  status)
    launchctl print "$domain/$label" 2>/dev/null | sed -n '1,25p' ||
      echo "$label is not installed."
    ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
