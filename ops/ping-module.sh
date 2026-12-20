#!/bin/bash
# Logs when the Bonaire module and the router stop or start answering pings, for the soak (gate G3,
# ADR-021: ops/soak-report.mjs --ping) and for looking into the module's Wi-Fi drops. It writes a
# line when either changes, and the current state every 10 minutes, so a quiet log can be told
# from a stopped one:
#
#   2026-12-20 21:19:44 module DOWN
#   2026-12-20 21:19:49 module up
#
#   ops/ping-module.sh <module address> [log file]   (default: ~/Library/Logs/module-ping.log)
#
# Run it on the bridge's Mac, in a Terminal window you leave open; it stops when the Mac restarts,
# so start it again after one. It only pings: nothing is sent to the module's protocol ports.
set -euo pipefail

usage() { echo "usage: ops/ping-module.sh <module address> [log file]   (default: ~/Library/Logs/module-ping.log)"; }

case "${1:-}" in
  -h | --help)
    usage
    exit 0
    ;;
  "" | -*)
    usage >&2
    exit 2
    ;;
esac

MODULE="$1"
LOG="${2:-$HOME/Library/Logs/module-ping.log}"
mkdir -p "$(dirname "$LOG")"

if [ "$(uname -s)" = Darwin ]; then
  GATEWAY="$(route -n get default 2>/dev/null | awk '/gateway:/ { print $2; exit }')"
  answers() { ping -c 1 -t 2 "$1" >/dev/null 2>&1; } # -t: give up after 2 s
else
  GATEWAY="$(ip route show default 2>/dev/null | awk '{ print $3; exit }')"
  answers() { ping -c 1 -W 2 "$1" >/dev/null 2>&1; }
fi
[ -n "$GATEWAY" ] || {
  echo "ping-module: couldn't find the router (no default route)." >&2
  exit 1
}

echo "Logging the module ($MODULE) and the router ($GATEWAY) to $LOG. Leave this window open; Control-C stops it."
module_was=""
router_was=""
last_beat=0
while true; do
  beat=false
  if [ $(($(date +%s) - last_beat)) -ge 600 ]; then
    beat=true
    last_beat=$(date +%s)
  fi
  answers "$MODULE" && now=up || now=DOWN
  if [ "$now" != "$module_was" ] || $beat; then echo "$(date '+%F %T') module $now" | tee -a "$LOG"; fi
  module_was=$now
  answers "$GATEWAY" && now=up || now=DOWN
  if [ "$now" != "$router_was" ] || $beat; then echo "$(date '+%F %T') router $now" | tee -a "$LOG"; fi
  router_was=$now
  sleep 5
done
