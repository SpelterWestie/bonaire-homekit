# Bonaire → Apple Home starter kit

Everything needed to put the Bonaire ducted system into Apple Home, drive comfort from the HomePod minis' temperature sensors, and give the family a simple app. Built to work through with Claude Code or a local-model coding harness. The code for the MyClimate **v1** module is written and tested against a simulator; nothing has touched the real heater yet.

## Status (6 Dec 2026)

| Part | State | Evidence |
|---|---|---|
| Protocol library + probe CLI (`packages/myclimate`) | Built, tested on the simulator | 76 tests; `dist/myclimate-probe.mjs` runs with plain Node |
| Module simulator (`pnpm sim`) | Built | 9 scenarios; used by every integration test |
| Comfort engine (`packages/comfort-engine`) | Built, matches `docs/comfort-toy-model.py` | 24 tests, including safety properties |
| Homebridge plugin (`packages/homebridge-bonaire-local`) | Built, tested in real Homebridge 2.5 | 72 tests; `pnpm smoke` 13/13; `pnpm dev:bridge` for pairing a "Climate Dev" home |
| Deploy, backup, soak tools (`ops/`) | Written; `ops/install-bridge.sh` runs the bridge as a launchd service on the Mac. Tested here against the simulator, with stand-ins for the macOS tools | `ops/README.md`, `ops/RUNBOOK.md` |
| HomePod relay (`relay/`) | Scripts written; the Shortcut is built by hand | `relay/SHORTCUT.md` |
| Family app (`ios/HomeClimate`) | Written, **not yet compiled** (no Xcode here) | `ios/HomeClimate/README.md` |
| Live module (gates G0, G1) | **Passed 29 Nov 2026**: v1 module (TRXCLI02, firmware 1.2.3), heat + refrigerated cool, zones downstairs and upstairs; reads and a setpoint change verified | `docs/PROTOCOL.md` (VERIFIED entries) |
| HomePod relay (gate G2) | **Passed**: the Shortcut on the always-on Mac reads the kitchen HomePod and posts to the bridge. A second HomePod upstairs (5 Dec); each HomePod is linked to its zone, and the readings follow the zones that are on (ADR-015) | `relay/SHORTCUT.md` |
| Bridge on the always-on Mac | Live since 1 Dec 2026 (LaunchDaemon, paired). Wi-Fi to the module fixed 4 Dec. Asking again fixed the failed handshakes. The module has spells of ending sessions every 20 minutes; the bridge rides them out (ADR-017) while a ping log looks for the cause. Next: the 7-day soak (gate G3) | `ops/README.md` §2b, `docs/PROTOCOL.md` §4 |

## Start here

1. **Confirm the module is v1 and reachable** (gates G0 and G1; done 29 Nov 2026). On a Mac on the home Wi-Fi (off any work VPN), with the Bonaire app closed on every phone:

   ```bash
   pnpm install && pnpm bundle
   node packages/myclimate/dist/myclimate-probe.mjs discover --host <module-ip> --verbose
   node packages/myclimate/dist/myclimate-probe.mjs info --host <module-ip>
   node packages/myclimate/dist/myclimate-probe.mjs status --host <module-ip>
   ```

   These only read. Transcripts land in `captures/logs/` (gitignored). Paste the output into a Claude Code session with `prompts/02-protocol-analysis.md`. The one guarded write for G1 (`set --setpoint … --live`) is yours to run, after reviewing the dry run.
2. **Pair the dev bridge** into a "Climate Dev" home and run `packages/homebridge-bonaire-local/TESTING.md`.
3. **Check G2**: can Shortcuts on the always-on Mac read a HomePod's temperature? (`relay/SHORTCUT.md`; passed for the kitchen)
4. **Build the app** on a Mac with Xcode (`ios/HomeClimate/README.md`), then run its `TESTING.md` against Climate Dev.
5. **Deploy** (`ops/README.md`; on the always-on Mac, `ops/install-bridge.sh`), soak for 7 days (gate G3), then hand over to the family.

The prompts in `prompts/` remain the plan for each phase: use them to review, extend or rebuild a part with Claude Code (run `prompts/99-review.md` after any phase a local model did).

## Everyday commands

```bash
pnpm check         # typecheck, lint and all tests
pnpm sim --list    # simulator scenarios
pnpm bundle        # build the probe, simulator and plugin bundles
pnpm smoke         # real Homebridge + plugin + simulator, driven over HAP
pnpm dev:bridge    # the same, advertised on your LAN for a "Climate Dev" home
```

## What's in the kit

| Path | What it is |
|---|---|
| `docs/PLAN.md` | Architecture, options, control strategy, HomeKit model, phases, risks |
| `docs/PROTOCOL.md` | The MyClimate module's local protocol: known, to verify, verified |
| `docs/REVERSE-ENGINEERING.md` | How to verify v1, investigate v2 and (optionally) the RF remote |
| `docs/HOMEKIT-AUTOMATIONS.md` | Apple Home setup, automation recipes, the HomePod relay |
| `docs/FAMILY-APP.md` | The HomeClimate iOS app spec |
| `docs/comfort-toy-model.py` | A two-room model showing how the comfort loop behaves |
| `docs/DECISIONS.md` | Architecture decision records |
| `docs/PRIOR-ART.md` | What others have built (licences, lessons, what we reused) |
| `packages/myclimate` | Protocol library, CommandGate, probe CLI and simulator |
| `packages/comfort-engine` | The comfort loop (pure functions) and a two-room thermal model |
| `packages/homebridge-bonaire-local` | The Homebridge plugin and relay API |
| `ops/` | Packaging, deployment, backups, soak report, smoke test, dev bridge |
| `relay/` | The Mac LaunchAgent and Shortcut instructions for HomePod readings |
| `ios/HomeClimate` | The family app (XcodeGen project) |
| `AGENTS.md` / `CLAUDE.md` | Instructions and hard safety rules for coding agents |
| `prompts/` | One prompt per step, 00–13, plus 99 for review |
| `.env.example`, `.gitignore` | Config template; keeps secrets and captures out of git |

## Prompt index

| # | Prompt | Phase | Suggested model |
|---|---|---|---|
| 00 | Kickoff, ADRs, scaffold | 1 | Claude Code |
| 01 | Probe CLI | 1 | Claude Code |
| 02 | Protocol analysis of your logs | 1 | Claude Code |
| 03 | Protocol library (session, gate, health) | 2 | Claude Code |
| 04 | Simulator and integration tests | 2 | Local or Claude |
| 05 | Comfort engine | 3 | Local or Claude, review with 99 |
| 06 | Homebridge plugin and relay API | 4 | Claude Code |
| 07 | Deploy, backups, soak report | 5 | Local or Claude |
| 08 | HomePod relay | 6 | Local or Claude |
| 09 | iOS scaffold | 7 | Local or Claude |
| 10 | iOS features | 7 | Local or Claude, review with 99 |
| 11 | TestFlight | 7 | Local or Claude |
| 12 | v2 spike (INTIOT01 only) | 1B | Claude Code |
| 13 | RF analysis (optional) | — | Claude Code |
| 99 | Review against criteria and safety rules | any | Strongest available |

## Using the prompts

- **Claude Code:** paste a prompt file's contents, or make them slash commands with `mkdir -p .claude/commands && cp prompts/*.md .claude/commands/` and run `/00-kickoff`.
- **Local models through Claude Code:** LM Studio exposes an Anthropic-compatible endpoint. Set `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` as shown in `PLAN.md` §11 and run `claude --model <model-id>`. Work one lettered step at a time.
- **Other harnesses:** most read `AGENTS.md` automatically. Paste the prompt text.

## Safety in one paragraph

The agent never talks to the real heater. Live commands only exist behind a `--live` flag that you run yourself. Every write passes one gate with clamps and rate limits. The comfort logic can never raise the setpoint more than 3 °C above your target, and never switches the system on or off. Nothing touches the gas appliance, its wiring or the module's firmware.
