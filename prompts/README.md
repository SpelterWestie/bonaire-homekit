# Building with coding agents

The project was built phase by phase with coding agents. Each prompt here is one step; `AGENTS.md`
holds the hard safety rules every agent follows, and `CLAUDE.md` adds Claude Code specifics. Use
the prompts to review, extend or rebuild a part. Run `99-review.md` after any phase a local model
did.

## The build sequence

1. **Confirm the module is v1 and reachable** (gates G0 and G1). On a Mac on the home Wi-Fi (off
   any work VPN), with the Bonaire app closed on every phone:

   ```bash
   pnpm install && pnpm bundle
   node packages/myclimate/dist/myclimate-probe.mjs discover --host <module-ip> --verbose
   node packages/myclimate/dist/myclimate-probe.mjs info --host <module-ip>
   node packages/myclimate/dist/myclimate-probe.mjs status --host <module-ip>
   ```

   These only read. Transcripts land in `captures/logs/` (gitignored). Paste the output into a
   session with `02-protocol-analysis.md`. The one guarded write for G1 (`set --setpoint … --live`)
   is yours to run, after reviewing the dry run.
2. **Pair the dev bridge** into a "Climate Dev" home and run
   `packages/homebridge-bonaire-local/TESTING.md`.
3. **Check G2:** can Shortcuts on the always-on Mac read a HomePod's temperature?
   (`relay/SHORTCUT.md`)
4. **Build the app** on a Mac with Xcode (`ios/HomeClimate/README.md`), then run its `TESTING.md`
   against Climate Dev.
5. **Deploy** (`ops/README.md`; on the always-on Mac, `ops/install-bridge.sh`), soak for 7 days
   (gate G3), then hand over to the family.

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

- **Claude Code:** paste a prompt file's contents, or make them slash commands with
  `mkdir -p .claude/commands && cp prompts/*.md .claude/commands/` and run `/00-kickoff`.
- **Local models through Claude Code:** LM Studio exposes an Anthropic-compatible endpoint. Set
  `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` as shown in `docs/PLAN.md` §11 and run
  `claude --model <model-id>`. Work one lettered step at a time.
- **Other harnesses:** most read `AGENTS.md` automatically. Paste the prompt text.

## Safety in one paragraph

The agent never talks to the real heater. Live commands only exist behind a `--live` flag that you
run yourself. Every write passes one gate with clamps and rate limits. The comfort logic can never
raise the setpoint more than 3 °C above your target, and never switches the system on or off.
Nothing touches the gas appliance, its wiring or the module's firmware.
