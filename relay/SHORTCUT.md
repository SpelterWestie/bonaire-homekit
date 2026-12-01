# Building the "Climate Relay" shortcut

The relay reads each HomePod's temperature and humidity and posts them to the bridge every two
minutes. Apple doesn't let apps or bridges read HomePod sensors directly, but Shortcuts can.
Background: `docs/HOMEKIT-AUTOMATIONS.md` §3.

It **runs** on the always-on Mac, signed into an Apple Account that is a member of your Home.
**Build** it on your iPhone or iPad and let iCloud sync it to the Mac: on macOS 26.5 the Shortcuts
editor reportedly can't insert variables, which step 3 needs. Check that "Sync with iCloud" is on
in Shortcuts on both devices.

## Before you start

- In the Home app, rename the HomePod sensors "<Room> Temperature" and "<Room> Humidity" so
  they're easy to pick.
- Know your bridge's address and relay token: `http://<bridge-ip>:8587` and the `RELAY_TOKEN`
  in the bridge's config or `.env`.
- Know the room ids in the bridge config (`comfort.rooms[].id`, e.g. `lounge`, `bed1`). The
  URL path must match exactly.

## Steps (repeat 1–3 for each HomePod)

1. **Get the state of Home** → tap *Accessory* → choose **Lounge Temperature** → state
   **Current Temperature**.
2. **Get the state of Home** → choose **Lounge Humidity** → state **Current Relative Humidity**.
   (Skip it if that room has no humidity reading.)
3. **Get contents of URL**
   - URL: `http://<bridge-ip>:8587/api/v1/sensors/lounge`
   - Method: **POST**
   - Headers: add `Authorization` with the value `Bearer <your relay token>`
   - Request Body: **JSON**, with two fields:
     - `temperature` → *Text* → insert the result of step 1
     - `humidity` → *Text* → insert the result of step 2

Name the shortcut exactly **Climate Relay**.

Use the bridge's IP address, not a `.local` name. Sending the values as text is fine: the bridge
understands "21.5°C", "21,5 °C" and "70.7°F".

## Test it

1. Run it once in the Shortcuts app. The first run asks for permission to read your Home and to
   connect to the bridge; allow both.
2. From Terminal on the Mac:

   ```bash
   shortcuts run "Climate Relay"
   relay/test-relay.sh --state-only     # each room should show "… s ago"
   ```

## Schedule it

```bash
relay/install.sh       # LaunchAgent: runs it every 2 minutes in your session
tail -f ~/Library/Logs/climate-relay.log
```

To stop: `relay/uninstall.sh`.

Keep the Mac awake on power (System Settings → Battery or Energy → prevent automatic sleeping
when the display is off; check with `pmset -g`), and logged in. With FileVault on, the Mac can't
log in by itself after a power cut, so the relay waits until someone logs in. The bridge carries
on with the Navigator's own sensor in the meantime.

## No Mac? Hub-run fallback (currently unreliable)

1. Set `"relayTick": true` in the plugin config. The bridge then pulses a hidden **Relay Tick**
   switch every 5 minutes.
2. Home app → **+** → Add Automation → *An Accessory is Controlled* → **Relay Tick** →
   *Turns On* → **Convert to Shortcut**.
3. Add the same steps 1–3 as above.

This is the method most Home Assistant users rely on, and it keeps breaking:

- **Version 27 (September 2026 onwards):** users report that home-hub automations which run
  "Get Contents of URL" silently do nothing when triggered automatically, although "Test This
  Automation" still works. One report says a 27.2 beta fixes it; that is unconfirmed.
- It broke before after the 18.2 hub update, and some users found it only ran when tested by hand
  after iOS 18.

So use the Mac path. If you must use this one, check after every Apple update that readings still
arrive (`relay/test-relay.sh --state-only`, or the **Sensor Relay** contact sensor staying closed).
Sources: `docs/PRIOR-ART.md`.
