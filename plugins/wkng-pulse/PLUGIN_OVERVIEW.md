## Know when to make room

Pulse shows how much context the current thread has left, how many tokens it has used in total, and when your provider limits reset. Hover or focus a reading for details. The strip turns amber at 70% and red at 90%.

- **Context** shows used and remaining tokens. When your provider supplies a breakdown, expand Skills or MCP to see individual entries. Deferred tools and reserved space appear separately.
- **Usage** shows input, cached input, output, reasoning tokens and any cost BB reports. Open the card to explore recent calls by skill, MCP server or tool.
- **Limits** shows the first two usage windows. Open it for all reported windows and local reset times.
- **Provider** shows the selected model and plan when available.

For OpenAI, hover over **Session resets** or **Weekly resets** in Limits to see the exact renewal date and time in your time zone. Keyboard focus shows the same details. Both buttons open [Codex usage settings](https://chatgpt.com/codex/settings/usage), where you can check available resets and confirm which limits they cover. Choose **Refresh** in Pulse to update both readings.

## Long threads

Choose **Compact** in Context to ask BB to summarize earlier messages. This is available when the thread is idle or has errored. Pulse never compacts a thread automatically.

## Keep it in view

Press **⌘⇧U** on macOS or **Ctrl+Shift+U** elsewhere to hide or pin the strip. Hover the colored edge for a preview. Search for **Pulse Auto** in the command palette to expand it while the agent works or a reading reaches 70%. Your choice applies across threads on this device.

## What the numbers mean

Pulse uses BB’s built-in provider data and needs no separate account or API key. A tilde marks estimates. The Usage card checks up to 300 recent completed items and estimates one token per four characters of recorded result text. An asterisk marks missing or inseparable results. These estimates exclude images and repeated input. Use provider reports for billing.
