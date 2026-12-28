# Token Bar

See how much context you have left, what used your tokens and when your limits reset, right above the [BB](https://getbb.app) composer. Inspired by [Conductor](https://www.conductor.build/).

![Token Bar above the composer showing context, total tokens, session and weekly limits, and the active provider](screenshots/overview.jpg)

## Install

With BB 0.52 or later, run the following command and open a thread.

```sh
bb plugin install 'npm:bb-plugin-wkng-pulse@^0.1.1'
```

Token Bar was originally called Wkng Pulse. It keeps the [npm package](https://www.npmjs.com/package/bb-plugin-wkng-pulse) and plugin ID `wkng-pulse` so existing installs keep their settings.

## Read the bar

Hover, click or tab to a reading. Press **Esc** to close it. Meters turn amber at 70% and red at 90%.

| Reading | What you can do |
| --- | --- |
| **Context** | See how much room is left before auto-compact, and how much messages and setup take up. Expand Skills or MCP to see what takes up space. Choose **Compact** to summarize earlier messages while the thread is idle or after an error. |
| **Usage** | Compare input, cached input, output and reasoning tokens. See reported costs and explore calls by skill, MCP server or tool. |
| **Limits** | See up to two countdowns at a glance. Open the card for all reported windows and local renewal times. |
| **Provider** | Check the active provider, selected model and plan when available. |

**Why can usage exceed the context window?** Context measures what fits in the current window. Usage adds up tokens across the whole thread. Compacting makes room for the next turn while earlier turns still count toward usage.

![Thread usage with token counts and expandable groups for skills, MCP and other tools](screenshots/usage.jpg)

Tool activity covers up to 300 recent completed items. A tilde marks an estimate. For tool results, Token Bar counts about one token per four characters of recorded text, excluding images and repeated input. An asterisk marks calls without separate result text. Use provider reports for billing.

## Provider support

Token Bar follows the provider selected for the thread. It uses BB’s provider directory, so new agents can appear without a Token Bar update. No extra API key is required.

| Provider | What to expect |
| --- | --- |
| Claude Code and Codex | Session and weekly limits, plus any model-specific windows BB reports. The bar labels these providers Anthropic and OpenAI. |
| OpenCode, Antigravity and Grok Build | Usage windows when available from the BB integration. Open **Limits** for monthly or model-specific details. |
| Pi, Gemini CLI, Cursor, GitHub Copilot and other agents | Context, tokens and model details as reported by BB. Quotas depend on whether the integration reports them. |

Use the refresh button in **Limits** to check the active provider. Spending limits appear in US dollars when supplied. Missing usage displays a dash. If your sign-in has expired, reconnect the account and refresh.

## Use a saved Codex reset

The bar reads usage from BB. Saved resets also require the Codex CLI on the machine running the thread, signed in to the same ChatGPT account as BB.

1. Open **Limits** to check your balance. Use the refresh button to check again.
2. Hover or focus the clock for the next automatic renewal. Hover or focus the balance for the earliest use-by date. A renewal doesn’t guarantee a new credit.
3. Choose **Reset** beside **Session** or **Weekly**. Review the account and affected limits before confirming.

**One shared reset appears in both rows.** Confirming **Reset both** spends one credit and restores both limits. Token Bar checks the account and credit again before use and never buys credits. If the balance is unavailable, check [Codex usage settings](https://chatgpt.com/codex/settings/usage).

## Control visibility

- **Pin or hide** with the arrow, **⌘⇧U** on macOS or **Ctrl+Shift+U** elsewhere.
- **Preview** a hidden bar by hovering over its colored edge.
- **Auto-show** from the command palette by searching for **Token Bar**. The bar expands while the agent works or a meter reaches 70%.

The visibility setting applies across threads on this device.

## Development

From `plugins/wkng-pulse` in a checkout, use Node.js 24 and the BB CLI.

```sh
npm ci
npm run typecheck
npm test
npm run build
bb plugin publish --check --source npm
```

The [marketplace overview](PLUGIN_OVERVIEW.md) and screenshots ship with the plugin. [Report an issue](https://github.com/wkng/wkng_helm/issues) with your BB version, provider and steps to reproduce. Remove account details and private thread content from screenshots.
