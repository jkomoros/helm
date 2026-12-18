#!/bin/bash
# Installs or removes a launchd agent that keeps helm running for this user:
# started at login, restarted if it exits.
#
# The agent serves this checkout, so install it from the checkout that should
# serve (the primary one on `main`, not a worktree that will be deleted). helm
# itself runs the last commit that passed its checks, from the checkout's
# deploy directory (.deploy/current), and the checkout until there is one
# (docs/deploy-dir.md). It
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
  '') label="dev.helm.server" task="start" log="helm.log" deploy=1 ;;
  machine) label="dev.helm.machine" task="machine run" log="machine.log" deploy= ;;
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
    # A link already kept running from here only has to start again. launchd
    # does that by itself, so it works for a command that came over the link
    # too, which ends with it.
    if [ -z "$deploy" ] && launchctl print "$domain/$label" >/dev/null 2>&1 &&
      grep -qF "<key>WorkingDirectory</key><string>$(escape "$root")</string>" "$plist" 2>/dev/null; then
      echo "Restarting $label, serving $root. Log: $root/data/$log"
      launchctl kickstart -k "$domain/$label"
      exit 0
    fi
    if [ -n "$deploy" ]; then
      # The deploy helm last restarted onto, or the checkout before there is
      # one. HELM_START tells helm that a restart starts `current`. Once a
      # commit has run healthy, its own boot.sh starts it, and goes back to
      # it if a newer one keeps exiting (docs/design/update-rollback.md).
      program=(/bin/sh -c "if [ -f .deploy/boot.sh ]; then exec /bin/sh .deploy/boot.sh \"\$0\" \"$task\" \"\$1\"; fi; if [ -f .deploy/current/main.ts ]; then cd .deploy/current; fi; exec \"\$0\" task $task" "$deno" "$root/data/$log")
      start="<key>HELM_START</key><string>deploy</string>"
    else
      program=("$deno" task $task)
      start=""
    fi
    # Replace a previous install rather than fail on it. The link's is waited
    # for, where launchctl can: launchd refuses a job whose last is ending.
    if [ -n "$deploy" ] ||
      ! launchctl bootout --wait "$domain/$label" 2>/dev/null; then
      launchctl bootout "$domain/$label" 2>/dev/null || true
    fi
    cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>WorkingDirectory</key><string>$(escape "$root")</string>
  <key>ProgramArguments</key>
  <array>
$(for word in "${program[@]}"; do echo "    <string>$(escape "$word")</string>"; done)
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(escape "$PATH")</string>
    <key>HOME</key><string>$(escape "$HOME")</string>
    $start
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
    echo "Installed $label, serving $root. Log: $root/data/$log"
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
    sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
