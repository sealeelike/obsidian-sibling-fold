const { Plugin, PluginSettingTab, Setting, MarkdownView, editorInfoField, debounce, Notice, setIcon } = require("obsidian");
const { Annotation, EditorSelection, Prec, countColumn } = require("@codemirror/state");
const { EditorView, ViewPlugin } = require("@codemirror/view");
const { foldable, foldedRanges, foldEffect, unfoldEffect } = require("@codemirror/language");

const foldOrigin = Annotation.define();
const DEFAULT_SETTINGS = {
  onOpen: "collapsed", autoExpand: true, modifier: "None",
  showGlobalButtons: true, showExpandAll: true, showCollapseAll: true,
  showLevelButtons: false, showExpandLevel: true, showCollapseLevel: true,
  showStepButtons: true, showStepPrev: true, showStepNext: true
};
const buttonGroups = [
  { key: "showGlobalButtons", name: "Global", actions: [
    { key: "showExpandAll", id: "expand-all", name: "Expand all", icon: "unfold-vertical", expand: true },
    { key: "showCollapseAll", id: "collapse-all", name: "Collapse all", icon: "fold-vertical", expand: false }
  ] },
  { key: "showLevelButtons", name: "Level", actions: [
    { key: "showExpandLevel", id: "expand-one-level", name: "Expand one level", icon: "square-plus", expand: true, level: true },
    { key: "showCollapseLevel", id: "collapse-one-level", name: "Collapse one level", icon: "square-minus", expand: false, level: true }
  ] },
  { key: "showStepButtons", name: "Step", actions: [
    { key: "showStepPrev", id: "previous-fold-step", name: "Previous step", command: "Previous fold step", icon: "step-back", step: -1 },
    { key: "showStepNext", id: "next-fold-step", name: "Next step", command: "Next fold step", icon: "step-forward", step: 1 }
  ] }
];
const modifiers = ["Ctrl", "Alt", "Shift", "Meta"];

const kinds = { headings: "Headings", bullets: "Bullets", numbers: "Numbers", indents: "Indents" };

// Yield the current path only; CM determines which lines actually fold.
function* outline(state, last = state.doc.lines) {
  const stack = [];
  let yaml = false, fence = null;
  for (let n = 1; n <= last; n++) {
    const line = state.doc.line(n);
    const text = line.text.trim();
    if (!text) continue;
    if (yaml) {
      if (text === "---") yaml = false;
      continue;
    }
    if (fence) {
      if (fence.test(text)) fence = null;
      continue;
    }
    if (n === 1 && text === "---") {
      yaml = true;
      continue;
    }
    const marker = text.match(/^(`{3,}|~{3,})/)?.[0];
    if (marker) {
      fence = new RegExp(`^${marker[0]}{${marker.length},}$`);
      continue;
    }
    const rank = text.match(/^#{1,6}(?=\s|$)/)?.[0].length || 0;
    const indent = countColumn(line.text.match(/^[ \t]*/)[0], state.tabSize);
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.rank ? !rank || rank > top.rank : !rank && indent > top.indent) break;
      stack.pop();
    }
    const parent = stack.at(-1);
    let kind = "indents";
    if (rank) kind = "headings";
    else if (/^[-*+](?:\s|$)/.test(text)) kind = "bullets";
    else if (/^\d+[.)](?:\s|$)/.test(text) || (parent?.kind === "numbers" && /^[a-z][.)](?:\s|$)/i.test(text))) kind = "numbers";
    const absolute = (parent?.absolute ?? 0) + 1;
    const relative = parent?.kind === kind ? parent.relative + 1 : 1;
    stack.push({ line, rank, indent, kind, absolute, relative });
    yield stack;
  }
}

function eligible(block, rules) {
  const rule = rules[block.kind];
  return rule.enabled && block[rule.mode] > rule.n;
}

// Only the first different blocks in the two paths can be siblings.
function previousSibling(state, edited, current) {
  let before, after;
  for (const stack of outline(state, Math.max(edited.number, current.number))) {
    const { line } = stack.at(-1);
    if (line.from === edited.from) before = stack.slice();
    if (line.from === current.from) after = stack.slice();
  }
  if (!before || !after) return;
  let i = 0;
  while (before[i] && before[i] === after[i]) i++;
  const a = before[i], b = after[i];
  if (a && b && a.rank === b.rank && (a.rank || a.indent === b.indent)) return a;
}

function folds(state, line) {
  const ranges = new Map();
  foldedRanges(state).between(line?.from ?? 0, line?.to ?? state.doc.length, (from, to) => {
    const anchor = state.doc.lineAt(from).from;
    if (!line || anchor === line.from) ranges.set(anchor, { from, to });
  });
  return ranges;
}

function stepPlan(state, direction) {
  const existing = folds(state);
  const steps = [];
  let last = -1, canonical = true;
  for (const stack of outline(state)) {
    const block = stack.at(-1);
    const { line } = block;
    const parent = stack.at(-2)?.nearestStep;
    const folded = existing.get(line.from);
    const range = folded ?? foldable(state, line.from, line.to);
    if (!range) {
      block.nearestStep = parent;
      continue;
    }
    // In a single open path, each open block's parent is the previous open block.
    if (!folded) {
      if (parent !== steps[last]) canonical = false;
      last = steps.length;
    }
    block.nearestStep = { line, range, parent, folded: !!folded };
    steps.push(block.nearestStep);
  }
  let index = last + direction;
  if (!canonical && direction > 0) {
    // Pre-order guarantees the first folded block has no folded ancestor.
    index = steps.findIndex(step => step.folded);
    if (index < 0) return;
  }
  if (index < -1 || index >= steps.length) return;
  const target = steps[index];
  const open = new Set();
  for (let step = target; step; step = step.parent) open.add(step);
  const expand = [], collapse = [];
  for (const step of steps) {
    if (open.has(step)) {
      if (step.folded) expand.push(step.range);
    } else if (!step.folded) collapse.push(step.range);
  }
  const selection = target ? EditorSelection.single(target.line.from)
    : selectionOutsideFolds(state.selection, collapse, steps[0].line.from);
  return { expand, collapse, selection };
}

function actionPlan(state, { expand, level, step }) {
  if (step) return stepPlan(state, step);
  const ranges = [];
  if (expand && !level) {
    foldedRanges(state).between(0, state.doc.length, (from, to) => { ranges.push({ from, to }); });
    return { expand: ranges };
  }
  const existing = folds(state);
  let hiddenTo = -1, depth = expand ? Infinity : 0;
  for (const stack of outline(state)) {
    const { line, absolute } = stack.at(-1);
    // Only Collapse all also targets children hidden by existing folds.
    if (level && line.from <= hiddenTo) continue;
    const folded = existing.get(line.from);
    if (folded) hiddenTo = folded.to;
    if (expand !== !!folded) continue;
    if (level && (expand ? absolute > depth : absolute < depth)) continue;
    const range = folded ?? foldable(state, line.from, line.to);
    if (!range) continue;
    if (level && absolute !== depth) {
      depth = absolute;
      ranges.length = 0;
    }
    ranges.push(range);
  }
  return expand ? { expand: ranges } : { collapse: ranges, selection: selectionOutsideFolds(state.selection, ranges) };
}

function selectionOutsideFolds(selection, ranges, headerStart) {
  const moved = selection.ranges.map(cursor => {
    // Outline order finds the outermost header first, including for nested folds.
    const range = ranges.find(r => cursor.from <= r.to && cursor.to > r.from);
    return range ? EditorSelection.cursor(headerStart ?? range.from) : cursor;
  });
  if (moved.some((cursor, i) => cursor !== selection.ranges[i])) return EditorSelection.create(moved, selection.mainIndex);
}

function canFold(state, line, range, pins, opening = false) {
  // On open only the hidden body is unsafe; active navigation also protects the header.
  if (state.selection.ranges.some(r => r.from <= range.to && (opening ? r.to > range.from : r.to >= line.from))) return false;
  for (const pos of pins) if (pos >= line.from && pos <= range.to) return false;
  return true;
}

function dispatch(view, origin, effects, selection) {
  if (effects.length || selection) {
    view.dispatch({ effects, selection, scrollIntoView: !!selection, annotations: foldOrigin.of(origin) });
  }
}

class Session {
  constructor(plugin, view) {
    this.plugin = plugin;
    this.view = view;
    this.bind();
  }

  bind() {
    const { plugin, view } = this;
    const info = editorInfoField && view.state.field(editorInfoField, false);
    const owner = info || plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const file = owner?.editor?.cm === view ? owner.file : null;
    if (file === this.file) return;
    this.destroy();
    if (!file) return;
    this.file = file;
    this.edited = this.previous = null;
    this.peeks = new Set();
    this.settled = plugin.open.get(view) === file;
    const restorePins = this.settled || plugin.settings.onOpen === "remember";
    const pins = restorePins ? plugin.files[file.path]?.pins ?? [] : [];
    this.pins = new Set(pins.filter(pos => pos <= view.state.doc.length && view.state.doc.lineAt(pos).from === pos));
    if (this.settled) return;
    // Ignore host restoration until the open policy has finished dispatching.
    this.timer = setTimeout(() => {
      if (owner.file !== file) return;
      this.applyOpen();
      this.settle();
      this.remember();
    }, 60);
  }

  settle() {
    clearTimeout(this.timer);
    this.timer = null;
    this.settled = true;
    this.plugin.open.set(this.view, this.file);
  }

  destroy() {
    clearTimeout(this.timer);
    this.timer = this.file = null;
    this.arrow = false;
  }

  applyOpen() {
    const { view, plugin, file, pins } = this;
    const { state } = view;
    const mode = plugin.settings.onOpen;
    const existing = folds(state);
    const wanted = new Set(plugin.files[file.path]?.folded ?? existing.keys());
    const effects = [];
    if (mode !== "expanded") {
      for (const stack of outline(state)) {
        const block = stack.at(-1);
        const { line } = block;
        if (mode === "remember" ? !wanted.has(line.from) : !eligible(block, plugin.settings.rules)) continue;
        const range = existing.get(line.from) ?? foldable(state, line.from, line.to);
        if (!range || !canFold(state, line, range, pins, true)) continue;
        if (!existing.delete(line.from)) effects.push(foldEffect.of(range));
      }
    }
    for (const range of existing.values()) effects.push(unfoldEffect.of(range));
    dispatch(view, "open", effects);
  }

  remember() {
    this.plugin.files[this.file.path] = { pins: [...this.pins], folded: [...folds(this.view.state).keys()] };
    this.plugin.save();
  }

  update(update) {
    this.bind();
    if (!this.file) return;
    const { state, startState, docChanged, selectionSet } = update;
    const settled = this.settled;
    if (!settled) {
      const editing = update.transactions.some(tr => tr.docChanged &&
        ["input", "delete", "move", "undo", "redo"].some(event => tr.isUserEvent(event)));
      if (!editing) return;
      this.settle();
    }
    let dirty = foldedRanges(state) !== foldedRanges(startState);
    for (const tr of update.transactions) {
      if (tr.docChanged) {
        const map = pos => tr.newDoc.lineAt(tr.changes.mapPos(pos, 1)).from;
        if (this.edited != null) this.edited = map(this.edited);
        if (this.previous != null) this.previous = map(this.previous);
        // Check the original range: Enter can move the caret outside the edited block.
        if (!tr.isUserEvent("set")) for (const pos of this.peeks) {
          const line = tr.startState.doc.lineAt(pos);
          const range = foldable(tr.startState, pos, line.to);
          if (tr.changes.touchesRange(pos, range?.to ?? line.to)) this.peeks.delete(pos);
        }
        if (this.peeks.size) this.peeks = new Set([...this.peeks].map(map));
        if (this.pins.size) {
          this.pins = new Set([...this.pins].map(map));
          dirty = true;
        }
      }
      if (!settled || tr.annotation(foldOrigin) || tr.docChanged || tr.isUserEvent("set")) continue;
      for (const effect of tr.effects) {
        if (!effect.is(foldEffect) && !effect.is(unfoldEffect)) continue;
        const pos = tr.newDoc.lineAt(effect.value.from).from;
        this.peeks.delete(pos);
        if (effect.is(unfoldEffect)) this.pins.add(pos);
        else this.pins.delete(pos);
        dirty = true;
      }
    }
    if (dirty) this.remember();
    if (!selectionSet && !docChanged) return;
    if (docChanged && update.transactions.every(tr => !tr.docChanged || tr.isUserEvent("set"))) return;
    const current = state.doc.lineAt(state.selection.main.head);
    const expand = this.arrow && selectionSet;
    this.arrow = false;
    let source = this.edited;
    if (!docChanged && startState.doc.lineAt(startState.selection.main.head).from === current.from) source = null;
    if (docChanged && current.text.trim()) {
      // Keep the previous line through Enter followed by outdent or heading creation.
      const prefix = current.text.match(/^\s*#*/)[0];
      if (this.edited !== current.from) this.previous = this.edited;
      else if (prefix === this.prefix) return;
      this.prefix = prefix;
      this.edited = current.from;
      source = this.previous;
    }
    if (!expand && !this.peeks.size && (source == null || source === current.from || !current.text.trim())) return;
    // CM disallows dispatch during a view update. Don't undo a newer fold action.
    queueMicrotask(() => {
      const live = this.view.state;
      if (!this.file || live.doc !== state.doc || foldedRanges(live) !== foldedRanges(state)) return;
      if (live.doc.lineAt(live.selection.main.head).from !== current.from) return;
      const effects = [];
      const { main, ranges } = live.selection;
      const target = expand ? live.doc.lineAt(this.view.lineBlockAt(main.head).from) : current;
      let selection;
      if (expand) for (const [pos, range] of folds(live, target)) {
        effects.push(unfoldEffect.of(range));
        if (!this.pins.has(pos)) this.peeks.add(pos);
        // The placeholder's far edge would otherwise leave the caret on the last child.
        if (ranges.length === 1 && main.empty && main.head === range.to) selection = EditorSelection.single(range.from);
      }
      // Restoring a peek doesn't depend on the rules for newly folded siblings.
      const candidates = new Set(this.peeks);
      if (source != null && source !== target.from) {
        const block = previousSibling(live, live.doc.lineAt(source), target);
        if (block && eligible(block, this.plugin.settings.rules)) candidates.add(block.line.from);
      }
      let origin = "peek";
      for (const pos of candidates) {
        if (pos === target.from) continue;
        const line = live.doc.lineAt(pos);
        if (folds(live, line).size) continue;
        const range = foldable(live, line.from, line.to);
        if (range) {
          if (!canFold(live, line, range, this.pins)) continue;
          if (!this.peeks.has(pos)) origin = "sibling";
          effects.push(foldEffect.of(range));
        }
        this.peeks.delete(pos);
      }
      dispatch(this.view, origin, effects, selection);
    });
  }

  runAction(action) {
    this.bind();
    if (!this.file) return;
    const { state } = this.view;
    const plan = actionPlan(state, action);
    if (!plan) return;
    this.navigate(false);
    this.peeks.clear();
    this.edited = this.previous = null;
    const { expand = [], collapse = [], selection } = plan;
    if (!expand.length && !collapse.length) return this.remember();
    for (const range of collapse) this.pins.delete(state.doc.lineAt(range.from).from);
    const effects = [
      ...expand.map(range => unfoldEffect.of(range)),
      ...collapse.map(range => foldEffect.of(range))
    ];
    dispatch(this.view, "toolbar", effects, selection);
  }

  navigate(expand) {
    if (!this.settled) this.settle();
    this.arrow = expand;
  }

  move(key) {
    const { view } = this;
    const cursor = view.state.selection.main;
    const next = key === "ArrowUp" || key === "ArrowDown"
      ? view.moveVertically(cursor, key === "ArrowDown")
      : view.moveByChar(cursor, key === "ArrowRight");
    this.navigate(!this.plugin.settings.autoExpand);
    dispatch(view, "peek", [], EditorSelection.create([next]));
  }
}

class SiblingFold extends Plugin {
  async onload() {
    if (!foldable || !foldedRanges || !foldEffect || !unfoldEffect) {
      new Notice("Sibling Fold requires CodeMirror folding support. Please update Obsidian.");
      return;
    }
    const data = await this.loadData();
    const rules = {};
    for (const key of Object.keys(kinds)) {
      rules[key] = { enabled: true, mode: "relative", n: 0, ...data?.settings?.rules?.[key] };
    }
    this.settings = { ...DEFAULT_SETTINGS, ...data?.settings, rules };
    this.files = data?.files ?? {};
    this.writes = Promise.resolve();
    this.save = debounce(() => {
      const snapshot = { settings: structuredClone(this.settings), files: { ...this.files } };
      this.writes = this.writes.then(() => this.saveData(snapshot)).catch(() => {
        new Notice("Sibling Fold could not save settings and fold state.");
      });
    }, 300, true);
    this.addSettingTab(new SiblingFoldSettings(this.app, this));
    const workspace = this.app.workspace;
    this.open = new WeakMap();
    for (const { view } of workspace.getLeavesOfType("markdown")) {
      if (view.editor?.cm && view.file) this.open.set(view.editor.cm, view.file);
    }
    const sessions = ViewPlugin.define(view => new Session(this, view));
    this.sessions = sessions;
    this.registerEditorExtension([sessions, Prec.highest(EditorView.domEventHandlers({
      keydown: (event, view) => {
        const session = view.plugin(sessions);
        if (!session?.file || event.isComposing || !/^Arrow(Up|Down|Left|Right)$/.test(event.key)) return false;
        const held = modifiers.filter(name => event[name.toLowerCase() + "Key"]);
        if (held.length === 1 && held[0] === this.settings.modifier) {
          event.preventDefault();
          session.move(event.key);
          return true;
        }
        session.navigate(this.settings.autoExpand);
        return false;
      },
      keyup(event, view) {
        const session = view.plugin(sessions);
        if (session) session.arrow = false;
      }
    }))]);
    this.buttons = new Map();
    this.refreshButtons();
    for (const event of ["layout-change", "active-leaf-change", "file-open"]) {
      this.registerEvent(workspace.on(event, () => {
        if (event === "file-open") workspace.getActiveViewOfType(MarkdownView)?.editor?.cm?.plugin(sessions)?.bind();
        this.refreshButtons();
      }));
    }
    for (const action of buttonGroups.flatMap(group => group.actions)) {
      this.addCommand({
        id: action.id, name: action.command ?? action.name,
        editorCallback: (editor, view) => this.runAction(editor, view, action)
      });
    }
    this.addCommand({
      id: "toggle-auto-expand", name: "Toggle auto-expand on cursor navigation",
      callback: () => {
        this.settings.autoExpand = !this.settings.autoExpand;
        this.save();
      }
    });
    for (const direction of ["Up", "Down"]) {
      this.addCommand({
        id: `invert-${direction.toLowerCase()}`, name: `Move cursor ${direction.toLowerCase()} (invert fold behavior)`,
        editorCallback: editor => editor.cm?.plugin(sessions)?.move(`Arrow${direction}`)
      });
    }
  }

  runAction(editor, view, action) {
    if (view?.getMode?.() !== "preview") editor?.cm?.plugin(this.sessions)?.runAction(action);
  }

  refreshButtons(leaves = this.app.workspace.getLeavesOfType("markdown")) {
    const views = new Set(leaves.map(leaf => leaf.view).filter(view => view instanceof MarkdownView));
    const visible = buttonGroups.filter(group => this.settings[group.key])
      .flatMap(group => group.actions).filter(action => this.settings[action.key]);
    for (const [view, buttons] of this.buttons) {
      if (views.has(view) && buttons.size === visible.length && visible.every(action => buttons.has(action))) continue;
      for (const button of buttons.values()) button.remove();
      this.buttons.delete(view);
    }
    for (const view of views) {
      if (this.buttons.has(view)) continue;
      const buttons = new Map();
      this.buttons.set(view, buttons);
      let previous;
      for (const action of visible) {
        const button = view.addAction(action.icon, action.name, () => this.runAction(view.editor, view, action));
        // Obsidian prepends native actions. Keep our buttons in reading order.
        previous?.after(button);
        buttons.set(action, button);
        previous = button;
      }
    }
  }

  onunload() {
    if (this.buttons) this.refreshButtons([]);
    this.save?.run();
    return this.writes;
  }
}

class SiblingFoldSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { settings, save } = this.plugin;
    this.containerEl.empty();
    const change = key => value => { settings[key] = value; save(); };
    new Setting(this.containerEl)
      .setName("Default state on file open")
      .setDesc("Choose how to display foldable blocks when opening a note.")
      .addDropdown(d => d.addOptions({ collapsed: "Fold all", expanded: "Expand all", remember: "Remember last state" })
        .setValue(settings.onOpen).onChange(change("onOpen")));
    new Setting(this.containerEl)
      .setName("Auto-expand on cursor navigation")
      .setDesc("Expand folded blocks when an arrow key lands on their header.")
      .addToggle(t => t.setValue(settings.autoExpand).onChange(change("autoExpand")));
    new Setting(this.containerEl)
      .setName("Invert auto-expand modifier")
      .setDesc("Hold with an arrow key to flip cursor auto-expand.")
      .addDropdown(d => {
        for (const key of ["None", ...modifiers]) d.addOption(key, key);
        d.setValue(settings.modifier).onChange(change("modifier"));
      });
    new Setting(this.containerEl).setName("Header buttons").setHeading();
    const headerToggle = (container, key, name, master = false) => {
      return new Setting(container).setName(name)
        .addToggle(t => t.setValue(settings[key]).onChange(value => {
          change(key)(value);
          this.plugin.refreshButtons();
          if (master) this.display();
        }));
    };
    for (const group of buttonGroups) {
      headerToggle(this.containerEl, group.key, `${group.name} buttons`, true);
      if (!settings[group.key]) continue;
      const sub = this.containerEl.createDiv({ cls: "sf-setting-group" });
      for (const action of group.actions) {
        const setting = headerToggle(sub, action.key, action.name);
        const icon = setting.nameEl.createSpan({ cls: "sf-setting-icon" });
        setting.nameEl.prepend(icon);
        setIcon(icon, action.icon);
      }
    }
    new Setting(this.containerEl).setName("Auto-fold rules").setHeading()
      .setDesc("Keep the first n levels unfolded (0 folds all). Absolute counts total tree nesting; relative counts consecutive nesting within each syntax.");
    for (const [key, label] of Object.entries(kinds)) {
      const rule = settings.rules[key];
      new Setting(this.containerEl).setName(label)
        .addToggle(t => t.setValue(rule.enabled).onChange(value => { rule.enabled = value; save(); }))
        .addDropdown(d => d.addOptions({ relative: "Relative", absolute: "Absolute" })
          .setValue(rule.mode).onChange(value => { rule.mode = value; save(); }))
        .addText(t => {
          const input = t.inputEl;
          input.type = "number";
          input.min = "0";
          input.style.width = "4.5em";
          input.setAttribute("aria-label", `${label} depth threshold`);
          t.setValue(String(rule.n)).onChange(value => {
            if (/^\d+$/.test(value) && Number.isSafeInteger(+value)) {
              rule.n = +value;
              save();
            }
          });
          input.onblur = () => t.setValue(String(rule.n));
        });
    }
  }
}

module.exports = SiblingFold;
