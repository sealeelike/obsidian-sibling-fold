const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

// A CM test double supplies explicit native ranges, independent of the outline under test.
class Doc {
  constructor(text) {
    this.text = text;
    this.length = text.length;
    let from = 0;
    this.rows = text.split("\n").map((text, i) => {
      const line = { text, from, to: from + text.length, number: i + 1 };
      from = line.to + 1;
      return line;
    });
    this.lines = this.rows.length;
  }
  line(n) { return this.rows[n - 1]; }
  lineAt(pos) { return this.rows.find(line => pos <= line.to); }
}

const effect = () => ({ of(value) { return { value, is: type => type === this }; } });
const language = {
  foldEffect: effect(), unfoldEffect: effect(),
  foldedRanges: state => state.folds,
  foldable(state, from, to) {
    const line = state.doc.lineAt(from);
    assert.equal(from, line.from);
    assert.equal(to, line.to);
    state.queries.push(line.number);
    const end = state.doc.line(state.ends[line.number]);
    return end ? { from: to, to: end.to } : null;
  }
};
function rangeSet(ranges) {
  return { ranges, between(a, b, visit) {
    for (const { from, to } of ranges) if (from <= b && to >= a) visit(from, to);
  } };
}
const cursor = head => ({ head, from: head, to: head, empty: true });
const selection = (ranges, mainIndex = 0) => ({ ranges, mainIndex, main: ranges[mainIndex] });
class Setting {
  constructor(container) {
    this.container = container;
    this.nameEl = {
      children: [],
      createSpan(options) { const span = { ...options }; this.children.push(span); return span; },
      prepend(span) { this.children.splice(this.children.indexOf(span), 1); this.children.unshift(span); }
    };
  }
  setName(name) {
    this.container[name] = this;
    (this.container.root ?? this.container)[name] = this;
    this.nameEl.children = [name];
    return this;
  }
  setDesc() { return this; }
  setHeading() { this.heading = true; return this; }
  addDropdown() { return this; }
  addText() { return this; }
  addToggle(init) { init(this); return this; }
  setValue(value) { this.value = value; return this; }
  onChange(fn) { this.change = fn; return this; }
}
class MarkdownView {
  buttons = [];
  getMode() { return this.mode ?? "source"; }
  addAction(icon, name, click) {
    const buttons = this.buttons;
    const button = {
      icon, name, click,
      remove() { this.removed = true; },
      after(other) {
        buttons.splice(buttons.indexOf(other), 1);
        buttons.splice(buttons.indexOf(this) + 1, 0, other);
      }
    };
    buttons.unshift(button); // Native addAction prepends to the view header.
    return button;
  }
  visible() { return this.buttons.filter(button => !button.removed); }
  click(name) { this.visible().find(button => button.name === name).click(); }
}
const modules = {
  "@codemirror/state": {
    Annotation: { define: effect }, EditorSelection: { cursor, create: selection, single: pos => selection([cursor(pos)]) }, Prec: { highest: x => x },
    countColumn: (s, tabSize) => s.replace(/\t/g, " ".repeat(tabSize)).length
  },
  "@codemirror/view": { ViewPlugin: { define: f => f }, EditorView: { domEventHandlers: h => h } },
  "@codemirror/language": language,
  obsidian: {
    Plugin: class {}, PluginSettingTab: class {}, Setting, MarkdownView, editorInfoField: Symbol(),
    setIcon(el, icon) { el.icon = icon; },
    debounce(fn, ms, reset) {
      assert.equal(reset, true);
      let timer;
      function save() { clearTimeout(timer); timer = setTimeout(save.run, ms); }
      save.run = () => { if (timer) { clearTimeout(timer); timer = null; fn(); } };
      return save;
    }
  }
};
const source = readFileSync(`${__dirname}/main.js`, "utf8");
const load = new Function("require", "module", `${source}\nreturn { previousSibling, outline, eligible, Plugin: module.exports };`);
const { previousSibling, outline: paths, eligible, Plugin } = load(id => modules[id], {});

function outline(text) {
  const doc = new Doc(text);
  return (a, b) => previousSibling({ doc, tabSize: 4 }, doc.line(a), doc.line(b))?.line.number;
}

test("headings own their body and deeper ranks, including mixed list paths", () => {
  const sibling = outline("# A\n## B\n- Item\n    child\n- Peer\n### C\n#### D\n##### E\n###### F\n###### G\n## H\n# I");
  assert.equal(sibling(9, 10), 9);
  assert.equal(sibling(10, 11), 2);
  assert.equal(sibling(4, 5), 3);
  assert.equal(sibling(12, 4), 12);
  assert.equal(sibling(4, 2), undefined);
  assert.equal(sibling(2, 4), undefined);
  assert.equal(sibling(4, 6), undefined);
  assert.equal(outline("# A\n### B\n## C")(2, 3), undefined);
});

test("unordered, ordered, task and tab-indented plain text use column depth", () => {
  const sibling = outline("parent\n  - [x] done\n    1. child\n    2) peer\n  * next\n  + [ ] todo\nother\n\tone\n\t\tinside\n    two");
  assert.equal(sibling(3, 4), 3);
  assert.equal(sibling(4, 5), 2);
  assert.equal(sibling(5, 6), 5);
  assert.equal(sibling(4, 8), 1);
  assert.equal(sibling(9, 10), 8);
  assert.equal(outline("root\n  A\n B")(2, 3), undefined);
});

test("YAML, backtick/tilde fences and shorter nested fence markers do not create hierarchy", () => {
  const sibling = outline("---\n# YAML\n---\n# A\n- item\n````js\n```\n# noise\n````\n   ~~~\n- fake\n   ~~~~\n  inside\n- peer\n# B");
  for (const n of [1, 2, 3, 6, 7, 8, 9, 10, 11, 12]) assert.equal(sibling(n, 15), undefined);
  assert.equal(sibling(13, 14), 5);
  assert.equal(sibling(13, 15), 4);
  assert.equal(outline("# A\n```\n# B")(1, 3), undefined);
});

test("heading depth counts actual parents, not the first rank or skipped ranks", () => {
  for (const [text, depths] of [
    ["## A\n### B\n#### C", [1, 2, 3]],
    ["# A\n### B", [1, 2]],
    ["#### A\n###### B", [1, 2]],
    ["### A\n## B\n### C", [1, 1, 2]]
  ]) {
    const blocks = Array.from(paths({ doc: new Doc(text), tabSize: 4 }), stack => stack.at(-1));
    for (const mode of ["absolute", "relative"]) {
      assert.deepEqual(blocks.map(b => b[mode]), depths);
      for (const n of [0, 2]) {
        const rules = { headings: { enabled: true, mode, n } };
        assert.deepEqual(blocks.map(b => eligible(b, rules)), depths.map(depth => depth > n));
      }
    }
  }
});

test("mixed syntax depths, consecutive relative levels, and strict depth > n", () => {
  const doc = new Doc("# H1\n## H2\n### Heading\n- bullet\n  1. xxx\n    a. example\n    1) another\n      + [x] done\n        plain\n          text\n#### Subheading");
  const blocks = Array.from(paths({ doc, tabSize: 4 }), path => path.at(-1));
  assert.deepEqual(blocks.map(b => [b.kind, b.absolute, b.relative]), [
    ["headings", 1, 1], ["headings", 2, 2], ["headings", 3, 3],
    ["bullets", 4, 1], ["numbers", 5, 1], ["numbers", 6, 2],
    ["numbers", 6, 2], ["bullets", 7, 1], ["indents", 8, 1], ["indents", 9, 2], ["headings", 4, 4]
  ]);
  const short = new Doc("### Heading\n- bullet\n  1. xxx");
  assert.deepEqual(Array.from(paths({ doc: short, tabSize: 4 }), stack => {
    const { absolute, relative } = stack.at(-1);
    return [absolute, relative];
  }), [[1, 1], [2, 1], [3, 1]]);
  for (const [mode, depth] of [["relative", 1], ["absolute", 5]]) {
    const allowed = (n, enabled = true) => eligible(blocks[4], { numbers: { enabled, mode, n } });
    assert.equal(allowed(depth - 1), true);
    assert.equal(allowed(depth), false);
    assert.equal(allowed(depth + 1), false);
    assert.equal(allowed(0, false), false);
  }
});

async function setup(t, data, existing = []) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const commands = {}, events = {}, saved = [];
  const plugin = new Plugin();
  let active, create, handlers;
  const workspace = {
    getLeavesOfType: () => existing, getActiveViewOfType: () => active,
    on(name, fn) { events[name] = fn; }
  };
  Object.assign(plugin, {
    app: { workspace }, loadData: async () => data, saveData: async value => saved.push(value),
    addCommand(command) { commands[command.id] = command; },
    registerEditorExtension(ext) { [create, handlers] = ext; },
    registerEvent() {}, addSettingTab(tab) { this.tab = tab; }
  });
  await plugin.onload();
  const tick = ms => t.mock.timers.tick(ms);
  function open(text, ends, { path = "note.md", initial = [], at = 1, owner = {} } = {}) {
    active = owner;
    owner.file ??= { path };
    const doc = new Doc(text);
    const native = n => ({ from: doc.line(n).to, to: doc.line(ends[n]).to });
    const state = {
      doc, ends, queries: [], field: () => owner, tabSize: 4,
      folds: rangeSet(initial.map(native)), selection: selection([cursor(doc.line(at).from)])
    };
    const transactions = [];
    let updating = false;
    const view = owner.editor?.cm || {};
    owner.editor = { cm: view };
    Object.assign(view, {
      state, plugin: () => session,
      lineBlockAt(pos) {
        const range = view.state.folds.ranges.find(r => r.to === pos);
        return view.state.doc.lineAt(range?.from ?? pos);
      },
      moveVertically(range, down) {
        const d = view.state.doc, row = d.lineAt(range.head).number;
        return cursor(d.line(row + (down ? 1 : -1))?.from ?? range.head);
      },
      moveByChar(range, right) { return cursor(range.head + (right ? 1 : -1)); },
      dispatch(spec) {
        assert.ok(!updating, "must not dispatch synchronously during a view update");
        transactions.push(spec);
        const startState = view.state;
        const { effects = [], changes, annotations } = spec;
        const { from, insert } = changes || {};
        const mapPos = (pos, assoc) => changes && (pos > from || (pos === from && assoc > 0)) ? pos + insert.length : pos;
        const text = startState.doc.text;
        const newDoc = changes ? new Doc(text.slice(0, from) + insert + text.slice(from)) : startState.doc;
        let ranges = startState.folds.ranges;
        if (changes && ranges.length) ranges = ranges.map(r => ({ from: mapPos(r.from, 1), to: mapPos(r.to, -1) }));
        for (const e of effects) {
          if (e.is(language.foldEffect)) ranges = [...ranges, e.value];
          if (e.is(language.unfoldEffect)) ranges = ranges.filter(r => r.from !== e.value.from || r.to !== e.value.to);
        }
        view.state = { ...startState, doc: newDoc, selection: spec.selection || startState.selection,
          folds: ranges === startState.folds.ranges ? startState.folds : rangeSet(ranges) };
        const tr = {
          startState, docChanged: !!changes, newDoc, effects,
          changes: { mapPos, touchesRange: (a, b) => from >= a && from <= b },
          annotation: type => annotations?.is(type) ? annotations.value : undefined,
          isUserEvent: type => spec.userEvent === type || !!spec.userEvent?.startsWith(`${type}.`)
        };
        updating = true;
        session.update({ state: view.state, startState, transactions: [tr], docChanged: !!changes, selectionSet: !!spec.selection });
        updating = false;
      }
    });
    const session = create(view);
    function move(pos) { view.dispatch({ selection: selection([cursor(pos)]) }); }
    function insert(pos, text) {
      view.dispatch({ changes: { from: pos, insert: text }, selection: selection([cursor(pos + text.length)]), userEvent: "input.type" });
    }
    const line = n => view.state.doc.line(n);
    return {
      view, line, transactions, owner, session, move, insert,
      command: id => commands[id].editorCallback(owner.editor, owner),
      edit: (n, text) => insert(line(n).to, text),
      folded: () => view.state.folds.ranges.map(r => view.state.doc.lineAt(r.from).number).sort((a, b) => a - b),
      manual(n, fold) {
        const value = { from: line(n).to, to: line(ends[n]).to };
        view.dispatch({ effects: [(fold ? language.foldEffect : language.unfoldEffect).of(value)] });
      },
      arrow(key, props = {}) {
        let prevented = false;
        const handled = handlers.keydown({ key, ...props, preventDefault() { prevented = true; } }, view);
        assert.equal(prevented, handled);
        if (!handled) {
          const pos = view.state.selection.main;
          const next = /Up|Down/.test(key) ? view.moveVertically(pos, key === "ArrowDown") : view.moveByChar(pos, key === "ArrowRight");
          move(next.head);
        }
        handlers.keyup({ key }, view);
        return handled;
      }
    };
  }
  return { plugin, open, tick, saved, events, commands };
}

const expanded = { settings: { onOpen: "expanded" } };
const requirements = "# User requirement vs System requirement\n- UR\n- SR\n  - latency\n  - reliability";

test("edit inside SR, press Enter, create Refinement: fold SR, not its heading", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(requirements, { 1: 6, 3: 5 });
  tick(80);
  note.edit(5, "!");
  note.edit(5, "\n");
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  note.edit(6, "- Refinement");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
  assert.deepEqual(note.view.state.queries, [3]);
  assert.equal(note.transactions.at(-1).annotations.value, "sibling");
  for (let i = 0; i < 20; i++) note.edit(6, "x");
  await Promise.resolve();
  assert.deepEqual(note.view.state.queries, [3]);
});

test("nested child to child never folds shared parent or a current ancestor", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open("# Parent\n- SR\n  * A\n    1) task\n  * B\n    child", { 1: 6, 2: 6, 3: 4, 5: 6 });
  tick(80);
  note.edit(4, "!");
  note.move(note.line(5).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
  note.edit(6, "!");
  note.move(note.line(2).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
});

test("native foldability and live selection veto unsupported or unsafe sibling folds", async t => {
  const { open, tick } = await setup(t, expanded);
  const ends = {};
  const note = open("first\n  inside\nother", ends);
  tick(80);
  note.edit(2, "!");
  note.move(note.line(3).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  ends[1] = 3;
  note.move(note.line(3).to - 1);
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  ends[1] = 2;
  note.move(note.line(3).from);
  note.move(note.line(2).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
});

test("manual unfold pins, insertion at the anchor maps it, manual fold clears it", async t => {
  const { open, tick, plugin } = await setup(t, expanded);
  const ends = { 2: 3 };
  const note = open("intro\n- SR\n  child\n- Refinement", ends);
  tick(80);
  note.manual(2, true);
  note.manual(2, false);
  assert.deepEqual(plugin.files["note.md"].pins, [note.line(2).from]);
  note.insert(note.line(2).from, "another\n");
  delete ends[2];
  ends[3] = 4;
  assert.deepEqual(plugin.files["note.md"].pins, [note.line(3).from]);
  note.edit(4, "!");
  note.edit(5, "!");
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  note.manual(3, true);
  assert.deepEqual(plugin.files["note.md"].pins, []);
  note.move(note.line(2).from);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  assert.deepEqual(plugin.files["note.md"].pins, []);
  note.edit(4, "!");
  note.edit(5, "!");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
});

const sample = "# A\ncontent\n# B\nmore\n# C\nend";
const ends = { 1: 2, 3: 4, 5: 6 };

test("default collapses after initialization, clears stale pins and skips ranges hiding a cursor", async t => {
  const pin = new Doc(sample).line(3).from;
  const { open, tick, plugin, events } = await setup(t, { files: { "note.md": { pins: [pin], folded: [] } } });
  const { rules, ...defaults } = plugin.settings;
  assert.deepEqual(defaults, {
    onOpen: "collapsed", autoExpand: true, modifier: "None",
    showGlobalButtons: true, showExpandAll: true, showCollapseAll: true,
    showLevelButtons: false, showExpandLevel: true, showCollapseLevel: true,
    showStepButtons: true, showStepPrev: true, showStepNext: true
  });
  assert.deepEqual(Object.keys(rules), ["headings", "bullets", "numbers", "indents"]);
  for (const rule of Object.values(rules)) assert.deepEqual(rule, { enabled: true, mode: "relative", n: 0 });
  const note = open(sample, ends, { at: 6 });
  note.manual(3, true); // Obsidian's pre-existing fold restore, not a user action.
  tick(80);
  assert.deepEqual(note.folded(), [1, 3]);
  assert.deepEqual(plugin.files["note.md"].pins, []);
  note.manual(1, false);
  events["file-open"]();
  tick(80);
  assert.deepEqual(note.folded(), [3]);
  assert.deepEqual(plugin.files["note.md"].pins, [0]);
});

const week = "## Week4\n### User req\n#### UR\nrequest\n#### SR\nsystem\n#### Refinement\n##### Detail\nbody\n### Other\n#### Task\nbody";
const weekEnds = { 1: 12, 2: 9, 3: 4, 5: 6, 7: 9, 8: 9, 10: 12, 11: 12 };

test("Fold all at offset 0 leaves only Week4 visible at Relative 0, not Relative 1", async t => {
  const { open, tick, plugin } = await setup(t, { files: { "note.md": { pins: [0, week.indexOf("### User req")] } } });
  const root = open(week, weekEnds);
  tick(80);
  assert.equal(root.view.state.selection.main.head, 0);
  assert.deepEqual(root.folded(), [1, 2, 3, 5, 7, 8, 10, 11]);
  assert.deepEqual(root.view.state.folds.ranges[0], { from: "## Week4".length, to: week.length });
  assert.deepEqual(plugin.files["note.md"].pins, []);

  plugin.settings.rules.headings.n = 1;
  const next = open(week, weekEnds, { path: "next.md", initial: [1] });
  tick(80);
  assert.deepEqual(next.folded(), [2, 3, 5, 7, 8, 10, 11]);
});

test("Fold all allows the header end but protects selections through the last body position", async t => {
  const { open, tick } = await setup(t);
  const refinement = open(week, weekEnds, { initial: [1, 2, 7] });
  refinement.move(refinement.line(7).to);
  const note = open(sample, ends, { path: "other.md" });
  note.view.dispatch({ selection: selection([cursor(0), cursor(note.line(4).to)]) });
  tick(80);
  assert.deepEqual(refinement.folded(), [3, 5, 7, 8, 10, 11]);
  assert.deepEqual(note.folded(), [1, 5]);
});

test("arrows open only the landed header and restore previous peeks without losing nested folds", async t => {
  const { open, tick } = await setup(t);
  const note = open(week, weekEnds);
  tick(80);
  note.arrow("ArrowRight"); // Week4
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 3, 5, 7, 8, 10, 11]);
  note.arrow("ArrowDown"); // User req
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3, 5, 7, 8, 10, 11]);
  note.arrow("ArrowDown"); // UR
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5, 7, 8, 10, 11]);
  note.move(note.line(4).from);
  note.arrow("ArrowDown"); // SR
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3, 7, 8, 10, 11]);
  note.move(note.line(6).from);
  note.arrow("ArrowDown"); // Refinement, but not Detail
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3, 5, 8, 10, 11]);
  note.move(note.line(1).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 3, 5, 7, 8, 10, 11]);
});

test("host restore and incidental updates neither pin nor cancel a pending open", async t => {
  const pin = new Doc(sample).line(3).from;
  const { open, tick, plugin } = await setup(t, { files: { "note.md": { pins: [pin] } } });
  const note = open(sample, ends, { initial: [1] });
  tick(20);
  note.manual(1, false);
  note.manual(3, true);
  note.move(note.line(5).from);
  note.view.dispatch({ changes: { from: note.line(6).to, insert: "!" } });
  note.view.dispatch({ changes: { from: note.line(6).to, insert: "!" }, userEvent: "set" });
  assert.deepEqual([...note.session.pins], []);
  assert.equal(note.session.settled, false);
  tick(40);
  assert.equal(note.session.settled, true);
  assert.deepEqual(note.folded(), [1, 3, 5]);
  assert.equal(note.transactions.at(-1).annotations.value, "open");
  assert.deepEqual(plugin.files["note.md"].pins, []);
});

test("Remember last state restores a child pin protecting its path until manually folded", async t => {
  const text = "# A\n### B\n- child\n  body\n# C";
  const pin = new Doc(text).line(3).from;
  const { open, tick, plugin } = await setup(t, {
    settings: { onOpen: "remember" }, files: { "note.md": { pins: [pin], folded: [0, text.indexOf("### B")] } }
  });
  const note = open(text, { 1: 4, 2: 4, 3: 4 }, { at: 5, initial: [1, 2] });
  tick(80);
  assert.deepEqual(note.folded(), []);
  note.edit(4, "!");
  note.move(note.line(5).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  assert.deepEqual(plugin.files["note.md"].pins, [pin]);
  note.manual(3, true);
  assert.deepEqual(plugin.files["note.md"].pins, []);
  note.move(note.line(2).from);
  note.move(note.line(5).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [1, 3]);
});

test("a selection on a sibling header or inside its body vetoes folding it", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(sample, ends);
  tick(80);
  for (const n of [1, 2]) {
    note.edit(2, "!");
    note.view.dispatch({ selection: selection([cursor(note.line(3).from), cursor(note.line(n).from)]) });
    await Promise.resolve();
    assert.deepEqual(note.folded(), []);
  }
});

test("collapsed mode applies rules, skips literals and preserves eligible nested ranges", async t => {
  const rules = { headings: { n: 1 }, bullets: { enabled: false }, numbers: { mode: "absolute", n: 2 } };
  const { open, tick } = await setup(t, { settings: { rules } });
  const text = "---\n# YAML\n---\n### Heading\n- bullet\n  1. xxx\n    child\n#### Deep\n~~~\n# code\n~~~\nend";
  const note = open(text, { 1: 3, 2: 3, 4: 12, 5: 7, 6: 7, 8: 12, 9: 11, 10: 11 }, { initial: [4, 5] });
  tick(80);
  assert.deepEqual(note.folded(), [6, 8]);
  assert.deepEqual(note.view.state.queries, [6, 7, 8, 12]);
});

test("edit-triggered rule uses the old sibling's kind and depth, not its child or destination", async t => {
  const { open, tick, plugin } = await setup(t, { settings: { onOpen: "expanded", rules: { numbers: { n: 1 } } } });
  const note = open("### H\n- list\n  1. xxx\n    child\n  * peer", { 3: 4 });
  tick(80);
  const leave = async () => {
    note.edit(4, "!");
    note.move(note.line(5).from);
    await Promise.resolve();
  };
  await leave();
  assert.deepEqual(note.folded(), []);
  const rule = plugin.settings.rules.numbers;
  rule.mode = "absolute";
  rule.enabled = false;
  await leave();
  assert.deepEqual(note.folded(), []);
  rule.enabled = true;
  await leave();
  assert.deepEqual(note.folded(), [3]);
});

test("Expand all removes existing folds and stale pins", async t => {
  const { open, tick, plugin } = await setup(t, { ...expanded, files: { "note.md": { pins: [0], folded: [sample.indexOf("# B")] } } });
  const note = open(sample, ends, { initial: [1, 3] });
  tick(80);
  assert.deepEqual(note.folded(), []);
  assert.deepEqual(plugin.files["note.md"], { pins: [], folded: [] });
});

test("remember restores only saved native ranges, keeps first-seen file state and skips existing tabs", async t => {
  const owner = { file: { path: "existing.md" }, editor: { cm: {} } };
  const data = { settings: { onOpen: "remember" }, files: { "note.md": { pins: [0], folded: [0, sample.indexOf("# B"), 999] } } };
  const { open, tick } = await setup(t, data, [{ view: owner }]);
  const known = open(sample, ends, { initial: [5] });
  const unknown = open(sample, ends, { path: "other.md", initial: [1] });
  const existing = open(sample, ends, { owner, initial: [5] });
  tick(80);
  assert.deepEqual(known.folded(), [3]);
  assert.deepEqual([...known.session.pins], [0]);
  assert.deepEqual(unknown.folded(), [1]);
  assert.deepEqual(existing.transactions, []);
});

test("early editing cancels pending open; closing before initialization cancels the timer", async t => {
  const { open, tick } = await setup(t);
  const edited = open(sample, ends);
  const closed = open(sample, ends, { path: "other.md" });
  edited.edit(1, "!");
  closed.session.destroy();
  tick(100);
  assert.deepEqual(edited.folded(), []);
  assert.deepEqual(closed.transactions, []);
});

test("an early arrow cancels open even when auto-expand is off or inverted", async t => {
  const { open, tick, plugin } = await setup(t, { settings: { autoExpand: false, modifier: "Alt" } });
  const plain = open(sample, ends);
  plain.arrow("ArrowDown");
  plugin.settings.autoExpand = true;
  const inverted = open(sample, ends, { path: "other.md" });
  inverted.arrow("ArrowDown", { altKey: true });
  tick(80);
  assert.deepEqual(plain.folded(), []);
  assert.deepEqual(inverted.folded(), []);
});

const peekText = "intro\n- UR\n  - request\n- SR\n  - latency";
const peekEnds = { 2: 3, 4: 5 };

test("down through UR keeps it open, then restores UR and expands SR in one transaction", async t => {
  const { open, tick } = await setup(t);
  const note = open(peekText, peekEnds);
  tick(80);
  assert.deepEqual(note.folded(), [2, 4]);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [4]);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.equal(note.view.state.selection.main.head, note.line(3).from);
  assert.deepEqual(note.folded(), [4]);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2]);
  assert.equal(note.transactions.at(-1).effects.length, 2);
  assert.equal(note.transactions.at(-1).annotations.value, "peek");
  assert.equal(note.view.state.selection.main.head, note.line(4).from);
  note.move(note.line(1).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 4]);
});

test("moving up to the UR header keeps it open; moving above it restores the fold", async t => {
  const { open, tick } = await setup(t);
  const note = open(peekText, peekEnds);
  tick(80);
  note.arrow("ArrowDown");
  await Promise.resolve();
  note.move(note.line(3).to);
  await Promise.resolve();
  note.arrow("ArrowUp");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [4]);
  note.arrow("ArrowUp");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 4]);
});

test("manual fold ends a peek and manual unfold keeps UR open on leaving after an edit", async t => {
  const { open, tick, plugin } = await setup(t);
  const note = open(peekText, peekEnds);
  tick(80);
  note.arrow("ArrowDown");
  await Promise.resolve();
  note.manual(2, true);
  assert.equal(note.session.peeks.size, 0);
  note.manual(2, false);
  note.edit(3, "!");
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  assert.deepEqual(plugin.files["note.md"].pins, [note.line(2).from]);
});

test("inverted modifier suppresses SR expansion without blocking UR restoration", async t => {
  const { open, tick } = await setup(t, { settings: { modifier: "Ctrl" } });
  const note = open(peekText, peekEnds);
  tick(80);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [4]);
  note.move(note.line(3).from);
  assert.equal(note.arrow("ArrowDown", { ctrlKey: true }), true);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 4]);
  assert.equal(note.view.state.selection.main.head, note.line(4).from);
});

test("a peek maps across an unrelated edit and restores its fold regardless of threshold", async t => {
  const { open, tick } = await setup(t, { settings: { rules: { bullets: { n: 1 } } } });
  const note = open(peekText, peekEnds);
  tick(80);
  note.manual(2, true);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  note.edit(1, "!");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2]);
});

test("editing a peek promotes it: only an eligible sibling folds on leave", async t => {
  const { open, tick, plugin } = await setup(t, { settings: { onOpen: "expanded" } });
  for (const n of [1, 0]) {
    plugin.settings.rules.bullets.n = n;
    const note = open(peekText, peekEnds, { path: `peek-${n}.md` });
    tick(80);
    note.manual(2, true);
    note.arrow("ArrowDown");
    await Promise.resolve();
    assert.equal(note.session.peeks.size, 1);
    note.edit(3, "!");
    assert.equal(note.session.peeks.size, 0);
    note.move(note.line(4).from);
    await Promise.resolve();
    assert.deepEqual(note.folded(), n === 0 ? [2] : []);
    if (n === 0) assert.equal(note.transactions.at(-1).annotations.value, "sibling");
  }
});

test("a pinned child delays peek restoration without removing the parent peek", async t => {
  const { open, tick } = await setup(t);
  const note = open("intro\n- parent\n  - child\n    body\n- peer", { 2: 4, 3: 4 });
  tick(80);
  note.arrow("ArrowDown");
  await Promise.resolve();
  note.manual(3, false);
  note.move(note.line(5).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), []);
  note.manual(3, true);
  note.move(note.line(1).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 3]);
});

test("arrow navigation obeys toggle, Ctrl+Up/Down and both hotkey commands invert", async t => {
  const { open, tick, commands, plugin } = await setup(t);
  const note = open(sample, ends, { at: 2 });
  tick(80);
  assert.deepEqual(note.folded(), [3, 5]);
  assert.equal(note.arrow("ArrowDown"), false);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5]);
  note.manual(3, true);
  plugin.settings.modifier = "Ctrl";
  note.move(note.line(4).from);
  assert.equal(note.arrow("ArrowUp", { ctrlKey: true }), true);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3, 5]);
  commands["toggle-auto-expand"].callback();
  note.move(note.line(2).from);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3, 5]);
  note.move(note.line(2).from);
  assert.equal(note.arrow("ArrowDown", { ctrlKey: true }), true);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5]);
  note.manual(3, true);
  note.move(note.line(4).from);
  commands["invert-up"].editorCallback(note.owner.editor);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5]);
  note.move(note.line(4).from);
  commands["invert-down"].editorCallback(note.owner.editor);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
  assert.deepEqual(plugin.files["note.md"].pins, []);
});

test("horizontal arrows expand on landing; only the configured single modifier is intercepted", async t => {
  const { open, tick, plugin } = await setup(t);
  const note = open(sample, ends, { at: 2 });
  tick(80);
  note.move(note.line(2).to);
  note.arrow("ArrowRight");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5]);
  note.move(note.line(6).from);
  note.arrow("ArrowLeft");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [3]);
  note.move(note.line(5).from);
  note.arrow("ArrowLeft"); // far edge of the line 3-4 placeholder
  await Promise.resolve();
  assert.deepEqual(note.folded(), [5]);
  assert.equal(note.view.state.selection.main.head, note.line(3).to);
  for (const key of ["Alt", "Shift", "Meta"]) {
    plugin.settings.modifier = key;
    const props = { [key.toLowerCase() + "Key"]: true };
    assert.equal(note.arrow("ArrowRight", props), true);
    assert.equal(note.arrow("ArrowLeft", { ...props, ctrlKey: true }), false);
  }
});

const tree = "# A\n- list\n  1. task\n     body\n# B\n### section\n- item\n  body";
const treeEnds = { 1: 4, 2: 4, 3: 4, 5: 8, 6: 8, 7: 8 };
const treeFolds = [1, 2, 3, 5, 6, 7];

test("Collapse all includes hidden descendants, moves the cursor to the outer header and Expand all clears every range", async t => {
  const { open, tick, plugin } = await setup(t, expanded);
  const note = open(tree, treeEnds, { at: 8 });
  tick(80);
  note.manual(1, true);
  for (const rule of Object.values(plugin.settings.rules)) rule.enabled = false;
  note.command("collapse-all");
  assert.deepEqual(note.folded(), treeFolds);
  assert.equal(note.view.state.selection.main.head, note.line(5).to);
  assert.equal(note.transactions.at(-1).annotations.value, "toolbar");
  assert.equal(note.transactions.at(-1).effects.length, 5);
  assert.equal(note.transactions.at(-1).scrollIntoView, true);
  note.command("expand-all");
  assert.deepEqual(note.folded(), []);
  assert.deepEqual(plugin.files["note.md"], { folded: [], pins: [] });
});

test("level commands collapse absolute depths 3 → 2 → 1 and expand 1 → 2 → 3 across mixed trees", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(tree, treeEnds, { at: 4 });
  tick(80);
  const levels = [[3, 7], [2, 3, 6, 7], treeFolds];
  for (const folded of levels) {
    note.command("collapse-one-level");
    assert.deepEqual(note.folded(), folded);
    assert.equal(note.view.state.selection.main.head, note.line(folded[0]).to);
  }
  note.command("collapse-one-level");
  assert.deepEqual(note.folded(), treeFolds);
  for (const folded of [levels[1], levels[0], [], []]) {
    note.command("expand-one-level");
    assert.deepEqual(note.folded(), folded);
  }
  assert.equal(note.transactions.length, 6);
  assert.ok(note.transactions.every(tr => tr.annotations.value === "toolbar"));
});

test("level actions skip hidden unfolded descendants and select just the shallowest visible folds", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(tree, treeEnds);
  tick(80);
  note.manual(1, true);
  note.manual(7, true);
  note.command("collapse-one-level");
  assert.deepEqual(note.folded(), [1, 6, 7]);
  note.command("expand-one-level");
  assert.deepEqual(note.folded(), [6, 7]);
  note.command("expand-one-level");
  assert.deepEqual(note.folded(), [7]);
});

test("explicit collapses exclude YAML and fences, while Expand all removes native literal folds too", async t => {
  const { open, tick } = await setup(t, expanded);
  const text = "---\n# YAML\n---\n# H\n~~~\n# code\n~~~\n- item\n  child";
  const note = open(text, { 1: 3, 2: 3, 4: 9, 5: 7, 6: 7, 8: 9 });
  tick(80);
  note.command("collapse-one-level");
  assert.deepEqual(note.folded(), [8]);
  note.command("collapse-all");
  assert.deepEqual(note.folded(), [4, 8]);
  note.manual(1, true);
  note.manual(5, true);
  note.command("expand-all");
  assert.deepEqual(note.folded(), []);
});

test("explicit collapse moves only selections covering a folded body and preserves the primary cursor", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(sample, ends);
  tick(80);
  note.view.dispatch({ selection: selection([cursor(note.line(1).to), cursor(note.line(4).to), cursor(note.line(5).from)], 1) });
  note.command("collapse-all");
  const { ranges, main } = note.view.state.selection;
  assert.deepEqual(ranges.map(r => r.head), [note.line(1).to, note.line(3).to, note.line(5).from]);
  assert.equal(main.head, note.line(3).to);
});

test("explicit actions clear peeks, remove only targeted pins and persist the resulting folds for Remember", async t => {
  const { open, tick, saved, plugin } = await setup(t, { settings: { onOpen: "remember" } });
  const note = open(tree, treeEnds, { initial: treeFolds });
  tick(80);
  note.arrow("ArrowRight");
  await Promise.resolve();
  assert.deepEqual([...note.session.peeks], [0]);
  note.command("expand-one-level");
  assert.equal(note.session.peeks.size, 0);
  note.move(note.line(5).from);
  await Promise.resolve();
  assert.deepEqual(note.folded(), [2, 3, 6, 7]);
  note.manual(2, false);
  note.manual(3, false);
  note.move(note.line(5).to);
  note.arrow("ArrowRight");
  await Promise.resolve();
  assert.deepEqual([...note.session.peeks], [note.line(6).from]);
  note.command("collapse-one-level");
  assert.equal(note.session.peeks.size, 0);
  assert.deepEqual(note.folded(), [3, 7]);
  assert.deepEqual([...note.session.pins], [note.line(2).from]);
  note.command("collapse-all");
  assert.deepEqual([...note.session.pins], []);
  note.command("expand-one-level");
  tick(300);
  await plugin.writes;
  const expected = [2, 3, 6, 7];
  const record = saved.at(-1).files["note.md"];
  assert.deepEqual(record.pins, []);
  assert.deepEqual(record.folded.toSorted((a, b) => a - b), expected.map(n => note.line(n).from));
  const reopened = open(tree, treeEnds);
  tick(80);
  assert.deepEqual(reopened.folded(), expected);
});

test("Expand all and Collapse all end transient peeks and win over pending file-open policy", async t => {
  const { open, tick } = await setup(t);
  const note = open(peekText, peekEnds);
  note.command("expand-all");
  tick(80);
  assert.deepEqual(note.folded(), []);
  for (const id of ["expand-all", "collapse-all"]) {
    note.command("collapse-all");
    note.move(0);
    note.arrow("ArrowDown");
    await Promise.resolve();
    assert.equal(note.session.peeks.size, 1);
    note.command(id);
    assert.equal(note.session.peeks.size, 0);
    note.move(0);
    await Promise.resolve();
    assert.deepEqual(note.folded(), id === "expand-all" ? [] : [2, 4]);
  }
});

const reading = "# Root\n## One\n### Alpha\nbody\n### Beta\nbody\n## Two\nbody";
const readingEnds = { 1: 8, 2: 6, 3: 4, 5: 6, 7: 8 };

test("Next and Previous fold step visit exactly one open DFS path, stopping at both ends", async t => {
  const { open, tick, plugin } = await setup(t);
  const note = open(reading, readingEnds);
  tick(80);
  for (const rule of Object.values(plugin.settings.rules)) rule.enabled = false;
  const states = [
    [null, [1, 2, 3, 5, 7]],
    [1, [2, 3, 5, 7]],
    [2, [3, 5, 7]],
    [3, [5, 7]],
    [5, [3, 7]],
    [7, [2, 3, 5]]
  ];
  const step = (id, index) => {
    const before = note.transactions.length;
    note.command(id);
    assert.equal(note.transactions.length, before + 1);
    const tr = note.transactions.at(-1);
    assert.equal(tr.annotations.value, "toolbar");
    const [header, folded] = states[index];
    assert.deepEqual(note.folded(), folded);
    if (header) {
      assert.equal(tr.scrollIntoView, true);
      assert.deepEqual(note.view.state.selection.ranges, [cursor(note.line(header).from)]);
    }
    assert.deepEqual(plugin.files["note.md"].pins, []);
    assert.equal(note.session.peeks.size, 0);
  };
  assert.deepEqual(note.folded(), states[0][1]);
  for (let i = 1; i < states.length; i++) step("next-fold-step", i);
  assert.equal(note.transactions.at(-1).effects.length, 3);
  const end = note.transactions.length;
  note.command("next-fold-step");
  assert.equal(note.transactions.length, end);
  for (let i = states.length - 2; i >= 0; i--) step("previous-fold-step", i);
  note.command("previous-fold-step");
  await Promise.resolve();
  assert.equal(note.transactions.length, end + states.length - 1);
});

test("non-canonical level expansion resumes at the first visible fold or before the last unfolded block", async t => {
  const { open, tick } = await setup(t);
  const note = open(tree, treeEnds);
  tick(80);
  note.command("expand-one-level"); // Two roots open.
  note.command("next-fold-step");
  assert.deepEqual(note.folded(), [3, 5, 6, 7]);
  assert.equal(note.view.state.selection.main.head, note.line(2).from);
  note.command("collapse-all");
  note.command("expand-one-level");
  note.command("previous-fold-step");
  assert.deepEqual(note.folded(), [5, 6, 7]);
  assert.equal(note.view.state.selection.main.head, note.line(3).from);
  note.command("expand-all");
  const before = note.transactions.length;
  note.command("next-fold-step");
  assert.equal(note.transactions.length, before);
  note.command("previous-fold-step");
  assert.deepEqual(note.folded(), [1, 2, 3, 7]);
  assert.equal(note.view.state.selection.main.head, note.line(6).from);
});

test("a folded ancestor with open descendants is not a canonical path; no foldable blocks means no step", async t => {
  const { open, tick } = await setup(t, expanded);
  const note = open(reading, readingEnds);
  const empty = open("plain text", {}, { path: "empty.md" });
  tick(80);
  note.manual(1, true);
  note.command("next-fold-step");
  assert.deepEqual(note.folded(), [2, 3, 5, 7]);
  assert.equal(note.view.state.selection.main.head, 0);
  empty.command("previous-fold-step");
  empty.command("next-fold-step");
  assert.deepEqual(empty.transactions, []);
});

test("steps skip literals and nonfoldable parents, retaining the nearest foldable ancestor", async t => {
  const { open, tick } = await setup(t, expanded);
  const text = "---\n# YAML\n---\n# Root\n~~~\n# Code\n~~~\n- parent\n  - child\n    body\n# Other\nbody";
  const note = open(text, { 1: 3, 2: 3, 4: 10, 5: 7, 6: 7, 9: 10, 11: 12 });
  tick(80);
  note.command("collapse-all");
  note.manual(1, true);
  note.manual(5, true);
  note.command("next-fold-step");
  assert.deepEqual(note.folded(), [1, 5, 9, 11]);
  note.command("next-fold-step");
  assert.deepEqual(note.folded(), [1, 5, 11]);
  assert.equal(note.view.state.selection.main.head, note.line(9).from);
  note.command("next-fold-step");
  assert.deepEqual(note.folded(), [1, 4, 5, 9]);
  assert.equal(note.view.state.selection.main.head, note.line(11).from);
});

test("Previous to all folded rescues an interior cursor to the first header but leaves a safe cursor alone", async t => {
  const { open, tick } = await setup(t);
  const note = open(peekText, peekEnds);
  tick(80);
  note.command("next-fold-step");
  note.move(note.line(3).to);
  note.command("previous-fold-step");
  assert.deepEqual(note.folded(), [2, 4]);
  assert.equal(note.view.state.selection.main.head, note.line(2).from);
  assert.equal(note.transactions.at(-1).scrollIntoView, true);
  note.command("next-fold-step");
  note.move(0);
  note.command("previous-fold-step");
  assert.equal(note.view.state.selection.main.head, 0);
  assert.equal(note.transactions.at(-1).scrollIntoView, false);
});

test("a pending arrow peek cannot undo Previous fold step on the same header", async t => {
  const { open, tick } = await setup(t);
  const note = open(reading, readingEnds);
  tick(80);
  note.command("next-fold-step");
  note.arrow("ArrowRight");
  note.command("previous-fold-step");
  await Promise.resolve();
  assert.deepEqual(note.folded(), [1, 2, 3, 5, 7]);
  assert.equal(note.session.peeks.size, 0);
  assert.equal(note.transactions.at(-1).annotations.value, "toolbar");
});

test("step commands clear peeks and just the pins they fold, then persist the new path", async t => {
  const { open, tick, plugin, saved } = await setup(t, { settings: { onOpen: "remember" } });
  const note = open(reading, readingEnds, { initial: [1, 2, 3, 5, 7] });
  tick(80);
  note.manual(1, false);
  note.arrow("ArrowDown");
  await Promise.resolve();
  assert.equal(note.session.peeks.size, 1);
  note.manual(3, false);
  note.command("next-fold-step");
  await Promise.resolve();
  assert.equal(note.session.peeks.size, 0);
  assert.deepEqual(note.folded(), [3, 7]);
  assert.deepEqual([...note.session.pins], [0]);
  tick(300);
  await plugin.writes;
  const record = saved.at(-1).files["note.md"];
  assert.deepEqual(record.pins, [0]);
  assert.deepEqual(record.folded.toSorted((a, b) => a - b), [note.line(3).from, note.line(7).from]);
});

function displaySettings(plugin) {
  const settings = plugin.tab.containerEl = {
    groups: [],
    createDiv(options) {
      const group = { ...options, root: this };
      this.groups.push(group);
      return group;
    },
    empty() {
      for (const key of Object.keys(this)) if (this[key] instanceof Setting) delete this[key];
      this.groups = [];
    }
  };
  plugin.tab.display();
  return settings;
}

test("header button settings nest enabled groups and prepend their action icons", async t => {
  const { plugin } = await setup(t);
  const settings = displaySettings(plugin);
  assert.equal(settings.groups.length, 2);
  settings["Level buttons"].change(true);
  const groups = [
    ["Global", [["Expand all", "unfold-vertical"], ["Collapse all", "fold-vertical"]]],
    ["Level", [["Expand one level", "square-plus"], ["Collapse one level", "square-minus"]]],
    ["Step", [["Previous step", "step-back"], ["Next step", "step-forward"]]]
  ];
  assert.equal(settings.groups.length, 3);
  for (const [index, [name, actions]] of groups.entries()) {
    const group = settings.groups[index];
    assert.equal(group.cls, "sf-setting-group");
    assert.equal(settings[`${name} buttons`].container, settings);
    assert.equal(Object.values(group).filter(value => value instanceof Setting).length, 2);
    for (const [label, icon] of actions) {
      const row = settings[label];
      assert.equal(row.container, group);
      assert.deepEqual(row.nameEl.children, [{ cls: "sf-setting-icon", icon }, label]);
      assert.equal(settings[`${name} — ${label}`], undefined);
    }
  }
  settings["Global buttons"].change(false);
  assert.equal(settings.groups.length, 2);
  assert.equal(settings["Expand all"], undefined);
  assert.equal(settings["Collapse all"], undefined);
  await plugin.onunload();
});

test("native view actions deduplicate, target their own pane, toggle live in order and clean up", async t => {
  const first = new MarkdownView(), second = new MarkdownView();
  const leaves = [{ view: first }, { view: {} }];
  const { open, events, commands, plugin, tick, saved } = await setup(t, expanded, leaves);
  const icons = ["unfold-vertical", "fold-vertical", "step-back", "step-forward"];
  const names = ["Expand all", "Collapse all", "Previous step", "Next step"];
  assert.deepEqual(first.buttons.map(b => b.icon), icons);
  assert.deepEqual(first.buttons.map(b => b.name), names);
  assert.equal(commands["previous-fold-step"].name, "Previous fold step");
  assert.equal(commands["next-fold-step"].name, "Next fold step");
  for (const name of ["Expand all", "Collapse all", "Expand one level", "Collapse one level"]) {
    assert.equal(commands[name.toLowerCase().replaceAll(" ", "-")].name, name);
  }
  const a = open(tree, treeEnds, { owner: first });
  const b = open(tree, treeEnds, { owner: second, path: "second.md" });
  tick(80);
  leaves.push({ view: second });
  for (const event of ["layout-change", "active-leaf-change", "file-open", "layout-change"]) events[event]();
  for (const view of [first, second]) assert.deepEqual(view.buttons.map(b => b.icon), icons);
  first.click("Collapse all");
  assert.deepEqual(a.folded(), treeFolds);
  assert.deepEqual(b.folded(), []);
  first.click("Next step");
  assert.deepEqual(a.folded(), [2, 3, 5, 6, 7]);
  first.click("Previous step");
  assert.deepEqual(a.folded(), treeFolds);
  assert.deepEqual(b.folded(), []);
  const settings = displaySettings(plugin);
  assert.equal(settings["Header buttons"].heading, true);
  assert.equal(settings["Global buttons"].value, true);
  assert.equal(settings["Level buttons"].value, false);
  assert.equal(settings["Step buttons"].value, true);
  assert.equal(settings["Expand one level"], undefined);
  settings["Level buttons"].change(true);
  const all = [...icons.slice(0, 2), "square-plus", "square-minus", ...icons.slice(2)];
  const check = wanted => {
    for (const view of [first, second]) assert.deepEqual(view.visible().map(b => b.icon), wanted);
  };
  check(all);
  first.click("Expand one level");
  assert.deepEqual(a.folded(), [2, 3, 6, 7]);
  first.click("Expand all");
  first.click("Collapse one level");
  assert.deepEqual(a.folded(), [3, 7]);
  settings["Global buttons"].change(false);
  check(all.slice(2));
  settings["Step buttons"].change(false);
  check(all.slice(2, 4));
  settings["Level buttons"].change(false);
  events["active-leaf-change"]();
  check([]);
  b.command("collapse-all");
  assert.deepEqual(b.folded(), treeFolds);
  b.command("next-fold-step");
  assert.deepEqual(b.folded(), [2, 3, 5, 6, 7]);
  settings["Step buttons"].change(true);
  settings["Level buttons"].change(true);
  settings["Global buttons"].change(true);
  check(all);
  leaves.pop();
  events["layout-change"]();
  assert.deepEqual(second.visible(), []);
  settings["Level buttons"].change(false);
  await plugin.onunload();
  assert.deepEqual(first.visible(), []);
  assert.equal(saved.at(-1).settings.showLevelButtons, false);
});

test("legacy group values survive migration; each button toggle updates all panes and survives its master switch", async t => {
  const views = [new MarkdownView(), new MarkdownView()];
  const data = { settings: { showGlobalButtons: false, showLevelButtons: true } };
  const { plugin, events, saved } = await setup(t, data, views.map(view => ({ view })));
  const settings = displaySettings(plugin);
  const rows = [
    ["Global", "Expand all", "showExpandAll"], ["Global", "Collapse all", "showCollapseAll"],
    ["Level", "Expand one level", "showExpandLevel"], ["Level", "Collapse one level", "showCollapseLevel"],
    ["Step", "Previous step", "showStepPrev"], ["Step", "Next step", "showStepNext"]
  ];
  const check = expected => {
    for (const view of views) assert.deepEqual(view.visible().map(b => b.name), expected.map(row => row[1]));
  };
  check(rows.slice(2));
  assert.equal(settings["Expand all"], undefined);
  settings["Global buttons"].change(true);
  check(rows);
  for (const [group, name, key] of rows) {
    const label = name;
    const master = `${group} buttons`;
    assert.equal(settings[label].value, true);
    settings[label].change(false);
    assert.equal(plugin.settings[key], false);
    const others = rows.filter(row => row[1] !== name);
    check(others);
    settings[master].change(false);
    assert.equal(settings[label], undefined);
    check(rows.filter(row => row[0] !== group));
    settings[master].change(true);
    assert.equal(settings[label].value, false);
    events["layout-change"]();
    check(others);
    settings[label].change(true);
    check(rows);
  }
  settings["Expand all"].change(false);
  settings["Collapse one level"].change(false);
  settings["Previous step"].change(false);
  check([rows[1], rows[2], rows[5]]);
  await plugin.onunload();
  check([]);
  assert.equal(saved.at(-1).settings.showStepPrev, false);
  assert.equal(saved.at(-1).settings.showLevelButtons, true);
});

test("Reading view actions ignore absent or inactive CM editors and honor saved button visibility", async t => {
  const view = new MarkdownView();
  view.mode = "preview";
  const { open, tick } = await setup(t, { settings: { onOpen: "expanded", showLevelButtons: false, showStepPrev: false } }, [{ view }]);
  assert.deepEqual(view.visible().map(b => b.name), ["Expand all", "Collapse all", "Next step"]);
  view.click("Collapse all");
  const note = open(sample, ends, { owner: view });
  tick(80);
  view.click("Collapse all");
  note.command("collapse-one-level");
  assert.deepEqual(note.transactions, []);
  view.mode = "source";
  view.click("Collapse all");
  assert.deepEqual(note.folded(), [1, 3, 5]);
});

test("300 ms debounce coalesces changes; unload flushes behind the in-flight save", async t => {
  const { plugin, open, tick, saved } = await setup(t);
  let release;
  plugin.saveData = data => { saved.push(data); if (saved.length === 1) return new Promise(resolve => { release = resolve; }); };
  const note = open(sample, ends);
  tick(80);
  note.manual(1, false);
  tick(200);
  note.manual(3, false);
  tick(299);
  await Promise.resolve();
  assert.equal(saved.length, 0);
  tick(1);
  await Promise.resolve();
  assert.equal(saved.length, 1);
  note.manual(5, false);
  const flushed = plugin.onunload();
  await Promise.resolve();
  assert.equal(saved.length, 1);
  release();
  await flushed;
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0].files["note.md"].folded, [note.line(5).from]);
  assert.deepEqual(saved[1].files["note.md"].folded, []);
  assert.equal(saved[1].files["note.md"].pins.length, 3);
});
