# Sibling Fold

Auto-fold completed sibling blocks and step through outlines in Obsidian's editor. Works in Live Preview and Source mode on desktop and mobile.

## Features

- **Auto-fold siblings:** Finish editing a block and move to a sibling; the previous one folds automatically. YAML and code fences are ignored.
- **Manual pins:** Manually unfolding a block pins it open until you fold it again.
- **Cursor peek:** Arrow onto a folded header to peek inside; leave and it folds back. Editing inside keeps it open.
- **Header buttons:** Optional note-header controls (also available as hotkey commands):
  - **Global** *(on by default)*: Expand all, Collapse all
  - **Step** *(on by default)*: Next step, Previous step (depth-first, one branch open at a time)
  - **Level** *(off by default)*: Expand one level, Collapse one level

## Depth rules

Configure **Headings**, **Bullets** (including tasks), **Numbers**, and **Indents** separately. Default: enabled, **Relative**, `n = 0`.

First `n` levels stay open; blocks fold when `depth > n` (`0` folds all).

- **Absolute:** Total tree depth from the top of the note.
- **Relative:** Consecutive depth within the same syntax (resets to `1` when syntax changes).
- Headings count actual nesting, not `#` count (`##` then `####` is depth `1`, `2`).

```md
## Topic
#### Detail
- bullet
  1. item
     a. subitem
```

Absolute: `1, 2, 3, 4, 5` · Relative: `1, 2, 1, 1, 2`

## Settings

- **Default state on file open:** `Fold all` (default), `Expand all`, or `Remember last state`
- **Auto-expand on cursor navigation:** On by default
- **Invert auto-expand modifier:** `None` (default), `Ctrl`, `Alt`, `Shift`, or `Meta`
- **Header buttons:** Toggle each group or individual button
- **Auto-fold rules:** Per-syntax toggle, mode, and `n`

## Installation

1. Search **Sibling Fold** in **Settings → Community plugins → Browse**, install and enable.
2. Or copy `manifest.json`, `main.js`, and `styles.css` from [Releases](https://github.com/sealeelike/obsidian-sibling-fold/releases) into `<vault>/.obsidian/plugins/sibling-fold/`.

## License

[MIT](LICENSE) © 2026 Sea Lee.
