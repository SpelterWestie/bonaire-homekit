---
description: Phase 4 — Homebridge plugin (HAP accessories, comfort wiring, relay API)
---
# Prompt 06 — Homebridge plugin

## Read first

- `docs/PLAN.md` §6–§8 and `AGENTS.md`
- The current Homebridge 2 plugin developer docs (dynamic platform, child bridge, `config.schema.json`). Note the HAP-NodeJS v1 changes, such as the removed `getValue()` and enums moved under `api.hap`, before writing code.

## Do

A. **Dynamic platform** `BonaireLocal` in `homebridge-bonaire-local`
   - `config.schema.json`: module host, local address, ports, clamps, comfort settings, relay port (default 8587), the name of the env var holding the relay token, sensor room ids, and simulator mode.
   - Accessories as in `PLAN.md` §7, built from the installation response, so only installed appliances and zones appear.
   - Stable UUIDs derived from the serial numbers. Restore cached accessories and remove stale ones.

B. **Characteristic mapping**
   - Getters return cached state immediately and never block on the module.
   - Setters go through a per-accessory 1.5 s debouncer into the library's `apply()`.
   - Push updates on state events.
   - Thermostat valid values come from the installation response; TargetTemperature uses whole degrees; Fanv2 RotationSpeed uses `minStep` 12.5.
   - Last-zone guard: refuse and revert the switch.
   - The Boost auto-expiry timer survives restarts.

C. **Comfort engine wiring**
   - Tick every 60 s and whenever new readings arrive; send `desiredSetpoint` through the library.
   - The Comfort source switches behave as a radio group.
   - Republish sensors, with StatusActive false when stale.

D. **Relay API** (node:http or Fastify)
   - `POST /api/v1/sensors/:room` with a bearer token. Body `{ temperature, humidity? }`, each a number or a string such as "19.5°C", "19,5 °C" or "67°F".
   - `GET /api/v1/state` and `GET /healthz`.
   - Bind to the configured LAN address only. zod validation; unknown rooms return 404; at most 1 request per second per room.

E. **Health accessories:** Bonaire Link and Sensor Relay contact sensors, as in `PLAN.md` §6–§7. A Relay Tick switch, off by default in config.

F. **Tests:** mapping unit tests with HAP mocks. Add an end-to-end test running the plugin against the simulator if practical, or a thin harness if not.

## Constraints

- Development config defaults to simulator mode on 127.0.0.1.
- Logs never print the relay token.

## Acceptance criteria

- With `pnpm sim --scenario healthy` running, a local Homebridge loads the plugin as a child bridge, and I can pair it to a test home ("Climate Dev") and control everything. "Hey Siri, set the heating to 21" works.
- Unit tests are green.
- `packages/homebridge-bonaire-local/TESTING.md` holds a manual checklist that I'll run on my phone.

## Stop and ask me

- Before switching the config from the simulator to my real module.
