# Project EA (wkng-ea)

An experimental bb plugin that opens one project's executive assistant (EA) in a pinned native bb thread. There is no custom chat: the EA uses bb's own composer, thread, conversation and history.

## Open the project EA

Use the command palette action **Project EA: open** while viewing a thread in the project, or choose **Open project EA** from any thread's actions menu.

- Opening a project with no EA thread yet does not create a thread, start a model turn or spend credits. It opens a start page with bb's native New thread composer seeded to that project.
- Send the first explicit message to create the project's single visible, pinned native thread titled `Project EA — <project>` and bind it to the project's stable bb project ID in the plugin's SQLite database. Leaving or cancelling the start page creates no thread and runs no turn.
- Later opens, including simultaneous opens, return that same thread without starting a turn. If it was unpinned, opening pins it again.
- Each project gets its own binding and thread.
- An archived binding explains that the EA thread is archived and asks you to unarchive it. A binding whose thread no longer exists explains that it is missing and is not replaced automatically; neither is silently replaced.

## Project context

Only the bound EA thread receives the `ea_project_context` tool and EA instructions. Unrelated threads, forks and threads in other projects get neither.

The plugin binds the new thread before the first user message is dispatched, so the first turn already sees the EA tool. The tool rechecks at execution time that the calling thread is still the bound EA for the project, that the thread is live and not a fork or archived, and returns the bound project's id and name. Refusals explain why the context is unavailable. Bindings persist across plugin reloads and bb restarts.

## Install

This plugin is experimental and is not registered in `.bb/plugins.json`. Install its plugin directory directly; bb 0.52 or later is required.

From the repository root, for local development:

```sh
pnpm --dir plugins/wkng-ea install --frozen-lockfile
bb plugin install path:$PWD/plugins/wkng-ea
```

From GitHub:

```sh
bb plugin install git:https://github.com/wkng/wkng_helm.git --subdirectory plugins/wkng-ea
```

If the plugin is already installed but disabled, turn it back on with `bb plugin enable wkng-ea`.

## Verify

Run the package checks from `plugins/wkng-ea`:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test
pnpm run build
```

The `plugin-ea` job in [`.github/workflows/check.yml`](../../.github/workflows/check.yml) runs `pnpm install --frozen-lockfile`, `pnpm run typecheck` and `pnpm test` on every pull request.

To check it in a disposable bb project:

1. Run **Project EA: open**. Confirm the start page shows bb's composer, no new EA thread appears, and no model turn or credits are spent. Leave or cancel the page and confirm no EA thread was created.
2. Open again, send one explicit message, and confirm one pinned EA thread titled `Project EA — <project>` appears with exactly that message.
3. Ask the EA to use `ea_project_context`; it returns that project's id and name. Run **Project EA: open** again and confirm bb returns to the same thread without a new turn or message.
4. Reload or restart bb and confirm the binding still returns to the same thread. Confirm a second project gets its own EA thread, and that an unrelated thread or a fork cannot use the bound project's context.
5. Archive the EA thread and confirm opening explains that it is archived. Delete it and confirm opening explains that the binding is missing without silently creating another.

## Disable

```sh
bb plugin disable wkng-ea
```

Disabling stops the plugin's actions, start flow, project-context tool and dispatch without deleting or archiving any threads. Existing EA conversations stay in bb as ordinary native threads, without the project-context tool. The plugin's SQLite bindings stay on disk, so `bb plugin enable wkng-ea` returns to the same EA thread. Disabling does not change Ting's settings, backlog, threads or runs. Removing the plugin with `bb plugin remove wkng-ea` deletes the plugin's own data, including bindings, and still leaves bb threads untouched.
