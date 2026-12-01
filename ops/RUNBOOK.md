# Runbook

## What the health sensors mean

| Sensor | Closed (normal) | Open |
|---|---|---|
| **Bonaire Link** | The bridge has a working session with the module | No usable session for 2+ minutes. Heating accessories show "No Response" on purpose |
| **Sensor Relay** | Every configured room has a HomePod reading from the last 20 minutes | The relay has stopped. Comfort control has fallen back to the Navigator's own sensor |

Turn on Home app notifications for both, on your phone only.

## Quick checks

```bash
curl -s http://<bridge>:8587/healthz                                      # {"ok":true}
relay/test-relay.sh --state-only                                          # link, rooms, comfort
curl -s -H "Authorization: Bearer $RELAY_TOKEN" http://<bridge>:8587/api/v1/state | jq .
```

The Homebridge UI → Logs shows the plugin's `[Bonaire]` lines. The `comfort (…)` lines say why the
setpoint is what it is.

## Common situations

| Symptom | Do this |
|---|---|
| Bonaire Link open | 1. Is the Bonaire app open on someone's phone? Close it (one client at a time). 2. Is the module on Wi-Fi? Check the router's client list. 3. Restart the plugin's child bridge from the Homebridge UI. 4. Last resort: power-cycle the module at its power point. Don't factory-reset it. |
| Bonaire Link opens for 5–10 minutes at a time, then recovers | Known module behaviour on busy Wi-Fi. Pin the 2.4 GHz network to a fixed, uncrowded channel (forum users fixed it this way). On UniFi or mesh systems, check broadcast/multicast filtering and keep `discoveryMode` on unicast with the module's fixed IP. |
| Accessories "No Response" but the link is closed | Restart the child bridge; check mDNS (on Homebridge 2, try the other mDNS advertiser in Homebridge settings). |
| Sensor Relay open | On the Mac: is it awake and logged in? Run `launchctl print gui/$(id -u)/home.climate.relay`, then `shortcuts run "Climate Relay"` by hand, and read `~/Library/Logs/climate-relay.log`. |
| Heating fights the Navigator | Someone changed it at the Navigator: comfort control pauses for `overrideHours` (default 2) and adopts their setpoint as the target. A target change in Home ends the pause. |
| Comfort room never reaches target | If `/api/v1/state` shows the setpoint pinned at target + 3 (`capped`), the rooms differ by more than the cap. Use zones, or keep the RF Navigator nearer that room. |
| A command "not applied (mismatch)" | The module acknowledged but reports something else, perhaps because it ignores that change in its current state. Capture it with `myclimate watch` and update docs/PROTOCOL.md. |
| After an Apple update | Run the checklist in docs/HOMEKIT-AUTOMATIONS.md §6. |

## Re-pairing

Only if the pairing is lost: in the Homebridge UI, reset the child bridge's pairing, remove the
bridge from the Home app, then add it again with the QR code. Automations that used the old
accessories need fixing, which is why the nightly backup matters.

## Rolling back

Install the previous plugin tarball from `ops/out/` with `hb-service add`, or stop Homebridge and
restore last night's backup (`ops/README.md` §4).
