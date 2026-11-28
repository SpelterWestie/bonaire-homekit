---
description: Phase 3 — implement and prove the comfort engine (feed-forward on Δ plus slow trim)
---
# Prompt 05 — Comfort engine

`docs/PLAN.md` §6 is the specification. Read it carefully first. `docs/comfort-toy-model.py` is a small Python model of the same loop; use it to understand the behaviour, then implement properly in TypeScript (don't port its shortcuts).

## Do

A. **Pure core:** `step(state, inputs, now) → { state, desiredSetpoint?, reasons[] }`.
   - Inputs: the user's target, mode and appliance, the Navigator's `roomTemp`, room readings with timestamps, the comfort source, and config.
   - No I/O and no timers.

B. **Implement**
   - Reading validation: plausibility (0–45 °C; no jump above 5 °C in 2 minutes) and staleness (20 minutes).
   - Source fusion: a single room, or the average of a set.
   - Feed-forward: an EMA of Δ with a configurable half-life (default 20 minutes).
   - Trim: whole-degree steps every 30 minutes after a warm-up period (+1 if the room is more than 0.5 °C under target, −1 if more than 0.5 °C over), bounded to ±3, reset on target or mode change.
   - Staleness: Δ and the trim decay to 0 over 15 minutes when readings are stale.
   - `S = roundHalfUp(target + Δ + trim)`, then the **asymmetric bound**: heating `S ≤ target + 3` (cooling `S ≥ target − 3`), and always within `[S_min, S_max]`.
   - Update throttle: at most every 10 minutes, unless the target or mode changed. Change threshold: 1 °C.
   - Active only in heat and refrigerated cool. Evap and fan modes pass through without a setpoint.
   - All parameters configurable, with the defaults above.

C. **Reasons:** a human-readable explanation of every decision, for logs and the app's diagnostics. Include an explicit "capped at target + 3 °C" reason when the bound is active.

D. **Tests**
   - The worked example in `PLAN.md` §6 as an example test.
   - fast-check properties for invariants 1, 2, 4 and 6 over random input sequences.
   - Simulated 24-hour days on a two-room thermal model (port the scenarios from `docs/comfort-toy-model.py`): mild and moderate room differences, and night with the Navigator's zone switched off, must hold the comfort room within ±1 °C of target after warm-up. The large-difference scenario must stay capped at target + 3 °C and report that reason.

## Acceptance criteria

- All tests green; the invariant properties run at least 10,000 cases.
- `packages/comfort-engine/README.md` explains each tuning knob and its default.
