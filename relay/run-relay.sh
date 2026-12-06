#!/bin/bash
# Run by the home.climate.relay LaunchAgent every 2 minutes. Runs the "Climate Relay" shortcut, which
# posts the HomePod readings to the bridge, but only while the bridge answers. When it doesn't (the
# Mac has just restarted, or the bridge is stopped or being updated) this logs one line and skips,
# so the shortcut can't fail and show "could not connect to server" every 2 minutes.
#
# Settings, all optional: BRIDGE_URL (environment or ../.env; default http://127.0.0.1:8587, which
# must match the URL in the shortcut), RELAY_SHORTCUT (default "Climate Relay"), RELAY_LOG.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$HERE/../.env"
SHORTCUT="${RELAY_SHORTCUT:-Climate Relay}"
SHORTCUTS_BIN="${SHORTCUTS_BIN:-/usr/bin/shortcuts}"
LOG="${RELAY_LOG:-$HOME/Library/Logs/climate-relay.log}"
STATE="${TMPDIR:-/tmp}/home.climate.relay.$(id -u).state"
TIMEOUT_SEC="${RELAY_TIMEOUT_SEC:-90}"

# Read one plain setting from .env without loading the rest (it holds the relay token).
env_value() {
  [[ -f "$ENV_FILE" ]] || return 0
  grep -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" | tail -n 1 |
    sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*$//; s/^["'\'']//; s/["'\'']$//'
}
BRIDGE_URL="${BRIDGE_URL:-$(env_value BRIDGE_URL)}"
BRIDGE_URL="${BRIDGE_URL:-http://127.0.0.1:8587}"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

# launchd appends our output to $LOG. Keep it small: past 1 MB, keep one old copy and start again.
if [[ -f "$LOG" ]] && [[ "$(wc -c <"$LOG" | tr -d " ")" -gt 1048576 ]]; then
  cp -f "$LOG" "$LOG.1" && : >"$LOG"
fi

# Log only when the bridge's state changes, not every 2 minutes.
note_state() {
  local previous
  previous="$(cat "$STATE" 2>/dev/null || true)"
  if [[ "$previous" != "$1" ]]; then
    log "$2"
    echo "$1" >"$STATE"
  fi
}

# Any HTTP answer means the bridge is running: 200 (module link up) or 503 (link down; readings are
# still accepted). 000 means nothing is listening.
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BRIDGE_URL/healthz" 2>/dev/null)"
if [[ -z "$code" || "$code" == "000" ]]; then
  note_state down "bridge not answering at $BRIDGE_URL; not running \"$SHORTCUT\" until it does"
  exit 0
fi
note_state up "bridge answering at $BRIDGE_URL; running \"$SHORTCUT\" every 2 minutes"

out="$(mktemp "${TMPDIR:-/tmp}/climate-relay.XXXXXX")"
trap 'rm -f "$out"' EXIT
"$SHORTCUTS_BIN" run "$SHORTCUT" >"$out" 2>&1 &
pid=$!
# Watchdog: stops the shortcut if it hangs, so it can't block the next run. It checks once a
# second and ends by itself once the shortcut has finished. Nothing gets killed in the normal case,
# so bash has no "Terminated" notice to write to the log.
(
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if [[ "$waited" -ge "$TIMEOUT_SEC" ]]; then
      kill "$pid" 2>/dev/null
      exit 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
) &
watchdog=$!
wait "$pid" 2>/dev/null
status=$?
wait "$watchdog" 2>/dev/null
# Every failure is logged. Success is logged only after a failure, so the last line of the log
# (shown by ops/bridge-status.mjs) never shows a failure that has since been fixed.
RUN_STATE="$STATE.shortcut"
if [[ "$status" -ne 0 ]]; then
  echo failed >"$RUN_STATE"
  if [[ "$status" -eq 143 ]]; then
    log "\"$SHORTCUT\" took longer than $TIMEOUT_SEC s and was stopped"
  else
    log "\"$SHORTCUT\" failed (exit $status): $(tr '\n' ' ' <"$out" | cut -c 1-300)"
  fi
elif [[ "$(cat "$RUN_STATE" 2>/dev/null || true)" == failed ]] ||
  tail -n 1 "$LOG" 2>/dev/null | grep -qE '" (failed \(exit|took longer than)'; then
  # The second test covers a failure logged before this script kept $RUN_STATE.
  rm -f "$RUN_STATE"
  log "\"$SHORTCUT\" works again"
fi
exit "$status"
