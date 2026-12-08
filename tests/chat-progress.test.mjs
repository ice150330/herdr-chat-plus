import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import {
  extractTasks,
  summarizeSessionChanges,
  formatTokens,
  projectSummary,
  parseQuotaFromScreen,
  formatResetCountdown,
  quotaSummary,
  extractSubagents,
} from "../mods/chat/progress.js";
import { foldThoughtProcess, buildLiveFocus } from "../mods/chat/display.js";
import { toolDetails } from "../mods/chat/activity.js";

test("extractTasks supports Claude TodoWrite, Codex update_plan, Agy update_steps, and TaskCreate/TaskUpdate", () => {
  const agyEntries = [
    {
      kind: "tools",
      items: [
        {
          name: "default_api:update_steps",
          input: {
            steps: [
              { title: "Design HUD", status: "done" },
              { title: "Implement card", status: "in_progress" },
              { title: "Verify screenshot", status: "pending" },
            ],
          },
        },
      ],
    },
  ];
  const agy = extractTasks(agyEntries);
  assert.equal(agy.done, 1);
  assert.equal(agy.inProgress, 1);
  assert.equal(agy.total, 3);
  assert.equal(agy.pct, 33);
  assert.deepEqual(
    agy.items.map((x) => [x.text, x.status]),
    [
      ["Design HUD", "completed"],
      ["Implement card", "in_progress"],
      ["Verify screenshot", "pending"],
    ],
  );

  // activity.js also classifies update_steps as Plan
  const detail = toolDetails(agyEntries[0].items[0]);
  assert.equal(detail.name, "Plan");
  assert.equal(detail.summary, "1/3 done");
  assert.equal(detail.todos.length, 3);

  // Codex update_plan
  const codex = extractTasks([
    {
      kind: "tools",
      items: [
        {
          name: "update_plan",
          input: JSON.stringify({
            explanation: "Rolling out changes",
            plan: [
              { step: "Inspect", status: "completed" },
              { step: "Deploy", status: "completed" },
            ],
          }),
        },
      ],
    },
  ]);
  assert.equal(codex.done, 2);
  assert.equal(codex.total, 2);
  assert.equal(codex.pct, 100);
  assert.equal(codex.explanation, "Rolling out changes");

  // Incremental TaskCreate / TaskUpdate
  const inc = extractTasks([
    {
      kind: "tools",
      items: [
        { name: "TaskCreate", input: { subject: "First task" } },
        { name: "TaskCreate", input: { subject: "Second task" } },
        { name: "TaskUpdate", input: { taskId: "1", status: "completed" } },
        { name: "TaskUpdate", input: { taskId: "2", status: "in_progress", activeForm: "Working on second" } },
      ],
    },
  ]);
  assert.equal(inc.done, 1);
  assert.equal(inc.inProgress, 1);
  assert.equal(inc.items[1].activeForm, "Working on second");
});

test("summarizeSessionChanges deduplicates paths and totals lines", () => {
  const changes = summarizeSessionChanges([
    {
      kind: "changes",
      files: [
        { path: "/repo/a.js", added: 10, removed: 2, diff: "+a" },
        { path: "/repo/b.js", added: 5, removed: 0, diff: "+b" },
      ],
    },
    {
      kind: "changes",
      files: [{ path: "/repo/a.js", added: 4, removed: 1, diff: "+a2" }],
    },
  ]);
  assert.equal(changes.count, 2);
  assert.equal(changes.added, 19);
  assert.equal(changes.removed, 3);
  assert.equal(changes.files.length, 2);
});

test("projectSummary formats workspace, branch, context usage, and status", () => {
  const summary = projectSummary({
    space: { name: "herdr-chat-plus", branch: "main" },
    pane: { cwd: "/Users/steve/Project/herdr-chat-plus", branch: "feat/hud" },
    term: { status: "working" },
    machine: null,
    agentLabel: "Antigravity",
    modelLabel: "4 Neon High",
    context: { used: 128000, window: 1000000 },
    changes: { count: 2, added: 40, removed: 5, files: [] },
    promptCount: 4,
    homeDir: "/Users/steve",
  });
  assert.equal(summary.name, "herdr-chat-plus");
  assert.equal(summary.displayCwd, "~/Project/herdr-chat-plus");
  assert.equal(summary.branch, "feat/hud");
  assert.equal(summary.machine, "Local");
  assert.equal(summary.isRemote, false);
  assert.deepEqual(summary.context, { used: 128000, window: 1000000, pct: 13 });
  assert.equal(formatTokens(128000), "128k");
  assert.equal(formatTokens(1000000), "1.0M");
});

test("Chat top-right HUD card renders project details, task steps, and toggles collapse", () => {
  const source = readFileSync(new URL("../mods/chat/main.js", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?;\n/gm, "")
    .replace("export default class Chat", "class Chat");

  const elements = new Map();
  function element() {
    const state = { children: [] };
    let proxy;
    proxy = new Proxy(state, {
      get: (_target, key) => (...args) => {
        if (key === "id") { state.id = args[0]; elements.set(args[0], state); }
        else if (key === "on_click") state.click = args[0];
        else if (key === "pl") state.pl = args[0];
        else if (key === "pr") state.pr = args[0];
        else if (key === "when") { if (args[0]) args[1](proxy); }
        else if (key === "child") state.children.push(args[0]);
        else if (key === "children") state.children.push(...args[0]);
        return proxy;
      },
    });
    return proxy;
  }

  let sidebarIsOpen = false;
  let liveTerminals = [];
  const runCalls = [];
  const Chat = runInNewContext(source + "\nChat", {
    View: class {},
    appWindow: () => ({ platform: "macos" }),
    div: element,
    v_flex: element,
    h_flex: element,
    spaces: () => [{ name: "herdr-chat-plus", branch: "main", active: true, tabs: [{ id: "tab1" }] }],
    terminals: () => liveTerminals,
    panes: () => [],
    home: () => "/Users/steve",
    qualifyAddress: (id) => id,
    machineOf: () => null,
    modelName: (_m, id) => id,
    layout: () => ({}),
    sidebarVisible: () => sidebarIsOpen,
    run: (cmd, args) => runCalls.push([cmd, args]),
    withPending: (shown) => shown,
    extractTasks,
    summarizeSessionChanges,
    formatTokens,
    projectSummary,
    parseQuotaFromScreen,
    quotaSummary,
    extractSubagents,
  });

  const view = Object.assign(Object.create(Chat.prototype), {
    dialog: false,
    off: 0,
    contentH: 900,
    viewH: 700,
    width: 1100,
    open: new Set(),
    t: { context: { used: 50000, window: 200000 } },
    pending: [],
    cachedTasks: {
      items: [
        { text: "Step A", status: "completed", activeForm: "" },
        { text: "Step B", status: "in_progress", activeForm: "" },
      ],
      done: 1,
      inProgress: 1,
      total: 2,
      pct: 50,
      explanation: "",
    },
    cachedSessionChanges: { count: 1, added: 12, removed: 3, files: [{ path: "/repo/a.js" }] },
    settle() {},
    shown: () => ({ start: 0, ents: [] }),
    streamShown: () => null,
    myPane: () => ({ tab: "tab1", cwd: "/Users/steve/Project/herdr-chat-plus", branch: "main" }),
    terminal: () => ({ status: "working" }),
    current: () => ({ kind: "agy", model: "Gemini 4 Neon", effort: null, cat: null }),
  });

  let openedFiles = null;
  view.openChanges = (entry) => { openedFiles = entry.files; };
  const cx = { notify() {} };

  // Expanded by default on wide panes, reserving right padding so content never overlaps card
  view.body({});
  assert.ok(elements.has("hud-card"), "expanded HUD card should render");
  assert.ok(elements.get("content").pr >= 280, "right padding should reserve room for expanded card");
  assert.ok(elements.has("hud-step-0"));
  assert.ok(elements.has("hud-step-1"));
  assert.ok(elements.has("hud-changes"));

  // Clicking changed files opens preview
  elements.get("hud-changes").click({}, cx);
  assert.deepEqual(openedFiles, [{ path: "/repo/a.js" }]);

  // Opening Diff sidebar auto-collapses HUD into compact pill so chat stays wide and clean
  sidebarIsOpen = true;
  elements.clear();
  view.body({});
  assert.ok(elements.has("hud-pill"), "HUD should auto-collapse when Diff sidebar opens");
  assert.ok(!elements.has("hud-card"));

  // Manually expanding HUD while Diff is open reserves right padding and lets hud-changes hide Diff
  elements.get("hud-pill").click({}, cx);
  elements.clear();
  view.body({});
  assert.ok(elements.has("hud-card"));
  assert.ok(elements.get("content").pr >= 280);
  elements.get("hud-changes").click({}, cx);
  assert.deepEqual(JSON.parse(JSON.stringify(runCalls.at(-1))), ["layout.hide", { id: "panel" }]);

  // Closing Diff sidebar restores expanded HUD automatically; no sub-agents -> sub card stays hidden
  sidebarIsOpen = false;
  elements.clear();
  view.body({});
  assert.ok(elements.has("hud-card"));
  assert.ok(elements.has("hud-quota"));
  assert.ok(elements.has("hud-quota-5h"));
  assert.ok(elements.has("hud-quota-7d"));
  assert.ok(elements.has("hud-quota-refresh"));
  assert.ok(!elements.has("hud-subagents"), "sub-agent card must stay hidden when there are no sub-agents");

  // When a live sub-agent terminal spawns, the sub-agent card appears below hud-card and peeks on click
  view.terminalId = "t1";
  liveTerminals = [
    { address: "t1", state: "live", status: "working" },
    { address: "t2", parent: "t1", state: "live", status: "working", title: "Codebase Researcher", program: { name: "claude" } },
  ];
  elements.clear();
  view.body({});
  assert.ok(elements.has("hud-subagents"), "sub-agent card should appear when sub-agents exist");
  assert.ok(elements.has("hud-sub-0"));
  elements.get("hud-sub-0").click({}, cx);
  assert.deepEqual(JSON.parse(JSON.stringify(runCalls.at(-1))), ["terminal.peek", { terminal: "t2" }]);
});

test("foldThoughtProcess creates ONE master ChatGPT toggle per turn while preserving strict chronological interleaving inside", () => {
  const raw = [
    { kind: "user", key: "u1", text: "Fix bug" },
    { kind: "thinking", key: "th1", text: "Step 1: inspect" },
    { kind: "tools", key: "tl1", items: [{ name: "Read" }] },
    { kind: "thinking", key: "th2", text: "Step 2: edit" },
    { kind: "tools", key: "tl2", items: [{ name: "Edit" }] },
    { kind: "assistant", key: "a1-mid", text: "Let me run tests now." },
    { kind: "thinking", key: "th3", text: "Step 3: verify" },
    { kind: "tools", key: "tl3", items: [{ name: "Bash" }] },
    { kind: "assistant", key: "a1-final", text: "Done! Fixed the bug." },
    { kind: "user", key: "u2", text: "Thanks" },
    { kind: "assistant", key: "a2", text: "You are welcome!" },
  ];
  // Simulate withChanges() coalescing thoughts+tools and appending a changes card.
  const display = [
    raw[0],
    { kind: "thinking", key: "th1", text: "Step 1: inspect\n\nStep 2: edit" },
    { kind: "tools", key: "tl1", items: [{ name: "Read" }] },
    raw[5],
    raw[6],
    raw[7],
    raw[8],
    { kind: "changes", key: "ch1", files: [{ path: "/repo/a.js" }] },
    raw[9],
    raw[10],
  ];
  const folded = foldThoughtProcess(display, raw);
  // Top level: ONE master thought_group per turn above final reply & changes card.
  assert.deepEqual(
    folded.map((e) => e.kind),
    ["user", "thought_group", "assistant", "changes", "user", "assistant"],
  );
  const group = folded[1];
  assert.equal(group.thoughtCount, 3);
  assert.equal(group.toolCount, 3);
  assert.equal(group.noteCount, 1);
  assert.equal(group.hasReply, true);
  assert.equal(folded[2].key, "a1-final");
  // Inside expanded master toggle: strict chronological interleaving (NOT all thoughts before all tools!).
  assert.deepEqual(
    group.steps.map((s) => `${s.kind}:${s.key}`),
    ["thinking:th1", "tools:tl1", "thinking:th2", "tools:tl2", "assistant:a1-mid", "thinking:th3", "tools:tl3"],
  );
});

test("extractSubagents collects live terminal trees and latest-turn tool sub-agents only", () => {
  const subagents = extractSubagents({
    termAddress: "t1",
    allTerminals: [
      { address: "t1", state: "live", status: "working" },
      { address: "t2", parent: "t1", state: "live", status: "working", title: "Worker A" },
      { address: "t3", parent: "t2", state: "live", status: "done", title: "Helper B" },
      { address: "t4", parent: "t1", state: "exited", status: "idle", title: "Old Dead" },
    ],
    entries: [
      { kind: "user", key: "u1", text: "Turn 1" },
      { kind: "tools", key: "tl1", items: [{ id: "old", name: "invoke_subagent", input: { Role: "Old Researcher" }, result: "done" }] },
      { kind: "user", key: "u2", text: "Turn 2" },
      { kind: "tools", key: "tl2", items: [{ id: "cur", name: "invoke_subagent", input: { Role: "UI Reviewer", TypeName: "research" }, result: null }] },
    ],
  });
  assert.deepEqual(
    subagents.map((s) => [s.name, s.status, s.depth, s.source]),
    [
      ["Worker A", "working", 0, "terminal"],
      ["Helper B", "completed", 1, "terminal"],
      ["UI Reviewer", "working", 0, "tool"],
    ],
  );
});

test("parseQuotaFromScreen, formatResetCountdown, and quotaSummary handle Agy/Codex/Claude 5h and 7d quotas", () => {
  const now = 1_700_000_000_000;
  const agyLine = "\x1b[36m模型: 4 Neon High | 项目: steve | 配额: 5h 96.2% 剩余, 3h 6m | 上下文: 28.9%\x1b[0m";
  const parsedAgy = parseQuotaFromScreen(agyLine, now);
  assert.equal(parsedAgy.fiveHour.pct, 4);
  assert.equal(parsedAgy.fiveHour.resetsAt, now + (3 * 60 + 6) * 60000);
  assert.equal(parsedAgy.sevenDay, null);

  const both = parseQuotaFromScreen("Quota: 5h 72% left, 1h 20m | 7d 25% used, 4d 5h", now);
  assert.equal(both.fiveHour.pct, 28);
  assert.equal(both.sevenDay.pct, 25);
  assert.equal(formatResetCountdown(both.fiveHour.resetsAt, now), "1h 20m");
  assert.equal(formatResetCountdown(both.sevenDay.resetsAt, now), "4d 5h");

  const summary = quotaSummary({
    limits: {
      fiveHour: { pct: 88, resetsAt: now + 45 * 60000 },
      sevenDay: { pct: 75, resetsAt: now + 26 * 3600000 },
    },
    fetchedAt: now,
    source: "api",
  }, now);
  assert.equal(summary.fiveHour.remainingPct, 12);
  assert.equal(summary.fiveHour.tone, "crit");
  assert.equal(summary.fiveHour.resetText, "45m");
  assert.equal(summary.sevenDay.remainingPct, 25);
  assert.equal(summary.sevenDay.tone, "warn");
  assert.equal(summary.sevenDay.resetText, "1d 2h");
});

test("thoughtGroupView expands staged outputs by default while keeping individual thinking blocks collapsed until clicked", () => {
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
  const Chat = runInNewContext(source + "\nChat", {
    View: class {},
    appWindow: () => ({ platform: "macos" }),
    div: element,
    v_flex: element,
    h_flex: element,
    svg: element,
    summaryLine: (text) => String(text ?? "").split(/\r?\n/).find((l) => l.trim())?.trim() ?? "",
  });
  const markdownCalls = [];
  const view = Object.create(Chat.prototype);
  Object.assign(view, {
    open: new Set(["thought-group-th1"]),
    terminal: () => ({ status: "idle" }),
    tools: () => element(),
    markdown: (id, text) => { markdownCalls.push({ id, text }); return element(); },
  });
  const group = {
    kind: "thought_group",
    key: "thought-group-th1",
    thoughtCount: 2,
    toolCount: 1,
    noteCount: 1,
    hasReply: true,
    steps: [
      { kind: "thinking", key: "th1", text: "First detailed internal thought" },
      { kind: "assistant", key: "a1", text: "阶段一已完成，准备下一步。" },
      { kind: "thinking", key: "th2", text: "Second internal thought" },
    ],
  };

  view.thoughtGroupView(group, {}, false);
  // Staged assistant output is shown by default; individual thinking blocks are collapsed by default.
  assert.ok(elements.has("tg-think-toggle-th1"));
  assert.ok(elements.has("tg-think-toggle-th2"));
  assert.ok(elements.has("tg-note-row-a1"));
  assert.deepEqual(markdownCalls.map((m) => m.id), ["tg-note-a1"]);

  // Clicking the first thinking toggle expands ONLY that thinking block.
  markdownCalls.length = 0;
  elements.get("tg-think-toggle-th1").click({}, { notify() {} });
  view.thoughtGroupView(group, {}, false);
  assert.deepEqual(markdownCalls.map((m) => m.id), ["tg-think-th1", "tg-note-a1"]);

  // Active turn (working=true) auto-expands top-level thought_group without needing `open`,
  // allows manual collapse via `closedWhileWorking`, and auto-collapses once task finishes.
  const activeRaw = [
    { kind: "user", key: "u1", text: "Do task" },
    { kind: "thinking", key: "th-act", text: "Planning..." },
    { kind: "assistant", key: "a-mid", text: "Working on step 1" },
  ];
  const activeFolded = foldThoughtProcess(activeRaw, activeRaw, { working: true });
  const activeGroup = activeFolded.find((e) => e.kind === "thought_group");
  assert.equal(activeGroup?.active, true);

  const doneFolded = foldThoughtProcess(activeRaw, activeRaw, { working: false });
  const doneGroup = doneFolded.find((e) => e.kind === "thought_group");
  assert.equal(doneGroup?.active, false);

  view.open = new Set();
  view.closedWhileWorking = undefined;
  view.terminal = () => ({ status: "working" });
  elements.clear();
  markdownCalls.length = 0;
  view.thoughtGroupView(activeGroup, {}, true);
  assert.ok(elements.has("tg-think-toggle-th-act"), "active turn master thought_group must be expanded by default");

  // Manual click while working collapses via closedWhileWorking.
  elements.get(activeGroup.key).click({}, { notify() {} });
  elements.clear();
  view.thoughtGroupView(activeGroup, {}, true);
  assert.ok(!elements.has("tg-think-toggle-th-act"), "manual collapse while working should stick");

  // Once task completes (active=false, status=idle), top-level thought_group automatically collapses.
  view.closedWhileWorking?.clear?.();
  view.terminal = () => ({ status: "idle" });
  elements.clear();
  view.thoughtGroupView(doneGroup, {}, true);
  assert.ok(!elements.has("tg-think-toggle-th-act"), "finished turn master thought_group must auto-collapse");

  // Active turn hides changes card until task finishes, while prior turns keep their changes cards.
  const multiTurnDisplay = [
    { kind: "user", key: "u0", text: "Turn 1" },
    { kind: "tools", key: "tl0", items: [{ name: "Edit" }] },
    { kind: "assistant", key: "a0", text: "Done 1" },
    { kind: "changes", key: "ch0", files: [{ path: "/repo/old.js" }] },
    { kind: "user", key: "u1", text: "Turn 2" },
    { kind: "thinking", key: "th1", text: "Editing..." },
    { kind: "tools", key: "tl1", items: [{ name: "Edit" }] },
    { kind: "changes", key: "ch1", files: [{ path: "/repo/new.js" }] },
  ];
  const whileWorking = foldThoughtProcess(multiTurnDisplay, multiTurnDisplay, { working: true });
  assert.ok(whileWorking.some((e) => e.key === "ch0"), "prior completed turn keeps its changes card");
  assert.ok(!whileWorking.some((e) => e.key === "ch1"), "active turn must hide changes card until task completes");
  const afterDone = foldThoughtProcess(multiTurnDisplay, multiTurnDisplay, { working: false });
  assert.ok(afterDone.some((e) => e.key === "ch1"), "finished turn shows its changes card");

  // Shimmer pill attaches native GPUI sweeping light wave (left) and glowing pulse (opacity).
  const loops = [];
  function trackEl() {
    const proxy = new Proxy({}, {
      get(_t, prop) {
        return (...args) => {
          if (prop === "loop") loops.push(args[0]);
          if (prop === "when" && args[0]) args[1](proxy);
          return proxy;
        };
      },
    });
    return proxy;
  }
  const ShimmerChat = runInNewContext(source + "\nChat", {
    View: class {},
    appWindow: () => ({ platform: "macos" }),
    div: trackEl,
    v_flex: trackEl,
    h_flex: trackEl,
    svg: trackEl,
    summaryLine: (text) => String(text ?? ""),
  });
  const sv = Object.create(ShimmerChat.prototype);
  sv.shimmerPill("Thinking · 3 tools", { working: "#e5c07b", foreground: "#ffffff" });
  assert.ok(loops.includes("opacity"), "shimmerPill must animate breathing pulse via loop('opacity')");
  assert.ok(!loops.includes("left"), "shimmerPill should keep clean breathing pulse without horizontal light sweep");

  // buildLiveFocus deduplicates already-logged completed tools and promotes latest concrete live line.
  const focus = buildLiveFocus(
    {
      title: "Thinking…",
      out: [
        "Read(/repo/src/a.kt)",
        "Edit(/repo/src/b.kt)",
        "Bash(gradle test)",
        "1/3 steps · Running command... 11s",
      ],
      time: null,
    },
    [
      {
        kind: "tools",
        items: [
          { name: "read_file", summary: "/repo/src/a.kt", result: "ok" },
          { name: "edit_file", summary: "/repo/src/b.kt", result: "ok" },
          { name: "run_command", summary: "gradle test", result: null },
        ],
      },
    ],
  );
  assert.equal(focus.title, "1/3 steps · Running command... 11s");
  assert.deepEqual(focus.lines, ["Bash(gradle test)"]);

  // thoughtGroupView inlines live-focus-step inside the active timeline when `this.running` is present,
  // and highlights the newest logged step (`focus-...`) when `this.running` is absent.
  view.open = new Set();
  view.closedWhileWorking = undefined;
  view.terminal = () => ({ status: "working" });
  view.running = { title: "Running command...", out: ["npm test"], time: "4s" };
  elements.clear();
  view.thoughtGroupView(activeGroup, {}, true);
  assert.ok(elements.has("live-focus-step"), "active thought_group must inline live-focus-step inside timeline");

  view.running = null;
  elements.clear();
  view.thoughtGroupView(activeGroup, {}, true);
  assert.ok(!elements.has("live-focus-step"));
  assert.ok(elements.has("focus-th-act") || elements.has("focus-a-mid"), "newest logged step should get subtle focus highlight while working");
});
