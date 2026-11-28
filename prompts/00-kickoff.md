---
description: Kickoff — read the plan, record decisions, scaffold the monorepo
---
# Prompt 00 — Kickoff

You're joining a home project that puts a Bonaire ducted heating system into Apple Home.

## Read first

1. `AGENTS.md` (hard rules)
2. `docs/PLAN.md` (all)
3. `docs/PROTOCOL.md` (all)
4. Skim `docs/REVERSE-ENGINEERING.md`, `docs/HOMEKIT-AUTOMATIONS.md` and `docs/FAMILY-APP.md`

## Do

A. Summarise back in at most 10 bullets: the architecture, the safety rules you'll follow, and the decision gates G0–G3. List anything in the docs that looks contradictory or underspecified.

B. Create `docs/DECISIONS.md` with ADR-001 to ADR-006 from `PLAN.md` §13. For each: context, decision, consequences, status. ADR-001 is "Accepted, pending G0"; the others are "Accepted".

C. Scaffold the monorepo as in `PLAN.md` §10:
   - pnpm workspace; root `tsconfig` (strict, ESM); Vitest; ESLint and Prettier
   - `packages/myclimate`, `packages/comfort-engine`, `packages/homebridge-bonaire-local`, each with a placeholder `src/index.ts` and one passing test
   - a tiny config module that loads `.env` (see `.env.example`) and validates it with zod
   - `"engines": { "node": "^22.12.0 || ^24.0.0" }`
   - root scripts `myclimate` and `sim` as placeholders that print "not implemented yet"

D. (Claude Code only) Propose `.claude/settings.json` that asks before any `pnpm myclimate` command and denies reading `.env`. Check the current Claude Code permissions syntax before writing it, and show it to me before saving.

## Constraints

- No protocol code yet. No network access to the module.

## Acceptance criteria

- `pnpm install && pnpm -r test && pnpm -r typecheck && pnpm -r lint` all pass.
- `docs/DECISIONS.md` has six ADRs.
- You've listed your open questions, merged with `PLAN.md` §14.

## Stop and ask me if

- Anything in the docs conflicts with the hard rules in `AGENTS.md`.
