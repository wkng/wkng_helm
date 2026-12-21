# Thread Status

[Display modes and setup](PLUGIN_OVERVIEW.md)

From the repository root, run `bb plugin install path:$PWD --plugin wkng-thread-status`.

The plugin uses the native thread metadata slot and a scoped stylesheet attached by a bb content script. The stylesheet matches the bundled thread list’s indicator attribute and accessible names in bb 0.52. If those change, unmatched icons keep their native appearance. Other sidebar providers can render the metadata through bb’s metadata slot. No polling, conversation reads or external services are needed.

Run `npm ci`, `npm run typecheck`, `npm test` and `npm run build` in this directory.
