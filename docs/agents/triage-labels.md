# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

Category roles map one to one: `bug` → `bug`, `enhancement` → `enhancement`.

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.

## Ting statuses

Record the canonical role and reason in the ticket body. Use Edit in Ting to set the status.

| Role | Ting status |
| --- | --- |
| `needs-triage`, `needs-info`, `ready-for-human` | To do |
| `ready-for-agent` | Ready once assigned and dependencies are accounted for |
| `wontfix` | Done with the reason recorded |

Keep uncertain blockers in To do. Ting marks a ticket Done when it passed review and its code is in the spec's PR.
Manager gates remain workflow conventions. Only a human authorizes unattended work.
GitHub labels apply to existing GitHub issues.

## Manager labels

Used by Ting (the wkng-ting plugin). `ready-for-agent` means fully specified; only a human applies `afk`.

| Label         | Meaning                                                        |
| ------------- | -------------------------------------------------------------- |
| `afk`         | Human-approved: the manager may implement this unattended      |
| `in-progress` | The manager has claimed it                                     |
| `blocked`     | Waiting on another issue or an outside dependency              |
| `needs-human` | The manager gave up after 2 review rounds; see the comment     |
