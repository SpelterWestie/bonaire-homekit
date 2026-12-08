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
- Know your bridge's address and relay token. When the bridge runs on this same Mac
  (`ops/install-bridge.sh`), the address is `http://127.0.0.1:8587`; on a Pi it's
  `http://<pi-ip>:8587`, with `relay.bindAddress` set to the Pi's IP (the relay API listens on
  127.0.0.1 otherwise). The token is `RELAY_TOKEN` in `.env`.
- Know the room ids in the bridge config (`comfort.rooms[].id`, e.g. `lounge`, `bed1`). The
  URL path must match exactly. `ops/install-bridge.sh --rooms` sets them (see "Adding another
  HomePod" below).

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

## Adding another HomePod

Tell the bridge about the room first, then add it to the shortcut. For example, for a HomePod in
the upstairs zone, on the Mac that runs the bridge:

```bash
ops/install-bridge.sh --rooms "kitchen,upstairs=Upstairs" --zones "kitchen=downstairs,upstairs=upstairs"
```

`--rooms` lists every HomePod room, old and new; the id before `=` goes in the URL. `--zones` says
which heating and cooling zone each one is in, using the zone names the Navigator shows (or their
numbers). While a zone is on, its HomePod gives the thermostat's temperature and the comfort
reading; with both zones on, the bridge averages them.

Then, on your iPhone, open **Climate Relay** and add steps 1–3 again for the new HomePod: pick its
Temperature sensor in step 1 and end the URL in step 3 with the new id, for example
`http://127.0.0.1:8587/api/v1/sensors/upstairs`. If the shortcut has a **Stop and Output** action,
keep it last or delete it: the shortcut ends there, so steps below it never run, and the bridge
doesn't use its output. If you duplicate the existing steps instead,
re-insert the value in the copied step 3: tap `temperature`, clear it and insert the result of
the new step 1. A copy still points at the first room's reading, so both rooms would report the
same temperature.

Check it on the Mac a few minutes later with `ops/bridge-status.mjs`: each HomePod should show a
fresh reading and its zone. If one doesn't, the bridge may be turning the request away, which
Shortcuts doesn't count as an error. The last lines of the status then say why, for example
`relay: refused GET /api/v1/sensors/upstairs (HTTP 405: method not allowed)`: a new "Get contents
of URL" step starts as a GET with no header or body, so set its method, header and body to match
the first room's.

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
relay/install.sh
tail -f ~/Library/Logs/climate-relay.log
```

`relay/install.sh` sets up a LaunchAgent that runs `relay/run-relay.sh` every 2 minutes in your
session, and again each time you log in. That script runs the shortcut only while the bridge
answers. When the bridge is down (after a restart, during an update, or before it's installed),
the script writes one line to the log and skips. The shortcut therefore can't fail with
"could not connect to server" every 2 minutes.

If the shortcut's URL isn't `http://127.0.0.1:8587`, put the same address in `.env` as
`BRIDGE_URL=…` so the check looks in the right place. To stop: `relay/uninstall.sh`.

Keep the Mac awake on power (System Settings → Battery or Energy → prevent automatic sleeping
when the display is off; check with `pmset -g`), and logged in. With FileVault on, the Mac can't
log in by itself after a power cut, so the relay waits until someone logs in, and so does a bridge
on the same Mac. The heater carries on with the Navigator in the meantime.

## No Mac? Hub-run fallback (currently unreliable)

1. Set `"relayTick": true` in the plugin config. The bridge then pulses a hidden **Relay Tick**
   switch every 5 minutes.
2. Set `relay.bindAddress` to the bridge's LAN address so the hub can reach it. The relay API
   listens on 127.0.0.1 by default, and over the LAN the token travels in plain HTTP
   (`SECURITY.md`).
3. Home app → **+** → Add Automation → *An Accessory is Controlled* → **Relay Tick** →
   *Turns On* → **Convert to Shortcut**.
4. Add the same steps 1–3 as above, with the bridge's LAN address in the URL.

This is the method most Home Assistant users rely on, and it keeps breaking:

- **Version 27 (September 2026 onwards):** users report that home-hub automations which run
  "Get Contents of URL" silently do nothing when triggered automatically, although "Test This
  Automation" still works. One report says a 27.2 beta fixes it; that is unconfirmed.
- It broke before after the 18.2 hub update, and some users found it only ran when tested by hand
  after iOS 18.

So use the Mac path. If you must use this one, check after every Apple update that readings still
arrive (`relay/test-relay.sh --state-only`, or the **Sensor Relay** contact sensor staying closed).
Sources: `docs/PRIOR-ART.md`.
