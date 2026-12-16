#!/bin/bash
# Installs or removes a launchd agent that keeps helm running for this user:
# started at login, restarted if it exits.
#
# The agent runs this checkout, so install it from the checkout that should
# serve (the primary one on `main`, not a worktree that will be deleted). It
# runs with the PATH of the shell that installs it, which is the PATH helm's
# agents see, so install from a shell where `claude`, `git` and `deno` resolve.
#
#   scripts/launchd.sh install     [machine]
#   scripts/launchd.sh uninstall   [machine]
#   scripts/launchd.sh status      [machine]
#
# With `machine` it is not helm that is kept running but this Mac's link to a
# helm on another Mac (docs/machines.md).
#
# Output goes to data/helm.log, or data/machine.log.
set -euo pipefail

case "${2:-}" in
  '') label="dev.helm.server" task="start" log="helm.log" ;;
  machine) label="dev.helm.machine" task="machine run" log="machine.log" ;;
  *) echo "the second argument is \`machine\` or nothing" >&2; exit 2 ;;
esac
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
$(for word in $task; do echo "    <string>$word</string>"; done)
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(escape "$PATH")</string>
    <key>HOME</key><string>$(escape "$HOME")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(escape "$root/data/$log")</string>
  <key>StandardErrorPath</key><string>$(escape "$root/data/$log")</string>
</dict>
</plist>
EOF
    launchctl bootstrap "$domain" "$plist"
    echo "Installed $label, running $root. Log: $root/data/$log"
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
    sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
