---
description: Phase 6 — HomePod relay (Shortcut build sheet, LaunchAgent, end-to-end test)
---
# Prompt 08 — HomePod relay

## Read first

- `docs/HOMEKIT-AUTOMATIONS.md` §3

Ask me for: the HomePod sensor names as they appear in the Home app, the room ids configured in the bridge, and the bridge host's IP address.

## Do

A. **`relay/SHORTCUT.md`:** a step-by-step build sheet for the "Climate Relay" shortcut covering my exact rooms. Shortcuts can't reliably be generated as files, so give precise steps.

B. **LaunchAgent**
   - `relay/home.climate.relay.plist`: the template from the docs, with a `USERNAME` placeholder, a 120 s interval, and logs to an absolute path under `~/Library/Logs`.
   - `relay/install.sh` and `relay/uninstall.sh`: idempotent, using `launchctl bootstrap` / `bootout`, substituting the username and printing status.

C. **`relay/test-relay.sh`:** POST a fake reading to the bridge (token read from `.env`), then GET `/api/v1/state` and show each room's freshness.

D. **Option B fallback:** steps to build the hub-run automation from the Relay Tick switch, and the plugin config flag that enables the tick.

## Acceptance criteria

- The scripts pass shellcheck.
- You tell me how to confirm that, after I run `install.sh`, `GET /api/v1/state` shows fresh readings within 5 minutes.
