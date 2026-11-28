# Building the "Climate Relay" shortcut

The relay reads each HomePod's temperature and humidity and posts them to the bridge every two
minutes. Apple doesn't let apps or bridges read HomePod sensors directly, but Shortcuts can.
Background: `docs/HOMEKIT-AUTOMATIONS.md` §3.

Build it on the **always-on Mac**, signed into an Apple Account that is a member of your Home.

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

## No Mac? Hub-run fallback

1. Set `"relayTick": true` in the plugin config. The bridge then pulses a hidden **Relay Tick**
   switch every 5 minutes.
2. Home app → **+** → Add Automation → *An Accessory is Controlled* → **Relay Tick** →
   *Turns On* → **Convert to Shortcut**.
3. Add the same steps 1–3 as above.

This has broken after hub updates before (18.2), and some users found it only ran when tested by
hand after iOS 18, so re-test it after every Apple update.
