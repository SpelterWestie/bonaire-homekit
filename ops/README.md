# Deploying the bridge

The bridge is Homebridge 2 plus this repo's plugin, on an always-on machine on the same subnet
as the MyClimate module. Two supported hosts:

| Host | Why | Watch out for |
|---|---|---|
| **Raspberry Pi 5 on Ethernet** (recommended) | Appliance-like; survives power cuts unattended | Needs a Pi |
| **The always-on Mac** | No extra hardware | With FileVault on, Homebridge can't start after a power cut until someone logs in |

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
node ops/pack-plugin.mjs   # → ops/out/homebridge-bonaire-local-0.1.0.tgz
```

## 2a. Raspberry Pi

1. Install Homebridge: either flash the official Homebridge Raspberry Pi image, or on Raspberry
   Pi OS add the Homebridge apt repository and `sudo apt-get install homebridge` (see
   homebridge.io for the current commands). Storage lives in `/var/lib/homebridge`, and the UI is
   on port 8581.
2. Give the Pi a DHCP reservation, on the module's subnet.
3. Copy the tarball across: `scp ops/out/homebridge-bonaire-local-0.1.0.tgz pi@<pi>:/tmp/`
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

```bash
sudo npm install -g --unsafe-perm homebridge homebridge-config-ui-x
sudo hb-service install        # launchd service; storage in ~/.homebridge; UI on :8581
```

Install the tarball from the Homebridge UI terminal as above. Then, in System Settings → Network →
Firewall → Options, allow incoming connections for `node`. Keep the Mac awake on power.

## 3. Configure

Homebridge UI → Plugins → Bonaire MyClimate (local) → Settings, or paste
`ops/homebridge-config.example.json` into `platforms` in `config.json` and edit:

- `module.host`: the module's reserved IP. `module.localAddress`: this host's IP.
- `comfort.rooms`: one per HomePod. The ids go in the relay Shortcut URLs.
- `relay.token`: a long random string (`openssl rand -hex 16`). You can use an environment variable
  instead (Homebridge UI → Settings → Environment Variables → `RELAY_TOKEN`).
- `_bridge`: runs the plugin as a child bridge, so a crash can't take Homebridge down. You can also
  turn this on in the UI under the plugin's Bridge Settings.

**First start against the real module:** close the Bonaire app on every phone, restart Homebridge,
and watch the log for `Bonaire link is up` and `added N accessories`. Then pair: Home app →
Add Accessory → scan the child bridge's QR code from the Homebridge UI. Put each accessory in its
room.

## 4. Backups

```bash
# Pi, nightly at 03:17 (crontab -e):
17 3 * * * /home/pi/bonaire-homekit/ops/backup-homebridge.sh /var/lib/homebridge /mnt/nas/backups/homebridge
```

The script keeps 14 days of archives. To restore, stop Homebridge and run
`tar -xzf <archive> -C /var/lib/homebridge`.

## 5. Soak (gate G3)

Leave it running for a week, then:

```bash
node ops/soak-report.mjs /var/lib/homebridge/bonaire-local/metrics.jsonl > soak.md
```

It passes at ≥ 99% availability with no unresolved commands. If the module drops sessions often,
lower `session.recycleAfterSec` below the lifetime you measured with `myclimate watch`.

## Upgrading or rolling back

Build a new tarball and `hb-service add` it again. To roll back, install the previous tarball (keep
`ops/out/`) or restore last night's backup. Accessories keep their identity because the UUIDs
derive from the serial numbers.
