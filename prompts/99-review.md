---
description: Review a phase's changes against its acceptance criteria and the safety rules
---
# Prompt 99 — Review

Review the changes since `<git ref, or "the last commit">` for prompt `<NN>`. Run this with a stronger model when a local model did the work.

## Check

1. **Acceptance criteria.** Every criterion in `prompts/<NN>-*.md`: met or not met, with evidence (test names, files, output).
2. **Hard rules** (`AGENTS.md`):
   - Can any code path reach the real module without `--live` and `CommandGate`?
   - Are the clamps applied at the lowest layer? Are the rate limits enforced?
   - Does the comfort engine ever send `system` or `type`, or raise a heating setpoint more than 3 °C above target (cooling: lower it more than 3 °C below)?
   - Are secrets and raw captures kept out of git? Are fixtures sanitised?
   - Was any code copied from unlicensed repositories?
3. **Protocol facts.** Is every fact used in code VERIFIED in `docs/PROTOCOL.md`, or marked UNVERIFIED?
4. **Tests.** Do they test behaviour rather than implementation? Are edge cases missing: split TCP frames, missing fields, stale sensors, the last zone, restarts?
5. **Docs.** Are behaviour changes reflected in the docs?

## Output

A punch list ordered by severity (blocker, should fix, nit), each item with `file:line` and a suggested fix. Don't change anything unless I ask.
