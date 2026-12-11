# Wkng Pulse

Pulse adds a 39 px banner above existing BB thread composers. Hover or focus any group for details. Narrow panes keep the readings compact and show the full values in the cards.

Press **⌘⇧U** on macOS or **Ctrl+Shift+U** elsewhere to hide or pin Pulse. You can also hover the strip and click the chevron on the right. When hidden, the colored edge stays visible. Hover it for a temporary preview.

For **Auto**, open BB’s command palette with **⌘⇧P** and search for **Pulse Auto**. Pulse expands while the agent works or a reading reaches 70%. The chevron and shortcut switch back to manual control. The selection applies across threads and persists on this device. Pulse starts pinned.

- **Context** shows the current window. A tilde marks an estimate.
- **Usage** shows cumulative thread tokens and the cost reported by BB, when available. When BB omits cost, only the token readings appear.
- **Limits** shows the first two provider windows. The card includes every reported window and local reset times.
- **Provider** shows the provider, with the selected model and plan in the card.

Dots advance over 150 ms. Only the context lead pulses during a running turn. At 70% and 90%, readings change to amber and red over 240 ms. The top edge follows the highest reading. System reduced motion disables all animations.

Install from the repository root with `bb plugin install path:$PWD --plugin wkng-pulse`. Pulse uses BB's read-only SDK calls and requires no configuration. It checks thread readings every four seconds while running and every minute while idle. Provider limits are checked once a minute.

For development, run `npm ci`, `npm run typecheck`, `npm test` and `npm run build` in this directory.
