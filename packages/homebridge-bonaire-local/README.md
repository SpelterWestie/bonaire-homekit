# Bonaire MyClimate (local) for Homebridge

Local Apple Home control for Bonaire ducted heating and cooling through the **MyClimate v1 Wi-Fi
module** (label TRXCLI02). The plugin talks to the module over your home network, the same way the
Bonaire app does: no cloud, no accounts. If you have HomePods, their temperature readings can steer
the heater's setpoint, within strict limits, so the room you care about reaches your target.

> **Experimental.** In daily use on one system: a v1 module (firmware 1.2.3), gas heating,
> refrigerated cooling, two zones and an RF Navigator. Other setups are untested, and the newer
> MyClimate 2.0 module (INTIOT01) isn't supported. Reports from other systems are very welcome:
> [open an issue](https://github.com/SpelterWestie/bonaire-homekit/issues/new/choose).

## What you get in Apple Home

- **A thermostat:** off, heat or cool, and the target temperature.
- **A switch per zone**, plus Heat Boost and Heat Eco, and an evaporative cooler where the system
  has one.
- **Health sensors:** "Bonaire Link" opens when the module has been unreachable for five minutes,
  and "Sensor Relay" when HomePod readings stop arriving, so an automation can tell you.
- **With HomePod readings:** a temperature sensor per room, a thermostat that shows a HomePod's
  temperature instead of the Navigator's, and optional comfort control.

## Before you start

- Give the module a fixed address (a DHCP reservation) on a 2.4 GHz network.
- Close the Bonaire app on every phone. The module talks to one client at a time.
- Homebridge 1.8 or later (tested on 1.11 and 2.5), with Node.js 22.23.5, 24.22.3 or 26.13.1 or
  later, on the module's subnet. The module connects back to Homebridge on TCP port 10003, so allow
  that through any firewall on the Homebridge machine.

## Install

1. In the Homebridge UI, open **Plugins**, search for **Bonaire**, and install **Bonaire MyClimate
   (local)**.
2. In the plugin's settings, enter the module's address under **Module → Module IP**. It's
   required: the plugin only accepts connections from that address. Leave the rest at the
   defaults to start with.
3. Save and restart Homebridge. The thermostat and the zone switches appear in the Home app.

If you edit `config.json` by hand, this is the smallest working platform entry:

```json
{
  "platform": "BonaireLocal",
  "name": "Bonaire",
  "module": { "host": "192.168.1.50" }
}
```

Every option is in the settings form, and there's a fuller example in
[ops/homebridge-config.example.json](https://github.com/SpelterWestie/bonaire-homekit/blob/main/ops/homebridge-config.example.json).

## HomePod readings (optional)

Homebridge can't read other HomeKit accessories, so a shortcut on an always-on Mac reads each
HomePod's temperature through Apple Home and posts it to the plugin every two minutes.

1. In the settings, under **Comfort control → Rooms**, add a room for each HomePod. Give it the
   zone it's in if your system has zones: the readings then follow the zones that are on.
2. Under **HomePod relay API → Token**, set a random token of 16 characters or more, with at least
   8 different ones. `openssl rand -hex 24` makes one.
3. Build the "Climate Relay" shortcut:
   [relay/SHORTCUT.md](https://github.com/SpelterWestie/bonaire-homekit/blob/main/relay/SHORTCUT.md).
   If Homebridge isn't on the Mac that runs the shortcut, also set **Bind address** to the
   Homebridge machine's LAN address. The token then crosses your network in plain HTTP:
   [SECURITY.md](https://github.com/SpelterWestie/bonaire-homekit/blob/main/SECURITY.md) explains
   the trade-off.

Comfort control uses the readings to nudge the setpoint so the room reaches your target. It's on by
default. You may prefer to switch it off (**Comfort control → Enabled**) for the first day, until
the readings arrive steadily.

## Safety

- Every write to the module goes through one gate, with clamps (heat 10–28 °C by default and never
  wider than 10–30 °C, cool 18–30 °C) and rate limits (at least 5 seconds between commands, at
  most six a minute).
- Comfort control never switches the system on or off, and never raises the heating setpoint more
  than 3 °C above your target.
- The Navigator stays the thermostat. A change made at the Navigator pauses comfort control, for
  two hours by default.
- Nothing here modifies the appliance, its wiring or the module's firmware.

## When something's wrong

- **"Bonaire Link" is open, or the Home app shows "No Response":** the module has been unreachable
  for five minutes or more. Check that it still has its reserved address and that the Bonaire app
  is closed. Shorter drop-outs happen on some networks: the plugin waits them out, and a change you
  make during one is sent when the module is back.
- **Someone saw an error in the HomeClimate app** (1.1.0 or later): if they agreed to send problem
  reports, the plugin has the app's log and its own from the same minutes, in
  `bonaire-local/app-reports` in the Homebridge storage folder. It can also open an issue for each
  in a private GitHub repository of yours (**Problem reports from the HomeClimate app** in the
  settings):
  [how to set that up](https://github.com/SpelterWestie/bonaire-homekit/blob/main/ops/README.md#problem-reports-from-the-app).
- Turn on Homebridge's debug mode (`-D`) to see what the plugin is doing.
- More in the
  [runbook](https://github.com/SpelterWestie/bonaire-homekit/blob/main/ops/RUNBOOK.md), and how
  the module behaves in
  [docs/PROTOCOL.md](https://github.com/SpelterWestie/bonaire-homekit/blob/main/docs/PROTOCOL.md).

## Links

- [The project](https://github.com/SpelterWestie/bonaire-homekit#readme): how it works, the full
  setup on an always-on Mac, and development
- [Changelog](https://github.com/SpelterWestie/bonaire-homekit/blob/main/CHANGELOG.md)
- [Report a problem](https://github.com/SpelterWestie/bonaire-homekit/issues/new/choose), or a
  [security issue](https://github.com/SpelterWestie/bonaire-homekit/blob/main/SECURITY.md)

## Disclaimer

This project isn't affiliated with, endorsed by or supported by Bonaire or its owners. Bonaire and
MyClimate are trademarks of their owners. You're responsible for your system: use it at your own
risk. MIT licence.
