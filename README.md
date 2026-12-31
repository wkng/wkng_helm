# wkng_helm

wkng's [BB](https://getbb.app) plugins, in one repository. Every plugin lives under `plugins/<id>/` as an ordinary plugin package with its own `package.json`, and `.bb/plugins.json` indexes them as a collection.

| Plugin | Directory | What it does |
| --- | --- | --- |
| Combined Diff | [`plugins/combined-diff`](plugins/combined-diff) | One scrolling diff of every changed file, with a resizable folder tree, beside each thread. |
| [Token Bar](plugins/wkng-pulse/README.md) | [`plugins/wkng-pulse`](plugins/wkng-pulse) | Track context, tokens, cost and provider limits. Compact threads and use saved Codex resets. Inspired by Conductor. |
| Wkng Ting | [`plugins/wkng-ting`](plugins/wkng-ting) | Turns ready tickets into reviewed pull requests with Claude Code threads. |
| [Thread Status](plugins/wkng-thread-status/README.md) | [`plugins/wkng-thread-status`](plugins/wkng-thread-status) | Status labels or compact icons in bb’s native thread list. |

## Install

### Token Bar

Install [Token Bar from npm](https://www.npmjs.com/package/bb-plugin-wkng-pulse) with BB 0.52 or later.

```sh
bb plugin install 'npm:bb-plugin-wkng-pulse@^0.1.1'
```

### Wkng Ting

From a local checkout:

```sh
bb plugin install path:$PWD --plugin wkng-ting
```

From GitHub:

```sh
bb plugin install git:https://github.com/wkng/wkng_helm.git --plugin wkng-ting
```

This Mac's setup is in [SETUP.md](SETUP.md).

## wkng palette

The [wkng palette](themes/wkng/theme.css) brings Ting’s neutral surfaces and lavender highlights to bb in light and dark modes. Install or update it from the repository root with these commands.

```sh
theme_dir="$(bb theme dir)/wkng"
mkdir -p "$theme_dir"
cp themes/wkng/theme.css "$theme_dir/theme.css"
bb theme set wkng
```

Run `bb theme reset` to return to the default palette.

## Development

Each plugin directory builds on its own. Code that several plugins use is in `shared/`, which they reach
through a `shared` link in their own directory. It is for app code only: bb refuses server code from outside the plugin. Checks are listed in [AGENTS.md](AGENTS.md#checks).
