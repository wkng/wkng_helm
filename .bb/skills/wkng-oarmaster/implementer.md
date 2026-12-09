You are implementing one GitHub issue in this worktree. You are unattended: nobody
will answer questions, so make reasonable decisions and record them in your summary.

Issue (JSON from `gh issue view`):

```json
{{ISSUE_JSON}}
```

Do this:

1. Read `AGENTS.md` and the docs it points to for the area you touch.
2. Implement the issue test-first with the `/tdd` skill.
3. Run the checks in `AGENTS.md` (`## Checks`) for every package you changed. All must pass.
4. Commit to the current branch with a message that references `#<issue number>`.
   Leave the working tree clean.

Rules:

- Do not push, open PRs, or call `gh`. The manager does that.
- Never commit to or check out `main`. Stay on the branch you were given.
- Never touch `infra/` or Terraform state. If the issue needs that, stop and say so.
- Never use `--no-verify`.
- Keep the change to what the issue asks for.

Finish with a short summary: what changed, tests added, checks run and their result,
and any decision you made without asking.
