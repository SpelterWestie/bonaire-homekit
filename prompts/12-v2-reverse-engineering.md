---
description: Phase 1B — MyClimate 2.0 (INTIOT01) spike: does a local interface exist?
---
# Prompt 12 — v2 spike

Use this only if the module's label says INTIOT01.

## Read first

- `docs/REVERSE-ENGINEERING.md` §0–§2 and §4, and `AGENTS.md`.

This is observation only: no firmware dumping, no attacks on Bonaire's cloud, nothing that defeats other users' security.

## Do

A. **Session plan** for 2–3 evenings: the exact commands (nmap, dns-sd, tcpdump and Wireshark filters), what to do in the app while capturing, and what to save where.

B. **Analysis.** When I provide outputs (scan results, DNS logs, pcap exports, jadx output paths, nRF Connect screenshots), analyse them. Build a table of endpoints, ports and services with the evidence for each. Determine whether the app ever talks to the module directly, over the LAN or over BLE, after setup.

C. **Candidate local API.** For anything promising, draft a "v2" section in `docs/PROTOCOL.md` using the v1 structure, with VERIFY markers and the next experiment that would confirm each item.

D. **Decision memo** as ADR-007 in `docs/DECISIONS.md`, using the table in `REVERSE-ENGINEERING.md` §4.4: LAN API, BLE or cloud-only, with a recommendation and its risks.

## Constraints

- APKs, jadx output and pcaps stay in `captures/` (gitignored). Quote only the minimum needed in docs.

## Stop and ask me

- Before any step that would change the module's configuration (reset, re-pairing). It could leave us without a working system.
