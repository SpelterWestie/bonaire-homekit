---
description: Phase 1 — minimal probe CLI for the MyClimate v1 module (read-only by default)
---
# Prompt 01 — Probe CLI

**Precondition:** the module's label says TRXCLI02 (v1). If it says INTIOT01, stop and use prompt 12 instead.

## Read first

- `docs/PROTOCOL.md` (all) and the hard rules in `AGENTS.md`.

## Goal

A small, honest tool I can run on my LAN to verify the protocol on my unit and capture raw transcripts. It's the first slice of `packages/myclimate`, not a throwaway.

## Do

A. **Codec** (`src/codec.ts`)
   - A stream framer that accepts arbitrary TCP chunks and emits complete `<myclimate>…</myclimate>` documents. It must handle split chunks, several documents in one chunk, whitespace or garbage between documents, and an optional XML declaration.
   - Parse into `{ verb: 'get' | 'post' | 'response' | 'delete', name: string, fields: Record<string, string>, appliances?: { type: string; zoneList: string[] }[], raw: string }`. Preserve unknown fields.
   - Serialise requests (discovery, installation, getzoneinfo, postzoneinfo, delete).
   - Unit tests from the examples in `PROTOCOL.md`, including split and concatenated chunks.

B. **Transport** (`src/transport.ts`)
   - TCP listener on 10003 (configurable).
   - UDP discovery sender: unicast to `--host` first, broadcast fallback after 3 s; `--unicast-only` and `--broadcast-only` flags.
   - Local address auto-detection (the interface on the module's subnet), with a `--local-address` override.

C. **CLI** (`src/cli.ts`, bin name `myclimate`)
   - `discover`: report how the module answered (unicast or broadcast) and how long it took.
   - `info`: the installation response.
   - `status`: getzoneinfo.
   - `watch --minutes N`: log everything; report pushes and when the session dropped.
   - `set` with `--setpoint`, `--mode`, `--zones`, `--system` and `--fan`. Without `--live`, print the exact XML it would send and exit without opening sockets. Clamp the setpoint to 10–28 whatever the flags say.
   - Always send `delete connection` on exit, including Ctrl-C.

D. **Logging.** Append every message in and out to `captures/logs/<ISO-timestamp>-<command>.log`, with direction (`>>` / `<<`), a millisecond timestamp and the raw XML. Print a readable summary to stdout.

E. **Package README:** how to run each command, plus a discovery-failure checklist (same subnet, 2.4 GHz, phone apps closed, macOS firewall allowing inbound TCP 10003 for node, try `--unicast-only` and `--broadcast-only`).

## Constraints

- Don't run anything against my network yourself. Test against an in-process stub; the full simulator comes in prompt 04.
- Dependencies: at most a small XML parser and an argument parser.

## Acceptance criteria

- `pnpm -r test` is green, and the framer tests cover split, concatenated and garbage-between cases.
- `pnpm myclimate set --setpoint 21` (no `--live`) prints the XML and exits 0 without opening sockets.
- You give me the exact commands to run on my LAN, in order (discover, info, status, a 30-minute watch), and say what to paste back. The `set --live` tests come later with someone at the Navigator (`REVERSE-ENGINEERING.md` §3.3).
