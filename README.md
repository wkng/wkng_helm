# wkng_helm

wkng's [BB](https://getbb.app) plugins, in one repository. Every plugin lives under `plugins/<id>/` as an ordinary plugin package with its own `package.json`, and `.bb/plugins.json` indexes them as a collection.

| Plugin | Directory | What it does |
| --- | --- | --- |
| Combined Diff | [`plugins/combined-diff`](plugins/combined-diff) | One scrolling diff of every changed file, with a resizable folder tree, beside each thread. |
| Wkng Foreman | [`plugins/wkng-foreman`](plugins/wkng-foreman) | Turns ready tickets into reviewed pull requests with Claude Code threads. |

## Install

From a local checkout:

```sh
bb plugin install path:$PWD --plugin wkng-foreman
```

From GitHub:

```sh
bb plugin install git:https://github.com/wkng/wkng_helm.git --plugin wkng-foreman
```

This Mac's setup is in [SETUP.md](SETUP.md).

## Development

Each plugin directory is self-contained. Checks are listed in [AGENTS.md](AGENTS.md#checks).
