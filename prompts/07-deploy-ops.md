---
description: Phase 5 — deploy the bridge, nightly backups, runbook and soak report
---
# Prompt 07 — Deploy and soak

Ask me first: Pi or Mac as the host, its OS version, and where the NAS backup share is.

## Do

A. **Host setup scripts** in `ops/`
   - **Pi:** Homebridge (official image or apt repository); pin the Node version; install the plugin from the workspace (`pnpm pack`, then install the tarball); child-bridge config; allow inbound TCP 10003 if ufw is enabled.
   - **Mac:** Homebridge via `hb-service` (launchd); a firewall allowance for node; `pmset` guidance; a note on what FileVault means for logging in again after a power cut.

B. **Backup:** a nightly copy of Homebridge storage (`persist/`, `accessories/`, `config.json`, plugin state) to the NAS, kept for 14 days. Write restore instructions and test them on a scratch directory.

C. **Soak report:** `ops/soak-report` reads N days of bridge logs and metrics and writes markdown covering availability %, sessions per day, drops, ack latency p50 and p95, retries, unresolved commands and relay freshness %. End with a pass/fail line for gate G3 (`PLAN.md` §5).

D. **Runbook** in `ops/RUNBOOK.md`: restart, logs, re-pairing, power-cycling the module, what each health sensor means, and how to roll back a plugin version.

## Acceptance criteria

- I can deploy onto a clean host by following `ops/README.md`.
- The soak report runs on sample logs generated with the simulator.
