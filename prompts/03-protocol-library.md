---
description: Phase 2 — harden the protocol library (session state machine, command gate, health)
---
# Prompt 03 — Protocol library

## Read first

- `docs/PROTOCOL.md` (VERIFIED items first)
- `docs/PLAN.md` §6, the safety invariants
- The fixtures from prompt 02

Work through steps A–D in order and commit after each.

## Do

A. **Session manager** as an explicit state machine: Idle → Discovering → AwaitingConnect → Installing → Ready → Recycling → Backoff.
   - Unicast discovery first, broadcast fallback; exponential backoff capped at 60 s.
   - Proactive recycling (default from prompt 02's evidence) with `delete connection`; recycle silent sessions too (no traffic for N s).
   - Typed events: `state`, `installation`, `zoneInfo`, `health`.

B. **CommandGate and queue**
   - Allowed fields only. Clamps: heat 10–28, cool 18–30, fan 1–8, zones non-empty and a subset of installed zones.
   - Coalesce queued changes; keep one command outstanding.
   - Ack correlation (the next `response/postzoneinfo`), 3 s timeout, up to 3 retries, then mark the link degraded and force a re-read.
   - Rate limits: at least 5 s between commands, at most 6 per minute.
   - After each ack, request getzoneinfo. Resolve the caller's promise only when state reflects the change; otherwise report the mismatch.

C. **State store and health**
   - Last-known installation and zone info, with timestamps.
   - `healthy` means Ready, with state less than 90 s old.
   - Counters: sessions, drops, acks, retries, and an ack-latency histogram.

D. **Public API** (stable; the plugin depends on it)

   ```ts
   const client = createMyClimateClient(config);
   client.on('state', (s) => { /* ... */ });
   await client.apply({ setPoint: 21 });
   client.health();
   await client.close();
   ```

## Constraints

- The library never imports Homebridge.
- All timing is injectable (fake timers in tests).

## Acceptance criteria

- Unit tests for every state transition and for the gate's clamps and rate limits, including fast-check properties: no sequence of `apply()` calls can produce a setpoint outside the clamps or break the rate limits.
- Fixture replay tests pass.
- Coverage of at least 90% on the session and gate modules.
