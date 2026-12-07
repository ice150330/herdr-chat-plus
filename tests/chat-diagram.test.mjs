import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { detectDiagram, tokenizeDiagramLine, parseDiagram } from "../mods/chat/diagram.js";

test("detectDiagram identifies Unicode architecture, sequence, and tree diagrams accurately", () => {
  const arch = [
    "┌──────────────┐   [IPC]   ┌──────────────┐",
    "│  Chat View   │ ────────▶ │  Herdr Core  │",
    "└──────────────┘           └──────────────┘",
    "        │                          │",
    "        ▼                          ▼",
    "┌──────────────┐           ┌──────────────┐",
    "│  QuickJS UI  │           │   PTY / hc   │",
    "└──────────────┘           └──────────────┘",
  ].join("\n");
  const archMeta = detectDiagram(arch, "");
  assert.equal(archMeta?.kind, "architecture");
  assert.equal(archMeta?.label, "Architecture Diagram");
  assert.equal(archMeta?.lineCount, 8);

  const seq = [
    "User           Chat UI          Agent TUI",
    "  │               │                 │",
    "  │─── click ────▶│                 │",
    "  │               │─── hc keys ────▶│",
    "  │               │◀── re-read ─────│",
    "  │               │                 │",
  ].join("\n");
  const seqMeta = detectDiagram(seq, "text");
  assert.equal(seqMeta?.kind, "sequence");
  assert.equal(seqMeta?.label, "Sequence Diagram");

  const tree = [
    "mods/chat/",
    "├── main.js",
    "├── display.js",
    "└── diagram.js",
  ].join("\n");
  const treeMeta = detectDiagram(tree, "");
  assert.equal(treeMeta?.kind, "tree");
  assert.equal(treeMeta?.label, "Structure Tree");

  const asciiBox = [
    "+----------+      +----------+",
    "|  Client  | ---> |  Server  |",
    "+----------+      +----------+",
  ].join("\n");
  const asciiMeta = detectDiagram(asciiBox, "");
  assert.equal(asciiMeta?.kind, "architecture");
});

test("detectDiagram never misclassifies code, shell transcripts, or Markdown tables", () => {
  const jsCode = [
    "const fn = (a) => {",
    "  if (a > 0) return a -> 1;",
    "  return 0;",
    "};",
  ].join("\n");
  assert.equal(detectDiagram(jsCode, "js"), null);
  assert.equal(detectDiagram(jsCode, "typescript"), null);

  const shellTranscript = [
    "$ ls -la",
    "$ git status",
    "$ echo a -> b",
  ].join("\n");
  assert.equal(detectDiagram(shellTranscript, ""), null);

  const mdTable = [
    "| Name | Value |",
    "| --- | --- |",
    "| A | 1 |",
    "| B | 2 |",
  ].join("\n");
  assert.equal(detectDiagram(mdTable, ""), null);

  assert.equal(detectDiagram("A -> B", ""), null);
});

test("tokenizeDiagramLine separates boxes, arrows, badges, notes, and text without losing characters", () => {
  const line = "│  Client  │ ──▶ [HTTP] API Server (500ms)";
  const tokens = tokenizeDiagramLine(line);
  assert.equal(tokens.map((t) => t.text).join(""), line);
  assert.ok(tokens.some((t) => t.kind === "box" && t.text === "│"));
  assert.ok(tokens.some((t) => t.kind === "arrow" && t.text.includes("──▶")));
  assert.ok(tokens.some((t) => t.kind === "badge" && t.text === "[HTTP]"));
  assert.ok(tokens.some((t) => t.kind === "note" && t.text === "(500ms)"));
  assert.ok(tokens.some((t) => t.kind === "text" && t.text.includes("API Server")));
});

test("Chat.reply renders ASCII diagrams as Blueprint cards with Raw/Expand/Copy and no Play button", () => {
  const source = readFileSync(new URL("../mods/chat/main.js", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?;\n/gm, "")
    .replace("export default class Chat", "class Chat");
  const elements = new Map();
  function element() {
    const state = { id: null, click: null };
    const proxy = new Proxy({}, {
      get(_t, key) {
        if (key === "__state") return state;
        return (...args) => {
          if (key === "id") { state.id = args[0]; elements.set(args[0], state); }
          else if (key === "when" && args[0]) args[1](proxy);
          else if (key === "on_click") state.click = args[0];
          return proxy;
        };
      },
    });
    return proxy;
  }
  const overlayCalls = [];
  const Chat = runInNewContext(source + "\nChat", {
    View: class {},
    appWindow: () => ({ platform: "macos" }),
    div: element,
    v_flex: element,
    h_flex: element,
    svg: element,
    TextView: { html: element, markdown: element },
    settings: () => ({ dark: true, font_family: "Menlo" }),
    splitMarkdownTables: (md) => [{ md }],
    parseDiagram,
    openOverlay: (cfg) => overlayCalls.push(cfg),
  });

  const view = Object.assign(Object.create(Chat.prototype), {
    open: new Set(),
    copied: null,
    markdown: () => element(),
    shellPane: () => null,
  });

  const entry = {
    key: "e1",
    kind: "assistant",
    text: [
      "架构如下：",
      "```",
      "┌────────┐   ──▶   ┌────────┐",
      "│  Agy   │         │  Chat  │",
      "└────────┘         └────────┘",
      "```",
    ].join("\n"),
  };

  view.reply(entry, {});
  assert.ok(elements.has("diag-card-e1-1"));
  assert.ok(elements.has("diag-scroll-e1-1"));
  assert.ok(elements.has("diag-mode-e1-1"));
  assert.ok(elements.has("diag-expand-e1-1"));
  assert.ok(elements.has("copy-e1-1"));
  assert.equal(elements.has("play-e1-1"), false);

  // Clicking Expand opens the wide chat-file diagram overlay.
  elements.get("diag-expand-e1-1").click({}, { notify() {} });
  assert.equal(overlayCalls.length, 1);
  assert.equal(overlayCalls[0].mod, "chat-file");
  assert.equal(overlayCalls[0].props.diagram, true);

  // Clicking Raw toggles to selectable <pre> view.
  elements.clear();
  view.open.add("diag-raw-e1-1");
  view.reply(entry, {});
  assert.ok(elements.has("diag-pre-e1-1"));

  // Regular code block renders inside a rounded code-card with header bar and syntax language.
  elements.clear();
  const mdCalls = [];
  view.markdown = (id, text) => { mdCalls.push({ id, text }); return element(); };
  view.reply({ key: "e2", kind: "assistant", text: "示例：\n```ts\nconst ok = true;\n```" }, {});
  assert.ok(elements.has("code-card-e2-1"));
  assert.ok(elements.has("copy-e2-1"));
  assert.ok(elements.has("play-e2-1"));
  assert.ok(mdCalls.some((c) => c.id === "e2-1" && c.text.startsWith("```ts\n")));
});

test("parseDiagram builds exact column-aligned box walls across rows even with CJK labels", () => {
  const sample = [
    "┌──────────────────────┐    [Expand]   ┌──────────────────────┐",
    "│  chat-file Zoom View │ ◀──────────── │  Chat Blueprint Card │",
    "│   (9px–22px · X/Y)   │               │  (Raw · Copy · X轴)  │",
    "└──────────────────────┘               └──────────────────────┘",
  ].join("\n");
  const parsed = parseDiagram(sample, "");
  assert.equal(parsed.rows.length, 4);
  // All 4 rows must pin their left/right box walls to the exact same columns [0, 23, 39, 62].
  const vCols = (row) => row.vLines.map((v) => v.col);
  assert.deepEqual(vCols(parsed.rows[0]), [0, 23, 39, 62]);
  assert.deepEqual(vCols(parsed.rows[1]), [0, 23, 39, 62]);
  assert.deepEqual(vCols(parsed.rows[2]), [0, 23, 39, 62]);
  assert.deepEqual(vCols(parsed.rows[3]), [0, 23, 39, 62]);
});
