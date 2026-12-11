Review a thread's changes the way Orca's combined diff does: every changed
file in one scrolling diff, with a folder tree beside it.

## What you get

- A **Combined diff** tab in the side panel of every thread with an
  environment, and the same view as a large popup over the thread: open it
  with the **Combined diff** button in the thread header or "Combined diff:
  open as popup" in the command palette; Esc closes it.
- Show all changes, only committed ones, or only uncommitted ones. Branch
  modes compare with bb's merge base branch; picking another branch changes
  it for bb's Diff tab too.
- Hide whitespace-only changes, and switch between unified and split views.
- Files grouped as **Changes** (uncommitted edits), **Untracked** and
  **Committed**, in the tree and the diff.
- A folder tree with compacted single-child folders, A/M/D/R badges, +/−
  counts, collapsible folders, expand all / collapse all, and a filter box.
- Clicking a file jumps to it and clicking a folder collapses or expands it;
  Enter on a folder jumps to its first file. Scrolling highlights the current file.
- A resizable tree (drag, or arrow keys on the handle; Shift for bigger steps)
  whose width is remembered, and a toolbar button to hide it.
- Viewed checkboxes shared with bb's own Diff tab. Viewed files collapse in
  the diff and dim in the tree. **Next unviewed** (N / Shift+N) jumps between
  files you haven't viewed yet.
- Each file header can copy the file's path or open it in your editor.
- bb's own **Add to chat** works in the tab and the popup: select lines in a
  diff to add them to the thread's message box.
- Patches load as their sections come near the viewport.
- Opening a thread quietly loads its file list and first patches, so the diff opens from cache.
- Keyboard: arrows, Home/End, Enter and Space in the tree; Tab moves between
  the tree and the current file; F7 / Shift+F7 for the next / previous change.
