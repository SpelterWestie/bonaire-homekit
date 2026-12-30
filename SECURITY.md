# Security

This is a home project: it runs on your own network and controls a gas heater through the
manufacturer's Wi-Fi module. Please report anything that could let someone else control or watch
that system.

## Reporting a problem

Use GitHub's private vulnerability reporting: the repository's **Security** tab →
**Report a vulnerability**. Please don't open a public issue for a security problem. Replies are
best effort.

## What the bridge exposes

| Surface | Where it listens | Protection |
|---|---|---|
| HomeKit (HAP), port 51826 | Your network | HomeKit pairing with a random setup code; encrypted sessions |
| Relay API, port 8587 | 127.0.0.1 only, unless `relay.bindAddress` is set | Bearer token of 16+ characters, at least 8 of them different, compared in constant time; 8 KB body limit; per-room rate limit; refused requests are logged without the token |
| Problem reports from the HomeClimate app | Over HomeKit, like the switches | Only people in your Home can send them. At most 30 an hour, 32 KB each and 256 KB unpacked; anything that doesn't parse is refused; the text can't format a GitHub issue or mention anyone in it. `appReports.enabled: false` turns them off |
| Module session, TCP port 10003 | All interfaces (the module connects back to it) | Only connections from the module's address are accepted. `module.host` is required, so the plugin won't start without it; the installer sets it |
| Discovery, UDP to port 10001 | Sent to the module, or broadcast on your network | None; it's the module's own protocol |

## Keep these private

- **`.env`** holds the relay token and, if you use it, the GitHub token for problem reports. It's
  gitignored, and `ops/install-bridge.sh` makes it readable by you only.
- **The Homebridge storage folder** (`~/.homebridge` on a Mac) holds the HomeKit pairing keys,
  the setup code and the config. The installer makes it readable by you only, and
  `ops/backup-homebridge.sh` writes archives that only you can read. Store backups somewhere
  private.
- **Problem reports** (`bonaire-local/app-reports` in the storage folder) show when someone used the
  app and what they changed. The bridge only posts them to a private GitHub repository, and checks
  that it's private each time. Give its token access to that repository alone, with nothing but
  **Issues: Read and write**.
- **The bridge log** prints the HomeKit setup code when Homebridge starts. Remove it, and any
  token, before sharing a log.
- **`captures/`** (protocol captures and probe transcripts) is gitignored. Captures can contain
  your module's serial number and network details: sanitise them before sharing, as the test
  fixtures are (`AGENTS.md` rule 8).

## Known limits

- **The module has no authentication.** Anything on your network can control it, as the Bonaire
  app does. Keep it off guest networks, and keep untrusted devices off the network it's on.
- **The relay API uses plain HTTP.** On 127.0.0.1 that doesn't matter. If you set
  `relay.bindAddress` so a relay on another device can reach it (a home hub, or a Mac when the
  bridge runs on a Pi), the token crosses your network unencrypted, and anyone who can see that
  traffic could post readings. Prefer running the relay on the same computer as the bridge.
- **Readings steer the setpoint, within limits.** Someone with the relay token could post false
  readings, but comfort control can't move a heating setpoint more than 3 °C above your target,
  can't turn the system on or off, and every write goes through the clamps in `AGENTS.md` rules
  3–5.

Problems in Homebridge, HAP-NodeJS, Apple Home or the module's firmware belong with those projects
or the manufacturer.
