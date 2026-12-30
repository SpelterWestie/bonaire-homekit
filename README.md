# Bonaire MyClimate for Apple Home

[![CI](https://github.com/SpelterWestie/bonaire-homekit/actions/workflows/ci.yml/badge.svg)](https://github.com/SpelterWestie/bonaire-homekit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/homebridge-bonaire-local)](https://www.npmjs.com/package/homebridge-bonaire-local)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

Local HomeKit control for Bonaire ducted heating and cooling, through the **MyClimate v1 Wi-Fi
module** (label TRXCLI02), with HomePod temperatures driving comfort.

<!-- screenshot: ![The bridge in the Home app](docs/images/home-app.png) -->

The Bonaire app talks to the module over your home network, and so does this project: a
[Homebridge](https://homebridge.io) plugin that speaks the module's local protocol and presents
the system to Apple Home. No cloud, no extra accounts. On top of that it reads your HomePods'
temperature sensors and nudges the heater's setpoint, within strict limits, so the room you care
about reaches the temperature you asked for, not just the spot where the Navigator sits.

> **Status:** in daily use on one system since December 2026: a MyClimate v1 module (firmware
> 1.2.3), gas heating and refrigerated cooling, two zones, an RF Navigator. Other setups are
> untested, and the newer MyClimate 2.0 module (INTIOT01) isn't supported. Treat it as
> experimental. Details: [docs/STATUS.md](docs/STATUS.md).

## What you get in Apple Home

- **A thermostat:** off, heat or cool, and the target temperature. Its current temperature comes
  from the HomePod in the zone that's on (the average when several are), or the Navigator's
  reading.
- **A switch per zone**, plus Heat Boost and Heat Eco switches, and an evaporative cooler where
  the system has one.
- **Comfort control** (optional): the bridge compares a HomePod's reading with the Navigator's and
  adjusts the setpoint so that room reaches your target.
- **HomePod rooms linked to zones**: turn upstairs on and the upstairs HomePod is the one that
  counts.
- **Health sensors:** "Bonaire Link" and "Sensor Relay" contact sensors open when the module or
  the HomePod readings go missing, so automations can tell you.
- Siri, Control Centre, scenes, automations and remote access through your home hub, all from
  Apple. Scenes that switch floors work, because the bridge applies a scene's zone changes
  together.

## How it works

```mermaid
flowchart TB
    subgraph apple["Apple Home"]
        home["Home app, Siri,<br/>automations, family app"]
        homepods["HomePod minis<br/>temperature sensors"]
    end
    subgraph host["Always-on Mac"]
        relay["Climate Relay shortcut<br/>every 2 minutes"]
        subgraph bridge["Homebridge 2 + homebridge-bonaire-local"]
            api["Relay API<br/>127.0.0.1:8587, token"]
            comfort["Comfort engine"]
            gate["CommandGate<br/>clamps, rate limits"]
            session["MyClimate session"]
        end
    end
    module["MyClimate v1<br/>Wi-Fi module"]
    system["Bonaire heater, cooling<br/>and RF Navigator"]

    home <-->|"HomeKit (HAP)"| bridge
    homepods -.->|"read through Home"| relay
    relay -->|"POST reading"| api
    api --> comfort --> gate
    gate --> session
    session <-->|"UDP 10001 discovery<br/>TCP 10003 XML"| module
    module ---|"control cable"| system
```

- **The session** finds the module with a UDP discovery message, and the module connects back to
  the bridge over TCP for an XML session. The protocol was documented clean-room from captures and
  community notes, with every fact marked VERIFIED or not:
  [docs/PROTOCOL.md](docs/PROTOCOL.md).
- **CommandGate** is the only way to write to the module: allowed fields, clamps, rate limits, and
  a read-back to confirm each change.
- **HomePod readings** aren't available to bridges or apps, but Shortcuts can read them. A shortcut
  on the Mac posts them to the bridge's relay API every two minutes ([relay/](relay/)).
- **The comfort engine** is a set of pure, tested functions: it smooths the difference between the
  Navigator and the room, and moves the setpoint in bounded steps
  ([packages/comfort-engine](packages/comfort-engine)).
- **The module is the weak link.** It accepts one client at a time and can drop off Wi-Fi. The
  bridge reconnects by itself, holds HomeKit changes until the link is back, and only shows
  "No Response" after 5 minutes ([docs/DECISIONS.md](docs/DECISIONS.md) ADR-014 and ADR-017).

The design, options and HomeKit model are in [docs/PLAN.md](docs/PLAN.md).

## Safety

This controls a gas heater, so the limits are built into the lowest layer and the tests:

- Heating setpoints stay within 10–28 °C (configurable, never wider than 10–30), cooling within
  18–30 °C, fan speed 1–8, and at least one zone stays on.
- At least 5 seconds between commands and at most 6 a minute. HomeKit changes are debounced by
  1.5 s.
- Comfort control never turns the system on or off or changes its mode. It never raises a heating
  setpoint more than 3 °C above your target, or lowers a cooling setpoint more than 3 °C below it.
  A change made at the Navigator pauses it.
- The Navigator stays the thermostat. If the bridge stops, the system carries on as before.
- Nothing here modifies the appliance, its wiring or the module's firmware.

## Requirements

- A Bonaire ducted system with a **MyClimate v1 Wi-Fi module** (TRXCLI02) and a Navigator. Give
  the module a fixed address (a DHCP reservation) on a 2.4 GHz network.
- Close the Bonaire app on every phone: the module talks to one client at a time.
- Homebridge 1.8 or later (tested on 1.11 and 2.5) with Node.js 22.23.5, 24.22.3 or 26.13.1 or
  later (the November 2026 security releases), on the module's subnet. The full setup below brings
  its own Homebridge and needs an always-on **Mac** or a **Raspberry Pi**.
- For HomePod readings: HomePod minis or HomePods (2nd generation), and a Mac signed into an Apple
  Account that's a member of your home, to run the relay shortcut.

## Getting started

If you already run Homebridge, install the plugin from the Homebridge UI. The full setup runs the
bridge from this repo on an always-on Mac, with a status command, backups and a soak report.

### From the Homebridge UI

1. In the Homebridge UI, open **Plugins**, search for **Bonaire** and install **Bonaire MyClimate
   (local)**.
2. In its settings, enter the module's address under **Module → Module IP**. Save, and restart
   Homebridge.
3. For HomePod readings, add a room for each HomePod, set a relay token and build the shortcut:
   the [plugin's README](packages/homebridge-bonaire-local/README.md) has the steps.

### Full setup on an always-on Mac

You need Node.js 22, 24 or 26 and pnpm (`corepack enable`).

1. **Check your module.** These commands only read:

   ```bash
   git clone https://github.com/SpelterWestie/bonaire-homekit.git
   cd bonaire-homekit
   pnpm install && pnpm bundle
   node packages/myclimate/dist/myclimate-probe.mjs discover --host 192.168.1.50 --verbose
   node packages/myclimate/dist/myclimate-probe.mjs status --host 192.168.1.50
   ```

   Use your module's address. If it isn't a v1 module, or the output looks different from
   [docs/PROTOCOL.md](docs/PROTOCOL.md), please open an issue with the output (remove serial
   numbers and addresses first).

2. **Try the bridge against the simulator.** `pnpm dev:bridge` runs Homebridge with the plugin
   and a simulated module. In the Home app, create a separate test home and add "Climate Dev
   Bridge" with the code `031-45-154`. It never talks to your real system.

3. **Install it on the always-on Mac:**

   ```bash
   cp .env.example .env
   ```

   Set `RELAY_TOKEN` in `.env` to a long random string (`openssl rand -hex 24` makes one), then:

   ```bash
   ops/install-bridge.sh --module-host 192.168.1.50 --rooms "lounge,bed1=Main bedroom"
   ops/bridge-status.mjs
   ```

   The bridge runs as a launchd service and starts by itself after a restart. While it's
   unpaired, the status shows a QR code: scan it in the Home app to add "Bonaire Bridge". For a
   Raspberry Pi, see [ops/README.md](ops/README.md).

4. **Add the HomePod readings:** build the "Climate Relay" shortcut
   ([relay/SHORTCUT.md](relay/SHORTCUT.md)), then run `relay/install.sh` on the Mac.

5. **Fine-tune:** link HomePods to zones (`--zones "lounge=downstairs,bed1=upstairs"`), and once
   the link has been steady for a day, turn comfort control on (`--comfort on`). Everything you
   can set: `ops/install-bridge.sh --help`.

When something looks wrong, start with `ops/bridge-status.mjs` and
[ops/RUNBOOK.md](ops/RUNBOOK.md).

## Development

```bash
pnpm check              # typecheck, lint and all tests
pnpm sim --list         # module simulator scenarios, including quirks seen on real hardware
pnpm bundle && pnpm smoke   # real Homebridge + plugin + simulator, driven over HomeKit
pnpm pack:plugin        # the npm package, installed and loaded the way Homebridge would
```

CI runs the checks, the smoke test and the package check on Node.js 22, 24 and 26, and the smoke
test on Homebridge 1.x too. Releases: [docs/RELEASING.md](docs/RELEASING.md) and
[CHANGELOG.md](CHANGELOG.md).

The probe CLI and the simulator live in [packages/myclimate](packages/myclimate). The CLI only
sends a command to a real module when you add `--live`, after showing a dry run.

## Repository layout

| Path | What it is |
|---|---|
| [`packages/myclimate`](packages/myclimate) | Protocol library, session, CommandGate, probe CLI and simulator |
| [`packages/comfort-engine`](packages/comfort-engine) | The comfort loop (pure functions) and a two-room thermal model |
| [`packages/homebridge-bonaire-local`](packages/homebridge-bonaire-local) | The Homebridge plugin and relay API |
| [`ops/`](ops) | Installer, status, backups, soak report and ping log, smoke test, npm package, dev bridge, TestFlight upload, App Store screenshots |
| [`relay/`](relay) | The HomePod relay: shortcut instructions and the Mac LaunchAgent |
| [`ios/HomeClimate`](ios/HomeClimate) | A SwiftUI family app on the HomeKit framework, on the App Store as HomeClimate AirCon |
| [`docs/`](docs) | Plan, protocol, decisions, Home setup, app spec, prior art, status |
| [`prompts/`](prompts), [`AGENTS.md`](AGENTS.md) | How it was built with coding agents |

## Documentation

- [docs/PLAN.md](docs/PLAN.md): goals, architecture, control strategy, HomeKit model, risks
- [docs/PROTOCOL.md](docs/PROTOCOL.md): the module's local protocol, and what was seen on real hardware
- [docs/DECISIONS.md](docs/DECISIONS.md): architecture decision records
- [docs/HOMEKIT-AUTOMATIONS.md](docs/HOMEKIT-AUTOMATIONS.md): Apple Home setup, scenes and automations
- [ops/README.md](ops/README.md) and [ops/RUNBOOK.md](ops/RUNBOOK.md): deployment and troubleshooting
- [docs/FAMILY-APP.md](docs/FAMILY-APP.md): the family app spec
- [PRIVACY.md](PRIVACY.md): the privacy policy for the app and the plugin (neither sends the developer any data)
- [docs/PRIOR-ART.md](docs/PRIOR-ART.md): other projects, their licences and what was learned from them

## How it was built

The project was planned and written with AI coding agents (Claude Code), under the rules in
[AGENTS.md](AGENTS.md): a clean-room implementation of the protocol, no traffic from the agent to
the real module, every write through one gate, and tests before "done". The prompt for each phase
is in [prompts/](prompts).

## Contributing

Issues and pull requests are welcome. Reports from other systems are especially useful:
MyClimate 2.0 modules, evaporative coolers and wired Navigators. The
[issue forms](https://github.com/SpelterWestie/bonaire-homekit/issues/new/choose) ask for what
helps. Run `pnpm check` before opening a pull request. For security problems, see
[SECURITY.md](SECURITY.md).

## Disclaimer

This project isn't affiliated with, endorsed by or supported by Bonaire or its owners. Bonaire and
MyClimate are trademarks of their owners. It uses the module's own local protocol within the
limits above, but you're responsible for your system: use it at your own risk.

## Licence

[MIT](LICENSE).

## Acknowledgements

Protocol facts were cross-checked against community work, especially
[bremor/bonaire_myclimate](https://github.com/bremor/bonaire_myclimate) for Home Assistant. Sources
are cited in [docs/PROTOCOL.md](docs/PROTOCOL.md) and [docs/PRIOR-ART.md](docs/PRIOR-ART.md); no
code was copied. Built on [Homebridge](https://github.com/homebridge/homebridge) and
[HAP-NodeJS](https://github.com/homebridge/HAP-NodeJS).
