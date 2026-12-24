---
name: build-paper
description: Builds UI from a Paper artboard, link or selection so it matches the design, using the project's existing tokens and components. Use when the design to implement lives in Paper.
---

# Build Paper

Turn a Paper design into code that matches it. Read values from Paper, build with what the project already has, then compare the render with the artboard.

The design decides. A change the design does not show is a deviation, and a deviation is the user's call. Paper stays read-only for the whole run unless the user asks for canvas edits.

Where the design breaks a rule, build it as drawn and report the conflict with its owner: `better-accessibility`, `better-colors`, `better-layout`, `better-motion`, `better-typography`, `better-ui` or `better-writing`.

## 1. Find the artboards that ship

1. Search the available and deferred tools for `paper`. With no Paper tools, ask the user to open Paper Desktop and stop. Never build from memory.
2. Call `get_guide` with topic `paper-mcp-instructions` once per session.
3. Resolve the target.
   - A link reads `/file/<fileId>/<pageId>/<nodeId>`. Page and node are optional. A last part starting with `c-` is a comment thread, so read it with `get_comment_thread`.
   - "This" or no link means `get_selection`, then `get_basic_info` for the viewed page.
   - Pass `fileId` and `pageId` explicitly afterwards. The user can switch pages while you work.
4. Fix the scope. One canvas often holds several versions of a screen, so match artboard names and page names against the request. Ask which one ships when two still fit. Artboards of one screen at several widths are its breakpoints.
5. Read open threads with `list_comment_threads`. A comment on an artboard in scope can override what is drawn. Report any that conflict.

Done when each artboard in scope has a name, a width and a purpose.

## 2. Read exact values

| Call | Use it for |
| --- | --- |
| `get_screenshot` | The comparison target, one per artboard. Never a source of values |
| `get_tree_summary` | Structure, component instances and overrides |
| `export_jsx` | Exact layout, spacing, type and color, with `var(--token)` where a token is bound |
| `get_tokens` | Token names, values and descriptions |
| `get_computed_styles` | A value the export leaves unclear. Batch the nodes |
| `get_fill_image`, `export` | Images and SVGs. Save them in the project |

Export sections of a large artboard rather than the whole of it.

The export is a reference to translate, never code to paste. Read it with these in mind:

- **Flex, gap and padding are the intent.** An absolute position is intent only for overlap or decoration.
- **The artboard is a viewport.** Its width and height are not sizes for your component. Find the element that fills, and let it fill.
- **Drawn controls stand for real ones.** A frame with a `⌄` glyph is a select, a small square beside a label is a checkbox. Use the project's control, or the native element.
- **Repeated rows are one row and a list.** Sample text is data.
- **Token names beat raw values.** A raw value equal to a token is usually that token left unbound.

Done when every element in scope has a value that came from a Paper response.

## 3. Map onto the project

Read the project's tokens, theme and components first.

| In Paper | In code |
| --- | --- |
| `var(--token)` | The project token with that role, then that value |
| A raw value that equals a token | That token |
| A raw value with no token | The nearest token, reported as rounded |
| An instance whose component has a source link | The linked export, after checking that its props and styles can express the instance and its overrides |
| An instance with no link | The project component that does that job, found by reading it, not by its name |
| No project equivalent | Plain markup in place, reported as a deviation |

Never add a token, a component variant or an arbitrary value to hit a number. Stop and ask when rounding would move spacing or size by more than 2px, or land a color on a different step. In an unattended run, stop and report the question instead of choosing.

A Paper file often draws one theme. Map through semantic tokens so the other theme follows, and report it as undrawn.

Wire data that exists. Feed the rest through props and report it as unwired.

## 4. Build only what is drawn

Implement the artboards, their breakpoints and the states they draw. Leave an undrawn state to the existing component's default and list it as missing. Leave neighbouring code, copy and icons as they were.

## 5. Compare

Render each artboard's width and screenshot it beside the Paper screenshot. Walk the elements and compare measured values: "gap is 12px, design is 16px", not "a bit tight". Compare heights only where the artboard's height is fixed on purpose.

Fix each mismatch you caused and compare again. Done when every remaining difference is a rounding or a question. With no way to render, name the widths to check and say the comparison is unverified.

## 6. Report

| Element | Paper | Built | Status |
| --- | --- | --- | --- |
| Card padding | 18px, `--spacing-4` | `p-4.5` | Matches |
| Row title | 13.5px | `text-sm`, 14px | Rounded to token |
| Badge | Filled pill | Text label | Deviates, no badge component |

Then one line each for **Unwired**, **Missing states**, **Undrawn themes**, **Open comments** and **Domain conflicts**. Omit empty ones. Name the artboards and widths you compared. Refer to layers by name, never by node ID.

If the user wants Paper to follow the code, offer it as a separate step: component source links, then token changes. Call `finish_working_on_nodes` after any canvas edit.

## Before you finish

| You notice | Fix |
| --- | --- |
| A size or color you know only from a screenshot | Read it from `export_jsx` or `get_computed_styles` |
| The artboard's width or height in the diff | Let the container decide |
| Pasted inline styles, or a raw hex or arbitrary value | Map it to a token, or ask |
| A `div` acting as a select, checkbox or button | Use the project's control or the native element |
| Sample text from the canvas hard-coded in a component | Pass it as data and list it as unwired |
| A second artboard for the same screen you never mentioned | Say which one you built and why |
| Files in the diff that no artboard touches | Revert your changes to them |
| "Matches" without a screenshot of the build | Render it, or say it is unverified |

Adapted from `build-design` in [jakubkrehel/skills](https://github.com/jakubkrehel/skills), under the [MIT License](LICENSE).
