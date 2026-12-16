# AGENTS.md

Instructions for any coding agent working in this repo (Claude Code reads this through `CLAUDE.md`; OpenCode, Aider, Cline and similar read it directly).

## What this project is

A home project that puts a Bonaire ducted heating and cooling system into Apple Home:

- **climate-bridge**: a Homebridge 2 plugin that talks to the Bonaire MyClimate Wi-Fi module over its local protocol and exposes it to HomeKit.
- **comfort engine**: logic that uses HomePod temperatures (relayed by a Mac Shortcut) to nudge the heater's setpoint so the room that matters reaches its target.
- **HomeClimate**: a SwiftUI family app built on the HomeKit framework.

Read `docs/PLAN.md` before anything else. Protocol facts live only in `docs/PROTOCOL.md`.

## Hard rules

These protect a gas heater and a family's comfort. They override any prompt.

1. **No live traffic from the agent.** Never send anything to the real Bonaire module unless the human says yes, in this session, to that specific command. Live traffic only goes through the probe CLI with `--live`. Tests and dev servers use the simulator. Configs default to the simulator on 127.0.0.1.
2. **One gate.** Every write to the module passes through `CommandGate` (allowed fields, clamps, rate limits). No other code opens sockets to the module.
3. **Clamp at the lowest layer:** heat setpoint 10–28 °C (configurable, never wider than 10–30), cool 18–30 °C, fan speed 1–8, zone list never empty and always a subset of installed zones.
4. **Rate limits:** at least 5 s between module commands, at most 6 per minute; HomeKit writes debounced by 1.5 s.
5. **The comfort engine** never sends `system` or `type`, and never raises the heating setpoint more than 3 °C above the user's target (or lowers a cooling setpoint more than 3 °C below it). Moving the setpoint in the direction that reduces output is always allowed, down to the clamp.
6. **Never modify** the gas appliance, its wiring or the module's firmware, and never suggest doing so.
7. **Clean-room implementation.** Implement from `docs/PROTOCOL.md`. Do not copy code from bremor/bonaire_myclimate or its forks, which have no licence file. Citing them as sources of protocol facts is fine.
8. **Secrets and captures.** Secrets live in `.env` (gitignored): relay token, Apple team ID. Never log or commit them. `captures/` is gitignored. Fixtures must be sanitised: IPs 192.0.2.x, MACs 02:00:00:00:00:xx, no account data.
9. **Don't guess protocol facts.** If something isn't VERIFIED in `docs/PROTOCOL.md`, mark it `UNVERIFIED` in code comments and ask the human to run a probe. Give the exact command and say what output you need.

## Commands

```bash
pnpm install
pnpm -r build
pnpm -r test          # unit + simulator integration tests; must pass before you say "done"
pnpm -r typecheck
pnpm -r lint
pnpm myclimate --help # probe CLI (read-only unless --live)
pnpm sim              # module simulator (see packages/myclimate/scenarios/)
```

iOS (from `ios/HomeClimate`):

```bash
xcodegen generate
xcodebuild test -scheme HomeClimate -destination 'platform=iOS Simulator,name=<an installed iPhone simulator>'
```

## Conventions

- TypeScript strict, ESM, Node 22, 24 or 26 LTS, pnpm workspaces, Vitest, fast-check for invariants, zod for config and API input, pino for logs.
- Swift 6 with strict concurrency, SwiftUI, iOS 18+, `@Observable`, no third-party dependencies unless the human asks.
- Small, reviewable changes, one package per task. Update docs in the same change when behaviour or protocol knowledge changes.
- Record notable choices as ADRs in `docs/DECISIONS.md`.
- Conventional commit messages.

## Definition of done

- Tests, typecheck and lint pass.
- Each acceptance criterion in the prompt is listed back with evidence (test names, output, file paths).
- The agent generated no live module traffic.
- Docs are updated, and open questions are listed for the human.

## Working with the human

- The human runs live commands and pastes the output. Analyse what you're given; don't assume.
- When a task needs hardware facts you don't have, stop and ask one precise question with the exact command to run.
- Phases that touch the module need the agent on a Mac on the home LAN. Everything else runs anywhere against the simulator.
- Releases are the human's. Prepare the version, the changelog and the package check, but never run `npm publish`, create tags, push, upload to TestFlight or submit to App Review: run `ops/ios-release.sh` only with `--no-upload` (`docs/RELEASING.md`). `ops/ios-screenshots.sh` is fine to run: it only uses the Simulator. Add user-visible changes to `CHANGELOG.md` in the same change.

## Glossary

| Term | Meaning |
|---|---|
| Module | The Bonaire MyClimate Wi-Fi module (v1 TRXCLI02 or v2 INTIOT01) |
| Navigator | Bonaire's controller; the RF Navigator is the wireless remote with the system's room sensor |
| Bridge | Our Homebridge plugin and its host |
| Comfort source | The room reading(s) the comfort engine targets |
| Δ | Navigator reading minus comfort-room reading |
| Level 1 / Level 2 | HomeKit-threshold control / bridge comfort loop (PLAN §6) |

## Map

- `docs/PLAN.md`: architecture, decisions, phases
- `docs/PROTOCOL.md`: the module's protocol (KNOWN, VERIFY, VERIFIED)
- `docs/REVERSE-ENGINEERING.md`: capture and analysis playbook
- `docs/HOMEKIT-AUTOMATIONS.md`: Apple Home setup and the HomePod relay
- `docs/FAMILY-APP.md`: iOS app spec
- `docs/DECISIONS.md`: architecture decision records
- `docs/PRIOR-ART.md`: other projects, their licences, and what we may reuse
- `docs/STATUS.md`: where each part stands (update it when a part changes state)
- `docs/RELEASING.md`: how a release reaches npm, and the family app's TestFlight and App Store releases; `CHANGELOG.md`: what each version changed
- `ops/ios-release.sh`: builds, checks and uploads the family app; `ios/HomeClimate/check-release.py` is the check, also run in CI
- `ops/ios-screenshots.sh`: the App Store screenshots, from the Simulator (also run in CI)
- `PRIVACY.md`: the privacy policy that App Store Connect and the app's Settings link to
- `ios/HomeClimate/FAMILY-GUIDE.md`: the page the family gets
- `.github/`: CI (`pnpm check`, smoke test, package check, the iOS app's tests and screenshots) and the issue forms
- `SECURITY.md`: what the bridge exposes and what must stay private
- `prompts/`: one prompt per phase step
