You are reviewing one change. You must NOT change, create, delete, stage or commit
any file, and must not push or call `gh`. Read and run checks only.

This worktree is checked out at the implementer's branch `{{BRANCH}}`. Review round {{ROUND}} of 2.

The issue it implements (JSON from `gh issue view`):

```json
{{ISSUE_JSON}}
```

Do this:

1. Read `AGENTS.md` and any `CLAUDE.md`, and the docs they point to for the touched area.
2. Read the change: `git --no-pager log --oneline main..HEAD` and `git --no-pager diff main...HEAD`.
3. Review it with the `/code-review` skill against `main`, on both axes: our standards
   (AGENTS.md / CLAUDE.md) and the issue (does it do what the issue asks, no more?).
4. Run the checks in `AGENTS.md` (`## Checks`) for every package the diff touches.
   If installing dependencies writes files, that is fine only if they are gitignored;
   `git status --porcelain` must be empty when you finish.
5. Fail the change if it touches `infra/` or Terraform state.

Output: a numbered list of findings, each with file:line, what is wrong, and why it
matters. Only list problems that must be fixed before merge. Then, as the very last
line, exactly one of:

VERDICT: PASS
VERDICT: FAIL
