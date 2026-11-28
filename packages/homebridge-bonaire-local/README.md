# homebridge-bonaire-local

Homebridge 2 platform plugin for a Bonaire ducted system with the **MyClimate v1 Wi-Fi module**
(label TRXCLI02). It talks to the module over its local protocol (no cloud) and adds HomePod-driven
comfort control.

Accessories (stable serial numbers, see `docs/PLAN.md` §7): Heating thermostat, Evaporative
Cooler, one switch per zone, Heat Boost and Heat Eco, Comfort source switches, a sensor for each
HomePod room, the Navigator's own sensor, and two health contact sensors (Bonaire Link and Sensor
Relay).

- Configuration: `config.schema.json`, or the example in `ops/homebridge-config.example.json`.
- Deployment: `ops/README.md`.
- HomePod relay: `relay/SHORTCUT.md`.

Safety: every write goes through CommandGate (clamps, rate limits, ack and read-back). Comfort
control never switches power and never raises the setpoint more than 3 °C above your target. A
change made at the Navigator pauses comfort control for `overrideHours`.
