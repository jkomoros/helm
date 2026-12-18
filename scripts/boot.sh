#!/bin/sh
# launchd's start for helm, run from its checkout (scripts/launchd.sh). It is
# never this file in the checkout: helm copies the last good commit's own to
# .deploy/boot.sh, so a bad commit cannot break what saves it.
#
# It starts .deploy/current. When that commit has started MAX_BOOTS times in
# WINDOW seconds without becoming good (helm points .deploy/good at a commit
# once it has served its page and stayed up ten minutes), it goes back to good
# and says so in .deploy/rolled-back, which the restored helm shows on its banner. It never
# goes further back than good, so it cannot loop: if good itself keeps exiting,
# it posts one notification and leaves it to launchd, as before.
# docs/design/update-rollback.md
#
# Usage: boot.sh <deno> <task> [<log>]

deno=$1
task=$2
log=$3
dir=.deploy
max=${HELM_MAX_BOOTS:-3}
window=${HELM_BOOT_WINDOW:-1800}
now=$(date +%s)
current=$(readlink "$dir/current" 2>/dev/null)
good=$(readlink "$dir/good" 2>/dev/null)

if [ -n "$current" ]; then
  echo "$current $now" >>"$dir/boots"
  boots=$(awk -v c="$current" -v since=$((now - window)) \
    '$1 == c && $2 >= since { n++ } END { print n + 0 }' "$dir/boots")
  # This start is one; the ones before it each exited.
  if [ "$boots" -gt "$max" ]; then
    if [ -n "$good" ] && [ "$good" != "$current" ] && [ -f "$dir/$good/main.ts" ]; then
      ln -sfn "$good" "$dir/current"
      {
        echo "bad=$current good=$good boots=$((boots - 1)) at=$now"
        if [ -n "$log" ] && [ -f "$log" ]; then tail -n 40 "$log"; fi
      } >"$dir/rolled-back"
      rm -f "$dir/boots"
      echo "helm: $current kept exiting; went back to $good" >&2
    elif [ "$(cat "$dir/notified" 2>/dev/null)" != "$current" ]; then
      echo "$current" >"$dir/notified"
      osascript -e 'display notification "helm keeps exiting at start, and there is no earlier good version to go back to. Its log says why." with title "helm is down"' >/dev/null 2>&1 || true
    fi
  fi
fi

if [ -f "$dir/current/main.ts" ]; then cd "$dir/current" || exit 1; fi
# shellcheck disable=SC2086 # the task may be two words
exec "$deno" task $task
