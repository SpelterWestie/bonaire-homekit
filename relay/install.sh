#!/usr/bin/env bash
# Install (or reinstall) the HomePod relay LaunchAgent for the current macOS user.
# Usage: relay/install.sh            (run the "Climate Relay" shortcut once by hand first)
set -euo pipefail

LABEL="home.climate.relay"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(dirname "$HERE")"
TEMPLATE="$HERE/$LABEL.plist"
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "This installs a macOS LaunchAgent; run it on the always-on Mac." >&2
  exit 1
fi
if ! command -v shortcuts >/dev/null 2>&1; then
  echo "The shortcuts command isn't available (macOS 12 or later is needed)." >&2
  exit 1
fi
if ! shortcuts list | grep -qx "Climate Relay"; then
  echo "No shortcut named \"Climate Relay\" yet. Build it first (relay/SHORTCUT.md)." >&2
  exit 1
fi
case "$REPO/" in
  "$HOME/Documents/"* | "$HOME/Desktop/"* | "$HOME/Downloads/"* | "$HOME/Library/Mobile Documents/"* | "$HOME/Library/CloudStorage/"*)
    echo "The repo is in $REPO. macOS doesn't let background jobs run scripts from Documents," >&2
    echo "Desktop, Downloads or cloud folders. Clone it to a plain folder such as ~/bonaire-homekit" >&2
    echo "and run this again from there." >&2
    exit 1
    ;;
esac
if [[ "$REPO$HOME" == *[\&\<\>#\"]* ]]; then
  echo "The repo path or home folder contains & < > # or \", which can't go in the launchd file." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
sed -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" "$TEMPLATE" >"$TARGET"
plutil -lint "$TARGET" >/dev/null

# Reload cleanly if it's already installed.
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$TARGET"
launchctl enable "$DOMAIN/$LABEL"

echo "Installed $TARGET"
launchctl print "$DOMAIN/$LABEL" | grep -E "state|run interval|last exit code" || true
echo "Log: $HOME/Library/Logs/climate-relay.log"

if [[ -z "${BRIDGE_URL:-}" && -f "$REPO/.env" ]]; then
  BRIDGE_URL="$(grep -E '^[[:space:]]*BRIDGE_URL[[:space:]]*=' "$REPO/.env" | tail -n 1 |
    sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*$//; s/^["'\'']//; s/["'\'']$//' || true)"
fi
BRIDGE_URL="${BRIDGE_URL:-http://127.0.0.1:8587}"
if [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BRIDGE_URL/healthz" || true)" == "000" ]]; then
  echo "The bridge isn't answering at $BRIDGE_URL yet. The relay waits quietly until it does"
  echo "(no pop-ups); install the bridge with ops/install-bridge.sh."
else
  echo "Check readings arrive (wait 2 minutes): relay/test-relay.sh --state-only"
fi
