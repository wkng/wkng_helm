## Above the composer

Inspired by Conductor, Token Bar puts four readings above the message box in each BB thread. Hover, click or use the keyboard to explore them. Press Escape to close the details.

- **Context** shows how full the current window is and how many tokens are left before auto-compact. The meter separates messages, setup and the space kept for auto-compact when your provider supplies a breakdown. Expand Skills or MCP to see individual entries and their token counts when your provider supplies a breakdown. Deferred tools and reserved space appear separately.
- **Usage** shows the thread’s total tokens, input, cached input, output, reasoning tokens and any reported cost. Expand Skills, MCP or Other tools to compare call counts and estimated result sizes by source.
- **Limits** shows the first two usage windows with reset countdowns. Open it for all reported windows, percentages used and local reset times.
- **Provider** shows the active provider, selected model and plan when available.

## Provider support

Token Bar follows the active BB provider, including Claude Code, Codex, OpenCode, Antigravity, Grok Build and Pi. It also picks up agents such as Gemini CLI, Cursor and GitHub Copilot through BB’s provider directory. Each integration determines which readings are available.

Use **Limits** to refresh the current provider and see daily, weekly, monthly or model-specific windows and any reported spending limits. A dash means no reading is available.

## Make room in a long thread

Meters turn amber at 70% and red at 90%. When context runs low, open **Context** and choose **Compact** to ask BB to summarize earlier messages. You can do this while the thread is idle or after an error.

## Saved OpenAI resets

Open **Limits** to see how much of your session and weekly allowance remains. Hover or focus the clock for the exact renewal time in your time zone. The refresh button checks both usage and saved resets.

- Hover or focus the reset count to see the next automatic renewal and when to use a saved reset. An automatic renewal doesn’t guarantee a new credit.
- Choose **Reset** beside Session or Weekly to review the account and affected limits before confirming. Token Bar offers a reset specific to that limit first. If several match, it offers the one due soonest.
- A shared reset appears in both rows. Confirming it spends one credit and restores both limits. Token Bar never buys credits.

The readings use BB’s provider data. To check or use saved resets, install the Codex CLI on the thread’s machine and sign in with the same ChatGPT account you use in BB. If Token Bar can’t verify the account or reset type, open [Codex usage settings](https://chatgpt.com/codex/settings/usage).

## Pin, hide or show automatically

Use the arrow, **⌘⇧U** on macOS or **Ctrl+Shift+U** elsewhere to pin or hide the bar. Hover the colored edge for a preview. Search for **Token Bar** in the command palette and choose **Auto-show** to expand the bar while the agent works or a meter reaches 70%. Your choice applies across threads on this device.

## Reading the estimates

A tilde marks estimates. Tool activity covers up to 300 recent completed items and estimates one token per four characters of saved result text. An asterisk marks calls whose results couldn’t be counted separately. Estimates exclude images and repeated input. Use provider reports for billing.
