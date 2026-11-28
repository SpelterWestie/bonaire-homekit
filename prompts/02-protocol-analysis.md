---
description: Phase 1 — analyse probe logs and captures; update PROTOCOL.md; create fixtures
---
# Prompt 02 — Protocol analysis

## Inputs

- `captures/logs/*.log` (probe transcripts)
- `captures/*.pcap` / `*.pcapng`, or tshark text exports (if any)
- `captures/LOG.md`: my notes, with the times I did things on the Navigator

## Do

A. **Timeline.** For each session: discovery → connect → messages → close. Report session durations, ack latencies (min, median, max), and any unsolicited pushes with what preceded them (match against the times in `LOG.md`). Use the pcaps to answer whether several documents ever share a TCP segment.

B. **Update `docs/PROTOCOL.md`.**
   - Change KNOWN or VERIFY to VERIFIED, with the date and log filename, for everything confirmed.
   - Add any new fields or messages.
   - Answer the §6 open questions, or mark them "still unknown".
   - Don't delete community information; mark contradictions explicitly.

C. **Fixtures** in `packages/myclimate/test/fixtures/`: one file per message type, plus whole-session transcripts. Sanitise: IPs become 192.0.2.x, MACs become 02:00:00:00:00:xx. Keep zone names unless I say otherwise.

D. **Simulator scenarios.** Recommend scenarios for prompt 04 from what you observed: timings, drops, pushes, missing fields.

E. **Session settings.** Recommend the recycle interval, poll interval and ack timeout, with the evidence behind each.

## Acceptance criteria

- The `PROTOCOL.md` diff is reviewable, and every VERIFIED item cites a log.
- Every fixture parses with the prompt 01 codec (add a test that loads them all).
- A short "what we still don't know" list.

## Stop and ask me if

- The logs contradict `PROTOCOL.md` in a way that affects safety, such as setpoint semantics or units.
