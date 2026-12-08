import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const mainSource = readFileSync(new URL("../mods/chat/main.js", import.meta.url), "utf8");
const checkStart = mainSource.indexOf("  check(cx) {");
const checkEnd = mainSource.indexOf("\n  loadEarlier(cx) {");
const checkMethod = mainSource.slice(checkStart, checkEnd);

function makeHarness({ term, locatedFile }) {
  const started = [];
  const tailReads = [];
  const tasks = [];
  const cx = {
    spawn(fn) { tasks.push(() => fn(cx)); },
    notify() {},
  };
  const ChatProto = runInNewContext(`class X {\n${checkMethod}\n}\nX.prototype`, {
    shared: () => ({}),
    setShared: () => {},
    panes: () => [],
    spaces: () => [],
    away: () => false,
    run: () => {},
    agentKind: () => "agy",
    codexTitleIdentity: () => null,
    titleMatchesFile: () => true,
    IdentifyFeedback: class { begin() {} finish() {} },
    identifyKey: () => "k",
    appWindow: () => ({ active: true }),
    machineOf: () => null,
    hc: async () => ({ code: 0, stdout: "" }),
    locate: async () => locatedFile,
    exec: async () => ({ code: 0, stdout: "" }),
    bindingKey: () => null,
    resolveSession: async () => ({}),
    chooseBinding: () => null,
    menuAtBottom: () => null,
    parsePrompt: () => null,
    ASK_FIRST: "Answer the question above first.",
  });
  const chat = {
    __proto__: ChatProto,
    dialog: false,
    presentation: false,
    term: term.address,
    terminalId: term.address,
    sourceAddress: `${term.address}:${term.foreground.pid}`,
    wasVisible: true,
    owner: {},
    file: "/logs/old.jsonl",
    sig: `agy:${term.address}:${term.foreground.pid}`,
    gen: 3,
    ticks: 0,
    bindingEpoch: 1,
    locating: false,
    historyLoading: false,
    agyRelocate: false,
    promptBusy: false,
    screen: null,
    idleAsk: null,
    t: { entries: [{ kind: "user" }], kind: "agy", hasOpenQuestion: () => false },
    attention: { update: () => null },
    activeTail: { gen: 3, ready: true, alive: true },
    lastTermStatus: null,
    lastLogGrowthAt: 0,
    lastTailReadAt: 0,
    workingSince: 0,
    lastUserActivityAt: 0,
    lastStallProbeAt: 0,
    myPane: () => null,
    terminal: () => term,
    chatVisible: () => true,
    pumpOutbox() {},
    cacheShown() {},
    loadCmds() {},
    loadUsageLimits() {},
    readMode() {},
    follow() {},
    loadCatalog() {},
    refreshUsageBinding() {},
    syncAsking() {},
    hasOpenInteractiveQuestion: () => false,
    panelLive: () => false,
    start(file, on, kind) {
      started.push({ file, on, kind });
      this.file = file;
      this.gen++;
      this.activeTail = { gen: this.gen, ready: true, alive: true };
    },
    readTailOnce() {
      tailReads.push(this.file);
      this.lastTailReadAt = Date.now();
      return Promise.resolve(0);
    },
  };
  return { chat, cx, tasks, started, tailReads };
}

test("check() watchdog restarts a dead tail loop without requiring re-locate", () => {
  const term = { address: "t1", state: "live", status: "idle", foreground: { pid: 101 } };
  const { chat, cx, started } = makeHarness({ term, locatedFile: "/logs/old.jsonl" });
  chat.activeTail = { gen: chat.gen, ready: true, alive: false };
  chat.check(cx);
  assert.equal(started.length, 1);
  assert.equal(started[0].file, "/logs/old.jsonl");
});

test("check() flushes tail immediately when transitioning from working to idle", () => {
  const term = { address: "t1", state: "live", status: "idle", foreground: { pid: 101 } };
  const { chat, cx, tailReads } = makeHarness({ term, locatedFile: "/logs/old.jsonl" });
  chat.lastTermStatus = "working";
  chat.lastTailReadAt = Date.now();
  chat.check(cx);
  assert.deepEqual(tailReads, ["/logs/old.jsonl"]);
});

test("check() unlocks sessionLocked and relocates when working stalls with zero log growth", async () => {
  const term = { address: "t1", state: "live", status: "working", foreground: { pid: 101 } };
  const { chat, cx, tasks, started } = makeHarness({ term, locatedFile: "/logs/new-session.jsonl" });
  const now = Date.now();
  chat.workingSince = now - 7000;
  chat.lastLogGrowthAt = now - 20000;
  chat.lastTailReadAt = now;
  chat.check(cx);
  assert.equal(tasks.length, 1, "stalled working turn must trigger a locate probe");
  await tasks.shift()();
  assert.equal(started.length, 1);
  assert.equal(started[0].file, "/logs/new-session.jsonl");
});

test("check() clears stale idleAsk and settles interactive question when answered in TUI while Chat is hidden", async () => {
  const term = { address: "t1", state: "live", status: "done", foreground: { pid: 101 } };
  const { chat, cx, tasks, tailReads } = makeHarness({ term, locatedFile: "/logs/old.jsonl" });
  const qEntry = { kind: "question", id: "ask-1", interactive: true, answered: false, closed: false };
  let synced = 0;
  chat.chatVisible = () => false; // User is in TUI, so Chat view is hidden!
  chat.idleAsk = "menu";
  chat.screen = "Old picker screen";
  chat.screenSeq = 0;
  chat.t = {
    entries: [qEntry],
    pendingQuestion: qEntry,
    hasOpenQuestion: () => !qEntry.answered && !qEntry.closed,
    answerQuestion: () => { qEntry.answered = true; chat.t.pendingQuestion = null; },
  };
  chat.hasOpenInteractiveQuestion = () => Boolean(chat.t.pendingQuestion?.interactive && !chat.t.pendingQuestion.answered && !chat.t.pendingQuestion.closed);
  chat.syncAsking = () => { synced++; };

  chat.check(cx);
  assert.equal(tailReads.length, 1, "hidden Chat with stale ask must tail the log");
  assert.equal(tasks.length, 1, "hidden Chat with stale ask must probe TUI screen");
  await tasks.shift()();
  assert.equal(chat.idleAsk, null, "idleAsk must clear once TUI picker is gone");
  assert.equal(chat.screen, null);
  assert.equal(qEntry.answered, true, "stale interactive question must settle when task is done and TUI has no prompt");
  assert.ok(synced >= 1, "syncAsking must run so sidebar/header status returns to done");
});

test("forceRefresh resets wedged sync state, relocates session file, and deduplicates by timestamp", () => {
  const fStart = mainSource.indexOf("  forceRefresh(");
  const fEnd = mainSource.indexOf("\n  // Follows the terminal:");
  const fMethod = mainSource.slice(fStart, fEnd);
  const Proto = runInNewContext(`class X {\n${fMethod}\n}\nX.prototype`, {});
  let checked = 0, notified = 0, synced = 0;
  const chat = {
    __proto__: Proto,
    dialog: false,
    term: "t1",
    file: "/logs/stale.jsonl",
    sig: "agy:t1:101",
    gen: 4,
    locating: true,
    historyLoading: true,
    promptBusy: true,
    idleAsk: "menu",
    screen: "stale",
    screenSeq: 2,
    pending: [{ text: "stuck" }],
    streamLoop: { kind: "agy" },
    stream: "old",
    running: { title: "old" },
    activeTail: { gen: 4, alive: false },
    error: "old err",
    syncAsking() { synced++; },
    check() { checked++; },
  };
  const cx = { notify() { notified++; } };
  chat.forceRefresh(cx, 5000);
  assert.equal(chat.file, null);
  assert.equal(chat.sig, null);
  assert.equal(chat.locating, false);
  assert.equal(chat.idleAsk, null);
  assert.equal(chat.screen, null);
  assert.equal(chat.activeTail, null);
  assert.equal(chat.streamLoop, null);
  assert.equal(chat.agyRelocate, true);
  assert.equal(chat.gen, 5);
  assert.equal(checked, 1);
  assert.equal(synced, 1);
  assert.equal(notified, 1);
  // Duplicate trigger with same timestamp must be ignored.
  chat.forceRefresh(cx, 5000);
  assert.equal(checked, 1);
});
