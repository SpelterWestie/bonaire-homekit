# @bonaire/comfort-engine

Pure control logic that nudges the Bonaire's setpoint so the room you care about (measured by a
HomePod) reaches its target, even though the heater regulates to the RF Navigator's own sensor.
Specification: `docs/PLAN.md` §6.

```ts
import { initialComfortState, step } from '@bonaire/comfort-engine';

let state = initialComfortState();
const out = step(state, {
  mode: 'heat',
  targetC: 21,
  navigatorC: 21,                                             // module roomTemp
  readings: [{ room: 'bedroom', temperatureC: 18.5, at: Date.now() }],
  sourceRooms: ['bedroom'],
}, Date.now());
state = out.state;
out.setpointC; // 24 — send it through CommandGate if out.changed
out.reasons;   // why
```

No I/O, no timers: call `step` on a tick (the plugin uses 60 s) and whenever a new reading arrives.

## How it decides

1. **Readings.** Each source room's latest reading must be fresh (≤ 20 min), plausible (0–45 °C)
   and not a sudden jump (> 5 °C within 2 min). Valid readings are averaged into `T_room`.
2. **Δ = Navigator − T_room**, smoothed with an EMA (20-minute half-life).
3. **Trim.** After a 60-minute warm-up, every 30 minutes: +1 if the room is more than 0.5 °C
   under target, −1 if more than 0.5 °C over, within ±3. It won't push further in a direction the
   cap already blocks (anti-windup), and it resets when the target or mode changes.
4. **Setpoint** = `roundHalfUp(target + Δ + trim)`. Heating: never above target + 3 °C (cooling:
   never below target − 3 °C). Moving in the direction that reduces output is always allowed,
   down to the appliance range.
5. **Throttle.** Recomputed at most every 10 minutes, immediately on a target or mode change.
6. **Staleness.** When readings stop, Δ and the trim fade to zero over 15 minutes, so the
   heater falls back to plain Navigator control.

Only heat and refrigerated cool are controlled. In evap, fan and off modes the engine returns no
setpoint and forgets what it learned.

## Tuning knobs (`ComfortConfig`)

| Knob | Default | Effect |
|---|---|---|
| `enabled` | `true` | Off = setpoint follows the target exactly |
| `capC` | 3 | Maximum upward bias (heating) / downward bias (cooling) |
| `emaHalfLifeMin` | 20 | Higher = steadier Δ, slower to react to a moved Navigator |
| `trimEnabled` | `true` | Removes the steady shortfall Δ alone leaves (see below) |
| `trimIntervalMin` | 30 | Time between trim steps |
| `trimWarmupMin` | 60 | No trim until control has run this long |
| `trimDeadbandC` | 0.5 | How far off target the room must be before trimming |
| `trimMin` / `trimMax` | −3 / +3 | Trim bounds |
| `staleAfterMin` | 20 | Readings older than this are ignored |
| `decayMin` | 15 | Fade time back to plain Navigator control |
| `updateIntervalMin` | 10 | Minimum time between setpoint changes |
| `minChangeC` | 1 | The protocol takes whole degrees |
| `hysteresisC` | 0.25 | Holds the setpoint until the unrounded value is 0.5 + this past it; only with the trim on (0 = off) |
| `plausibleMinC` / `plausibleMaxC` | 0 / 45 | Readings outside are ignored |
| `maxJumpC` / `maxJumpWindowMin` | 5 / 2 | Spike rejection |
| `heatRange` / `coolRange` | 10–28 / 18–30 | Appliance limits (CommandGate clamps again) |

## What the two-room model shows

`src/thermal.ts` is a toy model (twin of `docs/comfort-toy-model.py`). Comfort-room mean after
warm-up, target 21 °C (19 °C for the night case):

| Scenario | Plain thermostat | Δ only | Δ + trim |
|---|---|---|---|
| Mild room difference | 19.6 | 20.6 | 21.5 |
| Moderate | 19.0 | 19.9 | 21.6 |
| Large (beyond the +3 °C cap) | 17.7 | 19.2 | 19.2 (capped) |
| Night, Navigator's zone closed | 19.2 | 18.3 | 19.2 |

When the rooms differ by more than the cap, fix it physically (zoning, or keep the RF Navigator
nearer the comfort room) rather than by raising the cap.

With a ±3 °C daily outside swing over 72 hours (`outsideSwingC: 3`), the 0.25 °C hysteresis cut
setpoint changes after warm-up from 61 to 36 across the mild, moderate and night scenarios
(Python model: 55 to 42), with comfort-room means within 0.25 °C of plain rounding. Each change
is a command to the module and a new number on the Navigator.
