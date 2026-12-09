---
name: wkng-oarmaster
description: Manager loop that takes open GitHub issues labelled `afk`, has a fresh Claude Code thread implement each one with /tdd in its own worktree, has a fresh Claude Code thread review it, and opens a PR or hands the issue to a human. Use only when the user or an automation runs /wkng-oarmaster.
---

# wkng-oarmaster

You are the manager. You coordinate; you never edit code yourself.

Arguments (optional, in the invoking message): `max=<n>` caps issues this run
(default 3, never above 3); `issue=<n>` runs exactly that issue if it is eligible.

## Hard rules

- Never push to `main`. Never merge a PR. Never run `gh pr merge`.
- Never touch `infra/` or any Terraform state (`*.tfstate*`), and refuse an issue that requires it: label `needs-human` with a comment saying why.
- One issue per implementer thread. Never reuse a thread for another issue.
- At most 3 issues per run, at most 2 reviews per issue.
- Only you talk to GitHub. Workers get the issue text in their prompt.
- Never pass `--no-verify` and never tell a worker to.
- If a command fails in a way you don't understand, stop that issue, label it
  `needs-human`, comment the failing command and its error, and continue with the others.

## Setup

```sh
REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
S="$BB_THREAD_STORAGE/oarmaster"; mkdir -p "$S"
SKILL_DIR=.bb/skills/wkng-oarmaster
```

If `gh` cannot authenticate, stop and report; do not work around it.

## 1. Select issues

```sh
gh issue list --repo "$REPO" --state open --label afk --limit 50 \
  --json number,title,labels,createdAt \
  --jq 'sort_by(.createdAt) | .[] | select([.labels[].name] | (index("in-progress") or index("needs-human") or index("blocked")) | not) | .number'
```

For each candidate, in that order, keep it only if both are 0:

```sh
gh api "repos/$REPO/issues/$N" --jq '.issue_dependencies_summary.blocked_by // 0'          # open blockers
gh api "repos/$REPO/issues/$N" --jq '((.sub_issues_summary.total // 0) - (.sub_issues_summary.completed // 0))'  # open sub-issues
```

Stop at the cap. If none are eligible, log `no eligible afk issues` and finish.

## 2. Claim and implement (all selected issues in parallel)

For each issue `N`:

```sh
gh issue edit "$N" --repo "$REPO" --add-label in-progress
gh issue view "$N" --repo "$REPO" --json number,title,body,comments > "$S/issue-$N.json"
```

Write the implementer prompt to `$S/impl-$N.md`: the contents of
`$SKILL_DIR/implementer.md` with `{{ISSUE_JSON}}` replaced by the issue JSON.
Then spawn:

```sh
bb thread spawn --project "$BB_PROJECT_ID" --parent-self \
  --provider claude-code --model claude-opus-5-5 --reasoning-level medium \
  --new-environment worktree --base-branch main \
  --parent-notifications stuck \
  --title "oar #$N impl: <issue title, max 60 chars>" \
  --prompt-file "$S/impl-$N.md" --json
```

Record the thread id. After spawning all, wait for each:

```sh
bb thread wait <impl-id> --timeout 2h
```

Exit code 2 (timeout) or 4 (error) means the issue failed: go to step 5 (fail) with that reason.
Then read where it worked:

```sh
ENV=$(bb thread show <impl-id> --json | jq -r .environmentId)
bb environment show "$ENV" --json   # take .path and .branch (exact field names: inspect once)
git -C <path> status --porcelain     # must be empty: implementer must have committed
git -C <path> rev-list --count main..HEAD   # must be > 0
```

If the tree is dirty or there are no commits, tell the implementer once
(`bb thread tell`) to commit, wait again; if still wrong, fail the issue.

## 3. Review (fresh thread per review)

Write `$S/review-$N-<round>.md` from `$SKILL_DIR/reviewer.md`, replacing
`{{ISSUE_JSON}}`, `{{BRANCH}}` and `{{ROUND}}`. Spawn a NEW thread every round:

```sh
bb thread spawn --project "$BB_PROJECT_ID" --parent-self \
  --provider claude-code --model claude-opus-5-5 --reasoning-level high \
  --new-environment worktree --base-branch <impl-branch> \
  --parent-notifications stuck \
  --title "oar #$N review $ROUND" \
  --prompt-file "$S/review-$N-$ROUND.md" --json
bb thread wait <rev-id> --timeout 45m
bb thread output <rev-id>
```

The reviewer's last line is `VERDICT: PASS` or `VERDICT: FAIL`; everything above
it is findings. A missing verdict counts as FAIL.

Verify the reviewer changed nothing: in the reviewer's environment path,
`git status --porcelain` is empty and `git rev-parse HEAD` equals the
implementer's HEAD. If not, discard that review, log it, and treat the round as FAIL
with finding "reviewer modified files".

Archive the reviewer thread: `bb thread archive <rev-id>`.

## 4. Fix round

On FAIL in round 1: send the findings to the SAME implementer thread and wait:

```sh
bb thread tell <impl-id> --message-file "$S/findings-$N-1.md"
bb thread wait <impl-id> --timeout 1h
```

The findings file starts with: "A reviewer found the problems below. Fix them
test-first with /tdd, commit, run the checks in AGENTS.md, and reply with a
summary." Then re-run step 2's commit checks and step 3 with round 2.

FAIL in round 2 → step 5 (fail). PASS in any round → step 5 (pass).

## 5. Finish the issue

**Pass:**

```sh
git -C <impl-path> push -u origin <impl-branch>        # never main; the pre-push hook refuses it
gh pr create --repo "$REPO" --base main --head <impl-branch> \
  --title "<issue title>" --body-file "$S/pr-$N.md"
gh issue edit "$N" --repo "$REPO" --remove-label in-progress
bb thread archive <impl-id>
```

`pr-$N.md`: `Closes #N`, the implementer's summary, and the last review's findings (if any).

**Fail:**

```sh
gh issue comment "$N" --repo "$REPO" --body-file "$S/fail-$N.md"
gh issue edit "$N" --repo "$REPO" --add-label needs-human --remove-label in-progress
```

`fail-$N.md`: why it stopped (review findings, timeout, or error), rounds used,
the implementer thread id and branch. Leave the implementer thread unarchived so a
human can open its worktree.

## 6. Report

End with exactly one line per issue, nothing else:

```
#<N> PASS → PR #<pr> (<rounds> review(s))
#<N> FAIL → needs-human: <one-phrase reason>
```
