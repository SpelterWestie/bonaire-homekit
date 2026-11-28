#!/usr/bin/env bash
# Remove the HomePod relay LaunchAgent.
set -euo pipefail
LABEL="home.climate.relay"
DOMAIN="gui/$(id -u)"
TARGET="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if [[ -f "$TARGET" ]]; then
  mv "$TARGET" "$TARGET.removed"
  echo "Unloaded and moved $TARGET to $TARGET.removed"
else
  echo "Not installed."
fi
