# Sibling Fold

Enable **Settings → Community plugins → Sibling Fold** (reload Obsidian if it is not listed). Open a Markdown note in **Live Preview** or **Source mode**. Enabling the plugin leaves existing tabs' folds unchanged.

Edit a block or any of its children, then move to a sibling. The block you left folds if CodeMirror offers a fold and the rule allows it. Moving between nested siblings leaves their parent open. YAML frontmatter and fenced code are ignored.

- **Manually unfold** a block to pin it open. Its ancestors stay open too, without acquiring pins of their own. Manually fold the block to remove its pin.
- **Default state on file open:** Editing or using an arrow key before the open policy runs cancels it.
  - **Fold all** (default) starts without saved pins and folds every eligible block, even the header under the initial cursor. With Headings set to Relative `0`, a note entirely under `## Week4` opens as one visible line. A fold that would hide any part of a selection is skipped.
  - **Expand all** clears existing folds and saved pins.
  - **Remember last state** restores saved folds and pins, using Obsidian's state for a previously unseen note.
- **Auto-expand on cursor navigation:** On by default. An arrow landing on a folded header temporarily opens just that block without pinning it. During navigation and editing, automatic folds leave the cursor's block and its ancestors open. Nested folds stay closed. Leaving restores the fold regardless of depth rules, unless you edited the block. After an edit, the usual sibling rules apply.
- **Invert auto-expand modifier:** Choose Ctrl, Alt, Shift, or Meta to reverse auto-expand when held with an arrow instead of using the usual shortcut. None is the default.
- **Hotkeys:** Search for “Sibling Fold” to assign keys to the auto-expand toggle and the two inverted up/down commands.

## Note header buttons

Each button also has a command under **Settings → Hotkeys → Sibling Fold**. Both button groups are on by default. Hide either group in Sibling Fold settings without disabling its commands.

- **Show global fold buttons:** **Expand all** opens every fold. **Collapse all** folds every foldable outline block, including nested blocks, but skips YAML and fenced code.
- **Show level fold buttons:** **Expand one level** opens the shallowest visible folded blocks. **Collapse one level** folds the deepest visible unfolded blocks that can fold. Both use absolute depth.

These actions work in editing mode, ignore auto-fold rules, end temporary peeks and save the result for **Remember last state**. Collapsing clears pins on targeted blocks and moves any cursor that would be hidden to the folded header. Expanding does not add pins.

## Auto-fold rules

Headings, bullets (including tasks), numbers, and indents each have an enable switch, depth mode, and non-negative threshold `n`. All default to enabled, **Relative**, `0`.

Keep the first `n` levels unfolded. Fold all and edit-triggered folding apply only when **depth > n**. With `0`, all levels qualify; with `2`, levels 1 and 2 stay open and folding starts at level 3. Automatic folds never hide a selection.

**Absolute** counts all levels in the tree. **Relative** counts consecutive levels of the same syntax, restarting at 1 when the syntax changes. The first heading is always depth 1. Skipping a heading rank does not add an extra level.

```md
## Topic
#### Detail
- bullet
  1. item
     a. subitem
```

Here the absolute depths are `1, 2, 3, 4, 5`; the relative depths are `1, 2, 1, 1, 2`.

## Quick check

Choose Expand all as the default state on file open, then reopen a test note containing this outline:

```md
# User requirement vs System requirement
- UR
  - request
- SR
  - latency
  - reliability
- Refinement
```

Edit `reliability` and move to `Refinement`: `SR` should fold. Fold `UR`, then arrow down from the heading through `UR` and `request` to `SR`: `UR` should fold again as `SR` opens. Manually fold and unfold `SR` to pin it open.

The editor's native fold services determine available ranges; Live Preview initialization and other plugins can affect them. Pins and folds are saved by file path and mapped through editor changes, not through moves or external edits while closed. Run `node --check main.js` and `node main.test.js` with Node 22+ for local checks using editor test doubles.
