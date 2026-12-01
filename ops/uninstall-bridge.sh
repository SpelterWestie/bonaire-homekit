#!/usr/bin/env bash
# Stop the bridge service and stop it starting at boot or login. The Homebridge storage folder (the
# HomeKit pairing, config and state) stays, so ops/install-bridge.sh brings it back as it was.
# While the bridge is stopped, HomeKit shows the heater as "No Response" and the relay waits quietly.
set -euo pipefail

LABEL="home.climate.bridge"
AGENT_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DAEMON_PLIST="/Library/LaunchDaemons/$LABEL.plist"

[[ "$(uname)" == "Darwin" ]] || { echo "Run this on the always-on Mac." >&2; exit 1; }
[[ "$(id -u)" != 0 ]] || { echo "Run this as yourself, without sudo." >&2; exit 1; }

removed=no
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [[ -f "$AGENT_PLIST" ]]; then
  mv "$AGENT_PLIST" "$AGENT_PLIST.removed"
  echo "Stopped the LaunchAgent and moved it to $AGENT_PLIST.removed"
  removed=yes
fi
if [[ -f "$DAEMON_PLIST" ]]; then
  echo "macOS may ask for your password to remove the LaunchDaemon."
  sudo launchctl bootout "system/$LABEL" 2>/dev/null || true
  sudo rm -f "$DAEMON_PLIST"
  echo "Stopped and removed $DAEMON_PLIST"
  removed=yes
fi
if [[ "$removed" == no ]]; then
  echo "The bridge service isn't installed."
fi
echo "The pairing and settings stay in the Homebridge storage folder. Reinstall with: ops/install-bridge.sh"
