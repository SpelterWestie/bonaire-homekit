#!/bin/bash
# Started by launchd as home.climate.bridge (installed by ops/install-bridge.sh): runs Homebridge with
# this repo's plugin. It loads the tokens from .env, waits for the Mac to join the module's network
# after a restart, then hands over to Homebridge. Output goes to ~/Library/Logs/climate-bridge.log.
#
# Settings come from the service (see ops/home.climate.bridge.plist): NODE_BIN, BRIDGE_STORAGE and
# optionally BRIDGE_LOG. To run it in the foreground for a test, stop the service first
# (ops/uninstall-bridge.sh), then: NODE_BIN="$(command -v node)" ops/run-bridge.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(dirname "$HERE")"
STORAGE="${BRIDGE_STORAGE:-$HOME/.homebridge}"
LOG="${BRIDGE_LOG:-$HOME/Library/Logs/climate-bridge.log}"
NODE="${NODE_BIN:-node}"
HOMEBRIDGE="$ROOT/packages/homebridge-bonaire-local/node_modules/homebridge/bin/homebridge.js"

# A new log at each start once it passes 5 MB; the previous one is kept as .1.
mkdir -p "$(dirname "$LOG")"
if [[ -f "$LOG" ]] && [[ "$(wc -c <"$LOG" | tr -d " ")" -gt 5242880 ]]; then
  mv -f "$LOG" "$LOG.1"
fi
exec >>"$LOG" 2>&1

log() { printf '[%s] [launcher] %s\n' "$(date '+%d/%m/%Y, %H:%M:%S')" "$*"; }

# Stay up for a minute before giving up, so launchd doesn't restart a broken setup in a tight loop.
give_up() {
  log "$1"
  sleep 60
  exit 1
}

if ! "$NODE" --version >/dev/null 2>&1; then
  give_up "can't run node at $NODE (was it removed or upgraded?). Run ops/install-bridge.sh again."
fi
[[ -f "$HOMEBRIDGE" ]] || give_up "Homebridge isn't installed in $ROOT. Run pnpm install, then ops/install-bridge.sh."
[[ -f "$STORAGE/config.json" ]] || give_up "no $STORAGE/config.json. Run ops/install-bridge.sh."

# The tokens stay in .env (not in config.json or the launchd file) and are never logged.
env_value() {
  [[ -f "$ROOT/.env" ]] || return 0
  grep -E "^[[:space:]]*$1[[:space:]]*=" "$ROOT/.env" | tail -n 1 |
    sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*$//; s/^["'\'']//; s/["'\'']$//'
}
token="$(env_value RELAY_TOKEN)"
if [[ ${#token} -lt 16 || "$token" == replace-* ]]; then
  log "RELAY_TOKEN in $ROOT/.env is missing, short or a placeholder: the relay API stays off"
  token=""
fi
export RELAY_TOKEN="$token"
unset token
# Only used when the config names a GitHub repository for the app's problem reports.
GITHUB_REPORTS_TOKEN="$(env_value GITHUB_REPORTS_TOKEN)"
export GITHUB_REPORTS_TOKEN

log "starting: node $("$NODE" --version), storage $STORAGE"
# On a timeout, exit so launchd starts this again in 30 s and it keeps waiting.
"$NODE" "$HERE/wait-for-lan.mjs" "$STORAGE/config.json" 600 || exit 1

# -Q: no QR code in the log; ops/bridge-status.mjs shows one while the bridge is unpaired.
args=(-U "$STORAGE" -P "$STORAGE/plugins" --strict-plugin-resolution -Q)
# -D: Homebridge's debug log, switched on with ops/install-bridge.sh --debug on.
if [[ -f "$STORAGE/bonaire-debug" ]]; then
  log "debug log on (ops/install-bridge.sh --debug off to stop it)"
  args+=(-D)
fi
exec "$NODE" "$HOMEBRIDGE" "${args[@]}"
