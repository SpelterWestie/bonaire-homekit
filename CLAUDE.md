@AGENTS.md

## Claude Code specifics

- For each prompt in `prompts/`, use plan mode first: show the plan, wait for approval, then implement.
- To turn the prompts into slash commands: `mkdir -p .claude/commands && cp prompts/*.md .claude/commands/`, then run `/00-kickoff`, `/01-probe-cli` and so on.
- Ask before running any Bash command that includes `--live` or targets the module's IP address.
- Use the task list for prompts with lettered steps, and tick steps off as they finish.
- Prompt 00 proposes a `.claude/settings.json` that asks before `pnpm myclimate` commands and denies reading `.env`. Check the current permissions syntax in the Claude Code docs before writing it.
- When running against a local model (LM Studio, see `docs/PLAN.md` §11), work one lettered step at a time and run `prompts/99-review.md` with a stronger model afterwards.
