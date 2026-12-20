# Deploying the bridge

The bridge is Homebridge 2 plus this repo's plugin, on an always-on machine on the same subnet
as the MyClimate module. Two supported hosts:

| Host | Why | Watch out for |
|---|---|---|
| **Raspberry Pi 5 on Ethernet** (recommended) | Appliance-like; survives power cuts unattended | Needs a Pi |
| **The always-on Mac** | No extra hardware; the HomePod relay runs there anyway | With FileVault on, nothing starts after a power cut until someone types the password at startup |

Avoid Docker Desktop on macOS (it doesn't pass UDP broadcast or mDNS through well). Run only one
bridge against the module at a time.

## 0. Try it on your phone first (simulator)

`pnpm bundle && pnpm dev:bridge` runs the simulator and Homebridge with the plugin on your Mac,
advertised on your LAN. Pair it into a separate "Climate Dev" home and work through
`packages/homebridge-bonaire-local/TESTING.md`. It never talks to the real module.

## 1. Build the plugin package (on your dev Mac)

```bash
pnpm install
pnpm check                 # typecheck, lint, all tests
pnpm bundle && pnpm smoke  # real Homebridge + simulator end-to-end (13 checks)
pnpm pack:plugin           # → ops/out/homebridge-bonaire-local-0.1.0.tgz, then checks it
```

The same tarball is what a release publishes to npm ([docs/RELEASING.md](../docs/RELEASING.md)).

## 2a. Raspberry Pi

1. Install Homebridge: either flash the official Homebridge Raspberry Pi image, or on Raspberry
   Pi OS add the Homebridge apt repository and `sudo apt-get install homebridge` (see
   homebridge.io for the current commands). Storage lives in `/var/lib/homebridge`, and the UI is
   on port 8581.
2. Give the Pi a DHCP reservation, on the module's subnet.
3. Install the plugin from the Homebridge UI: **Plugins** → search **Bonaire**. To run a build that
   isn't on npm yet, copy the tarball across instead
   (`scp ops/out/homebridge-bonaire-local-0.1.0.tgz pi@<pi>:/tmp/`) and continue with step 4.
4. In the Homebridge UI → Terminal:

   ```bash
   hb-service add /tmp/homebridge-bonaire-local-0.1.0.tgz
   # if that refuses a file path:
   cd /var/lib/homebridge && npm install /tmp/homebridge-bonaire-local-0.1.0.tgz
   ```

5. If `ufw` is enabled, let the module and the relay in:

   ```bash
   sudo ufw allow from 192.168.1.0/24 to any port 10003 proto tcp   # module connects back
   sudo ufw allow from 192.168.1.0/24 to any port 8587 proto tcp    # HomePod relay
   sudo ufw allow 5353/udp                                          # mDNS for HomeKit
   ```

## 2b. Always-on Mac

One script installs the bridge as a launchd service, so it starts by itself after every restart
and again if it stops. It runs Homebridge from the repo (no global npm installs, no `sudo npm`),
which suits Node from nvm. Background: ADR-013.

Before the first install:

1. The repo is cloned to a plain folder such as `~/bonaire-homekit`. launchd can't run scripts from
   Documents, Desktop, Downloads or iCloud Drive.
2. `pnpm install` has run, and `.env` has `RELAY_TOKEN`, the same token the Shortcut sends.
3. The test bridge (`pnpm dev:bridge`) and the probe are stopped, and the Bonaire app is closed on
   every phone. The module talks to one client at a time.
4. The Mac stays awake on power: System Settings → Battery → Options → "Prevent automatic sleeping
   on power adapter when the display is off". A MacBook needs its lid open, or clamshell mode with
   power and a display.
5. Optionally, give the Mac a DHCP reservation, like the module's. The module connects back to the
   address the bridge announces when it starts.

Then, from the repo folder:

```bash
ops/install-bridge.sh --module-host 192.168.1.142 --rooms kitchen
```

This is the step that goes live: the bridge starts talking to the real module.

- **Service type.** An admin account gets a LaunchDaemon, which starts at boot (macOS asks for your
  password once). Any other account gets a LaunchAgent, which starts at login. `--daemon` or
  `--agent` overrides the choice.
- **Settings.** It writes `~/.homebridge/config.json`:
  - unicast discovery of the module;
  - the kitchen HomePod, temperature only;
  - the relay API on 127.0.0.1:8587, with the token from `.env`;
  - comfort control off.
- **What it prints.** It waits for `Bonaire link is up`, then shows the status and the HomeKit
  setup code. While the bridge is unpaired it also shows a QR code.

If macOS asks whether **node** may find devices on your local network, choose **Allow**. If the link
stays down, check System Settings → Privacy & Security → Local Network and switch `node` on.

Pair it: Home app → **+** → Add Accessory → scan the QR code from `ops/bridge-status.mjs`, or
More options… → **Bonaire Bridge** → enter the setup code. Accept "Uncertified Accessory" and put
the accessories in their rooms. Then turn the HomePod relay back on with `relay/install.sh`.

Everyday commands on the Mac:

- `ops/bridge-status.mjs` shows the service, the link, the readings, the pairing and what happens
  after a restart.
- `ops/install-bridge.sh --comfort on` changes a setting; `--rooms`, `--zones`, `--humidity` and
  `--module-host` work the same way.
- `ops/install-bridge.sh --rooms "kitchen,upstairs=Upstairs" --zones "kitchen=downstairs,upstairs=upstairs"`
  adds a second HomePod and says which zone each one is in. While a zone is on, its HomePod gives
  the thermostat's temperature and the comfort reading (ADR-015). Then add the room to the
  Shortcut (`relay/SHORTCUT.md`, "Adding another HomePod").
- The bridge reconnects to the module every 18 minutes, just before the module would end the
  session itself at 20 (ADR-014). `ops/install-bridge.sh --reconnect-every never` stops that, and
  `--reconnect-every 1080` puts the default back.
- `ops/install-bridge.sh --debug on` adds Homebridge's debug log, with what the bridge and the
  module say to each other, routine polls left out. Turn it off with `--debug off` when you're
  done, because it makes the log grow faster.
- `ops/uninstall-bridge.sh` stops it. The pairing stays in `~/.homebridge`.
- `tail -f ~/Library/Logs/climate-bridge.log` follows the log.

To restart it without changing anything:

```bash
launchctl kickstart -k gui/$(id -u)/home.climate.bridge
sudo launchctl kickstart -k system/home.climate.bridge
```

Use the first for a LaunchAgent and the second for a LaunchDaemon.

If you prefer the Homebridge UI, `hb-service` also works on a Mac. Use it only if Node was installed
from nodejs.org rather than nvm, and only one of the two may run at a time.

## 3. Configure

On the Mac, `ops/install-bridge.sh` writes the config (§2b). On a Pi: Homebridge UI → Plugins →
Bonaire MyClimate (local) → Settings, or paste `ops/homebridge-config.example.json` into
`platforms` in `config.json` and edit:

- `module.host`: the module's reserved IP. `module.localAddress`: this host's IP.
- `comfort.rooms`: one per HomePod. The ids go in the relay Shortcut URLs. Add `"zone": "upstairs"`
  (a zone name or number) to link a HomePod to its zone (ADR-015).
- `relay.token`: a long random string (`openssl rand -hex 16`). You can use an environment variable
  instead (Homebridge UI → Settings → Environment Variables → `RELAY_TOKEN`).
- `relay.bindAddress`: the Pi's IP, so the relay on the Mac can reach it. Without it the relay API
  listens on 127.0.0.1 only. Over the LAN the token travels in plain HTTP (`SECURITY.md`).
- `_bridge`: runs the plugin as a child bridge, so a crash can't take Homebridge down. You can also
  turn this on in the UI under the plugin's Bridge Settings.

**First start against the real module (Pi):** close the Bonaire app on every phone, restart Homebridge,
and watch the log for `Bonaire link is up` and `added N accessories`. Then pair: Home app →
Add Accessory → scan the child bridge's QR code from the Homebridge UI. Put each accessory in its
room.

## 4. Backups

```bash
# Pi, nightly at 03:17 (crontab -e):
17 3 * * * /home/pi/bonaire-homekit/ops/backup-homebridge.sh /var/lib/homebridge /mnt/nas/backups/homebridge
```

```bash
# Mac, nightly (crontab -e), to a folder that is itself backed up:
17 3 * * * $HOME/bonaire-homekit/ops/backup-homebridge.sh $HOME/.homebridge $HOME/Backups/homebridge
```

The script keeps 14 days of archives. To restore, stop Homebridge (on the Mac,
`ops/uninstall-bridge.sh`) and run `tar -xzf <archive> -C <storage folder>`, then start it again.

## 5. Soak (gate G3)

Start the ping log on the bridge's Mac, in a Terminal window you leave open:

```bash
ops/ping-module.sh <module address>      # logs to ~/Library/Logs/module-ping.log
```

Leave it and the bridge running for a week, then:

```bash
node ops/soak-report.mjs ~/.homebridge/bonaire-local/metrics.jsonl \
  --ping ~/Library/Logs/module-ping.log > soak.md
```

On a Pi the metrics are in `/var/lib/homebridge/bonaire-local/metrics.jsonl`; give
`ops/ping-module.sh` a log file as its second argument.

It passes with no unresolved commands and the bridge's state fresh in at least 99% of samples, not
counting the module's own outages (ADR-021). Fresh means the bridge's newest state from the module
is under 90 s old, so the planned reconnect every 18 minutes doesn't count as an outage, but a
longer cut-off does (ADR-018). A stale sample is the module's while the ping log shows it missing
two or more pings in a row, and for a minute after it's back; where the ping log has a hole, if the
module had ended the session. The report also shows the overall availability, and how much of the
time a session was up, with planned reconnects counted as down, for tuning.

If the module ends sessions after a fixed time, set `session.recycleAfterSec` below the lifetime
you measured with `myclimate watch`. On Tim's unit, sessions left alone ended after 20 minutes on
4–5 Dec, hence the default of 1080 s, but that may have been one of the module's Wi-Fi spells
(`docs/PROTOCOL.md` question 16).

## Upgrading or rolling back

On the Mac: `git pull`, `pnpm install`, then `ops/install-bridge.sh` (it rebuilds the plugin, copies
it into `~/.homebridge/plugins` and restarts the service). To roll back, check out the previous
commit and run it again. On a Pi: build a new tarball and `hb-service add` it again; to roll back,
install the previous tarball (keep `ops/out/`) or restore last night's backup. Either way,
accessories keep their identity because the UUIDs derive from the serial numbers.
