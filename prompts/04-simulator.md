---
description: Phase 2 — MyClimate module simulator with quirk scenarios and integration tests
---
# Prompt 04 — Simulator

## Read first

- `docs/PROTOCOL.md`, especially §4 (quirks)
- Prompt 02's recommended scenarios

## Do

A. **Fake module** in `packages/myclimate/src/sim`
   - Listens for UDP discovery (port configurable), connects back to the client's TCP port, and answers installation, getzoneinfo and postzoneinfo as described in `PROTOCOL.md`.
   - Pushes state when it changes.
   - Models the appliance: setpoint, zones, modes, and a `roomTemp` that drifts towards the setpoint while heating.

B. **Quirk switches**, from prompt 02's evidence and the community reports:
   - single client only
   - drop the session after N s
   - ignore broadcast discovery (unicast only)
   - drop X% of acks; slow acks
   - omit `fanSpeed` in some modes
   - split and concatenate TCP writes
   - refuse connections for N s after a drop ("connection table full")

C. **Scenarios** as JSON in `packages/myclimate/scenarios/`; `pnpm sim --scenario flaky` starts one on localhost.

D. **Integration tests**: the prompt 03 client against every scenario. It must reach Ready, survive drops, apply each command exactly once, never break the rate limits, and report health correctly.

## Acceptance criteria

- `pnpm sim --scenario healthy` plus `pnpm myclimate status --host 127.0.0.1` works end to end (dev only).
- Every integration scenario is green, in under 60 s total, using fake or accelerated time.
