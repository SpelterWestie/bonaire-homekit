#!/usr/bin/env bash
# Install (or reinstall) the HomePod relay LaunchAgent for the current macOS user.
# Usage: relay/install.sh            (run the "Climate Relay" shortcut once by hand first)
set -euo pipefail

LABEL="home.climate.relay"
HERE="$(cd "$(dirname "$0")" && pwd)"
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

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
sed "s#USERNAME#$(id -un)#g" "$TEMPLATE" > "$TARGET"
plutil -lint "$TARGET" >/dev/null

# Reload cleanly if it's already installed.
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$TARGET"
launchctl enable "$DOMAIN/$LABEL"

echo "Installed $TARGET"
launchctl print "$DOMAIN/$LABEL" | grep -E "state|run interval|last exit code" || true
echo "Log: $HOME/Library/Logs/climate-relay.log"
echo "Check readings arrive: relay/test-relay.sh --state-only"
