#!/bin/bash
# Exposes helm on the tailnet, and takes it off again.
#
# helm itself listens on 127.0.0.1 only. `tailscale serve` puts one HTTPS
# port in front of it, reachable from this tailnet and nowhere else, and adds
# the `Tailscale-User-Login` header that helm checks against `allowedLogins`
# in helm.config.json. Fill that list in first: with it empty, helm refuses
# everything that arrives through the proxy.
#
# This adds or removes exactly one port and leaves every other serve entry
# alone. It refuses to touch a port that is already being served.
#
#   scripts/tailscale-serve.sh add      [port]   (default 4780)
#   scripts/tailscale-serve.sh remove   [port]
#   scripts/tailscale-serve.sh status
set -euo pipefail

TAILSCALE="${TAILSCALE:-/Applications/Tailscale.app/Contents/MacOS/Tailscale}"
[ -x "$TAILSCALE" ] || TAILSCALE="$(command -v tailscale)"
action="${1:-}"
port="${2:-4780}"

case "$port" in
  '' | *[!0-9]*) echo "port must be a number" >&2; exit 2 ;;
esac

# Whether the serve config already has an entry on the port.
served() {
  "$TAILSCALE" serve status --json | python3 -c '
import json, sys
config = json.load(sys.stdin) or {}
sys.exit(0 if sys.argv[1] in (config.get("TCP") or {}) else 1)' "$port"
}

case "$action" in
  add)
    if served; then
      echo "Port $port is already served; not changing it:" >&2
      "$TAILSCALE" serve status >&2
      exit 1
    fi
    "$TAILSCALE" serve --bg --https="$port" "http://127.0.0.1:$port"
    "$TAILSCALE" serve status
    ;;
  remove)
    if ! served; then
      echo "Port $port is not served; nothing to remove." >&2
      exit 1
    fi
    "$TAILSCALE" serve --https="$port" off
    "$TAILSCALE" serve status
    ;;
  status)
    "$TAILSCALE" serve status
    ;;
  *)
    sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
