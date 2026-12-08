import { openChat as openConversation, showTerminal, presentationPane } from "./presentation.js";
import { qualifyAddress, machineOfTab } from "./identity.js";
import { conversationTitle, hasActionRequired, isAgyTerminal, loadAgyTitles, saveAgyTitle, parseAgyHistoryRenames } from "./title.js";
// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "chat-pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// Closing an agent's terminal that has a chat beside it (the close button)
// asks first: it would end the agent.
// The question is this mod opened as a dialog, with props { ask, chat }.
// Splitting a zoomed chat keeps its agent's terminal hidden: it moves out of
// the tab (backstage.js), so only the new terminal joins the chat.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { panes, props, run, exec, theme, home, terminals, openOverlay, closeOverlay, spaces, shared, setShared, notify, window as appWindow } from "herdr";
import { herdr, away, hide, show, switchView } from "./backstage.js";

function isLocalWin() {
  try { if (typeof process !== "undefined" && process?.platform === "win32") return true; } catch {}
  try { if (typeof appWindow === "function" && appWindow()?.platform === "windows") return true; } catch {}
  try { if (typeof home === "function" && /^[A-Za-z]:[\\/]/.test(home() ?? "")) return true; } catch {}
  return false;
}

const AGY_RENAME_WIN_PY = [
  'ctypes, pathlib, re, sys = map(__import__, ("ctypes", "pathlib", "re", "sys"))',
  'wt = __import__("ctypes.wintypes", fromlist=["DWORD"])',
  'if hasattr(sys.stdout, "reconfigure"):',
  '    sys.stdout.reconfigure(encoding="utf-8", errors="replace")',
  'cid = sys.argv[1]',
  'pid = int(sys.argv[2])',
  'prev = int(sys.argv[3])',
  'home = pathlib.Path.home()',
  'h = home / ".gemini" / "antigravity-cli" / "history.jsonl"',
  'if not h.is_file():',
  '    sys.exit(0)',
  'if not cid and pid > 0:',
  '    try:',
  '        TH32CS_SNAPPROCESS = 0x2',
  '        class PROCESSENTRY32W(ctypes.Structure):',
  '            _fields_ = [',
  '                ("dwSize", wt.DWORD), ("cntUsage", wt.DWORD), ("th32ProcessID", wt.DWORD),',
  '                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wt.DWORD),',
  '                ("cntThreads", wt.DWORD), ("th32ParentProcessID", wt.DWORD),',
  '                ("pcPriClassBase", wt.LONG), ("dwFlags", wt.DWORD), ("szExeFile", wt.WCHAR * 260)',
  '            ]',
  '        k32 = ctypes.windll.kernel32',
  '        snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)',
  '        children = {}',
  '        if snap and snap != -1:',
  '            try:',
  '                pe = PROCESSENTRY32W(); pe.dwSize = ctypes.sizeof(pe)',
  '                if k32.Process32FirstW(snap, ctypes.byref(pe)):',
  '                    while True:',
  '                        children.setdefault(pe.th32ParentProcessID, []).append(pe.th32ProcessID)',
  '                        if not k32.Process32NextW(snap, ctypes.byref(pe)): break',
  '            finally: k32.CloseHandle(snap)',
  '        tree, q, seen = [], [pid], {pid}',
  '        while q:',
  '            cur = q.pop(0); tree.append(cur)',
  '            for c in children.get(cur, []):',
  '                if c not in seen: seen.add(c); q.append(c)',
  '        tree_set = set(tree)',
  '        class RM_UNIQUE_PROCESS(ctypes.Structure):',
  '            _fields_ = [("dwProcessId", wt.DWORD), ("ProcessStartTime", wt.FILETIME)]',
  '        class RM_PROCESS_INFO(ctypes.Structure):',
  '            _fields_ = [',
  '                ("Process", RM_UNIQUE_PROCESS), ("strAppName", wt.WCHAR * 256),',
  '                ("strServiceShortName", wt.WCHAR * 64), ("ApplicationType", wt.DWORD),',
  '                ("AppStatus", wt.ULONG), ("TSSessionId", wt.DWORD), ("bRestartable", wt.BOOL)',
  '            ]',
  '        rm = ctypes.windll.rstrtmgr',
  '        pres_dir = home / ".gemini" / "antigravity-cli" / "presence"',
  '        if pres_dir.is_dir():',
  '            for lock in sorted(pres_dir.glob("*.lock"), key=lambda p: p.stat().st_mtime, reverse=True):',
  '                sess = wt.DWORD(0); key = ctypes.create_unicode_buffer(64)',
  '                if rm.RmStartSession(ctypes.byref(sess), 0, key) != 0: continue',
  '                try:',
  '                    arr = (wt.LPCWSTR * 1)(str(lock))',
  '                    if rm.RmRegisterResources(sess, 1, arr, 0, None, 0, None) != 0: continue',
  '                    needed, count, reason = wt.UINT(0), wt.UINT(16), wt.DWORD(0)',
  '                    infos = (RM_PROCESS_INFO * 16)()',
  '                    res = rm.RmGetList(sess, ctypes.byref(needed), ctypes.byref(count), infos, ctypes.byref(reason))',
  '                    if res == 234 and needed.value > 0:',
  '                        infos = (RM_PROCESS_INFO * needed.value)(); count = wt.UINT(needed.value)',
  '                        res = rm.RmGetList(sess, ctypes.byref(needed), ctypes.byref(count), infos, ctypes.byref(reason))',
  '                    if res == 0 and any(infos[i].Process.dwProcessId in tree_set for i in range(count.value)):',
  '                        m = re.fullmatch(r"([0-9a-fA-F-]{36})\\.lock", lock.name)',
  '                        if m:',
  '                            cid = m.group(1); break',
  '                finally: rm.RmEndSession(sess)',
  '    except Exception:',
  '        pass',
  'size = h.stat().st_size',
  'start = max(0, size - 32768) if (prev <= 0 or prev > size) else prev',
  'sys.stdout.write(f"{size}\\n{cid}\\n")',
  'if start < size:',
  '    with h.open("rb") as f:',
  '        f.seek(start)',
  '        sys.stdout.write(f.read().decode("utf-8", errors="replace"))',
].join("\n");


const agyHistoryOffsets = new Map();
const agyHistoryRenamesCache = new Map();

async function syncAgyRenameOnSwitch(term) {
  if (!term?.address || !isAgyTerminal(term)) return false;
  const argv = [...(term.foreground?.argv ?? []), ...(term.argv ?? [])];
  let cid = null;
  for (let i = 0; i < argv.length; i++) {
    const m = /^--conversation(?:=(.+))?$/.exec(argv[i] ?? "");
    if (m) { cid = (m[1] ?? argv[i + 1] ?? "").trim() || null; break; }
  }
  const pid = Number(term.foreground?.pid ?? term.pid ?? 0) || 0;
  const machine = term.address.includes("/") ? term.address.split("/")[0] : null;
  const mKey = machine ?? "__local__";
  const prevOffset = agyHistoryOffsets.get(mKey) ?? 0;
  const script = `
h="$HOME/.gemini/antigravity-cli/history.jsonl"
[ -f "$h" ] || exit 0
cid=${JSON.stringify(cid ?? "")}
if [ -z "$cid" ] && [ ${pid} -gt 0 ]; then
  cid=$(lsof -Fn -p ${pid} 2>/dev/null | grep -Eo '/antigravity-cli/(presence|conversations|brain)/[0-9a-f-]{36}' | head -n1 | grep -Eo '[0-9a-f-]{36}$')
fi
size=$(wc -c < "$h" 2>/dev/null | tr -d ' ')
[ -n "$size" ] || exit 0
prev=${prevOffset}
if [ "$prev" -le 0 ] || [ "$prev" -gt "$size" ]; then
  start=$(( size > 32768 ? size - 32768 : 1 ))
else
  start=$(( prev + 1 ))
fi
printf '%s\\n%s\\n' "$size" "$cid"
if [ "$start" -le "$size" ]; then
  tail -c +"$start" "$h" 2>/dev/null
fi
`;
  let r = null;
  if (!machine && isLocalWin()) {
    for (const [cmd, cmdArgs] of [
      ["python", ["-c", AGY_RENAME_WIN_PY, cid ?? "", String(pid), String(prevOffset)]],
      ["py", ["-3", "-c", AGY_RENAME_WIN_PY, cid ?? "", String(pid), String(prevOffset)]],
    ]) {
      const res = await exec(cmd, cmdArgs).catch(() => null);
      if (res && res.code !== 9009 && res.code !== 127) { r = res; break; }
    }
  } else {
    r = machine
      ? await exec("hc", ["exec", "--on", machine, "sh", "-c", script]).catch(() => null)
      : await exec("sh", ["-c", script]).catch(() => null);
  }
  if (!r || r.code !== 0 || !r.stdout) return false;
  const nl1 = r.stdout.indexOf("\n");
  const nl2 = nl1 >= 0 ? r.stdout.indexOf("\n", nl1 + 1) : -1;
  if (nl1 < 0 || nl2 < 0) return false;
  const size = Number(r.stdout.slice(0, nl1).trim());
  const resolvedCid = r.stdout.slice(nl1 + 1, nl2).trim();
  const delta = r.stdout.slice(nl2 + 1);
  if (Number.isFinite(size) && size > 0) agyHistoryOffsets.set(mKey, size);
  if (delta.trim()) {
    for (const [k, v] of parseAgyHistoryRenames(delta)) {
      const prev = agyHistoryRenamesCache.get(k);
      if (!prev || v.timestamp >= prev.timestamp) agyHistoryRenamesCache.set(k, v);
    }
  }
  if (!resolvedCid) return false;
  const hit = agyHistoryRenamesCache.get(resolvedCid);
  if (!hit) return false;
  return saveAgyTitle(term.address, hit.title, shared("chat.agyTitles"), setShared, hit.timestamp || Date.now());
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  if (!h) return cwd;
  const norm = (p) => (/^[A-Za-z]:[\\/]/.test(p) ? p.replace(/\\/g, "/").toLowerCase() : p);
  const nc = norm(cwd), nh = norm(h).replace(/\/+$/, "");
  if (nc === nh) return "~";
  if (nc.startsWith(nh + "/")) return "~" + cwd.slice(h.replace(/[\\/]+$/, "").length);
  return cwd;
}

function attentionState(term, p) {
  const asking = shared("chat.asking");
  const askKind =
    asking && typeof asking === "object"
      ? (term?.address && asking[term.address]) || (p?.terminal && asking[p.terminal]) || null
      : null;
  const st = term?.status ?? p?.status;
  const hasQuestion = askKind === "question" || hasActionRequired(term) || hasActionRequired(p);
  const blocked =
    term?.status === "blocked" ||
    p?.status === "blocked" ||
    askKind === "blocked" ||
    (hasQuestion && st !== "working");
  return { blocked, questioning: !blocked && hasQuestion };
}

function questionBadge(t) {
  const color = t.accent ?? t.working;
  return div()
    .flex_none()
    .px(5)
    .h(18)
    .flex()
    .items_center()
    .rounded(5)
    .bg(color + "22")
    .text_size(10.5)
    .font_semibold()
    .text_color(color)
    .tooltip("Question waiting for your reply")
    .child("?");
}

function needsYouBadge(t) {
  return div()
    .flex_none()
    .px(6)
    .h(18)
    .flex()
    .items_center()
    .rounded(5)
    .bg(t.blocked + "26")
    .text_size(10.5)
    .font_semibold()
    .text_color(t.blocked)
    .child("Needs you");
}

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    if (props()?.overlay) {
      this.handle = cx.focus_handle();
      this.handle.focus();
    }
  }

  // Closes the pane, or asks first when that would end the agent behind a chat.
  // (Not `close`: Herdr calls a View's close() itself whenever a copy goes away.)
  closePane(p) {
    const inTab = panes().filter((x) => x.tab === p.tab && x.pane !== p.pane);
    // The agent's terminal, or its chat: either one closing ends the pair.
    // Plain shells split beside them close like any other pane.
    const isAgent = (x) => x.terminal && (x.program?.agent || x.status);
    const chat = isAgent(p) ? inTab.find((x) => x.mod === "chat") : null;
    const agent = p.mod === "chat" ? this.agentOf(p) : null;
    if (!chat && !agent) return run("pane.close", { pane: p.pane });
    const question = chat ? { ask: p.pane, chat: chat.pane } : { ask: agent.pane ?? null, term: agent.terminal, chat: p.pane, from: "chat" };
    openOverlay({ mod: "chat-pane", kind: "dialog", width: 420, height: 170, props: question });
  }

  // A chat pane's agent: its terminal's pane in the tab, or the terminal it hid away.
  agentOf(chat) {
    const address = qualifyAddress((shared("chat.panes") ?? {})[chat.pane], chat.tab);
    const linked = address && terminals().find((term) => term.address === address);
    if (linked) return { terminal: address, pane: panes().find((p) => p.terminal === address)?.pane };
    const candidates = panes().filter((x) => x.tab === chat.tab && x.terminal && (x.program?.agent || x.status));
    if (candidates.length === 1) return candidates[0];
    const tab = chat.tab.split("/").pop();
    const term = terminals().find((x) => x.state === "live" && x.labels?.["chat.tab"] === tab && machineOfTab(x.address) === machineOfTab(chat.tab) && away(x));
    return term ? { terminal: term.address, pane: panes().find((x) => x.terminal === term.address)?.pane } : null;
  }

  // Splits beside a zoomed chat without showing its agent: the agent's terminal
  // leaves the tab first, then the chat unzooms beside the new terminal.
  split(p, direction, cx) {
    const agent = p.mod === "chat" && p.zoomed ? panes().find((x) => x.tab === p.tab && x.terminal && (x.program?.agent || x.status)) : null;
    if (!agent) return run("pane.split", { direction, pane: p.pane });
    cx.spawn(async () => {
      try {
        await hide(terminals().find((x) => x.address === agent.terminal), p.tab);
        await herdr("pane.zoom", { pane: p.pane });
      } catch {}
      run("pane.split", { direction, pane: p.pane });
    });
  }

  me() {
    return props()?.presentation ? presentationPane(props(), panes()) : panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/chat-pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    if (props()?.overlay) return this.question(t);
    const p = this.me();
    if (!p) return props()?.presentation ? div().size_full().child(div().px(14).py(10).cursor_pointer()
      .on_click(() => run("layout.select", { stack: "conversation-view", child: "main" })).child("TUI")) : div();
    const pair = this.chatPair(p);
    if (pair) return this.conversationHeader(p, pair, t);
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const term = p.terminal ? terminals().find((x) => x.address === p.terminal) : null;
    const { blocked, questioning } = attentionState(term, p);
    const st = p.status;
    const pane = p.pane;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .rounded_t(9)
      .overflow_hidden()
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(p.terminal), (el) => el.child(div().flex_none().text_color(t.muted).child(p.terminal)))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(questioning, el => el.child(questionBadge(t)))
      .when(st === "working" && !blocked, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(blocked, el => el.child(needsYouBadge(t)))
      .when(st === "done" && !blocked, el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.splitButton(t, p, "right"))
        .child(this.splitButton(t, p, "down"))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.closeButton(t, p)));
  }

  chatPair(p) {
    const links = shared("chat.panes") ?? {};
    const all = panes();
    if (p.mod === "chat") {
      const address = qualifyAddress(links[p.pane], p.tab) ?? this.agentOf(p)?.terminal;
      const term = terminals().find((x) => x.address === address);
      return term ? { chat: p, term } : null;
    }
    const term = terminals().find((x) => x.address === p.terminal);
    const kind = `${p.app ?? ""} ${term?.report?.app ?? ""} ${term?.foreground?.name ?? ""} ${term?.program?.key ?? ""} ${term?.argv?.[0] ?? ""}`.toLowerCase();
    if (!term || !/claude|codex|\b(agy|antigravity)\b/.test(kind)) return null;
    const linked = all.find((x) => x.mod === "chat" && qualifyAddress(links[x.pane], x.tab) === p.terminal);
    // A newly installed window may not have populated the shared map yet.
    const chat = linked ?? null;
    return { chat, term, terminalPane: p.pane, tab: p.tab };
  }

  selectView(pair, mode, cx) {
    if (this.switching) return;
    if (!props()?.presentation && mode === "terminal") return;
    this.switching = true;
    const targetTab = pair.tab ?? this.me()?.tab;
    cx.spawn(async (cx) => {
      try {
        if (typeof isAgyTerminal === "function" && isAgyTerminal(pair.term)) {
          await syncAgyRenameOnSwitch(pair.term).catch(() => false);
        }
        const activeTab = typeof spaces === "function"
          ? spaces().find((s) => s.active)?.tabs?.find((t) => t.active)?.id
          : null;
        if (activeTab && targetTab && activeTab !== targetTab) return;
        const target = { pane: pair.terminalPane ?? this.me()?.pane,
          tab: targetTab, terminal: pair.term.address };
        if (mode === "chat") await openConversation(target);
        else await showTerminal(target);
      } catch (e) { notify({ title: "Couldn't switch view", body: String(e?.message ?? e), level: "error" }); }
      finally {
        this.switching = false;
        cx.notify();
      }
    });
  }

  conversationHeader(p, pair, t) {
    const space = spaces().find((s) => s.tabs?.some((tab) => tab.id === (pair.chat?.tab ?? p.tab)));
    const sharedTitles = shared("chat.agyTitles") ?? {};
    if (isAgyTerminal(pair.term) && pair.term.address && (pair.term.report?.state ?? pair.term.status) === "working") {
      const liveTitle = pair.term.report?.msg?.trim();
      if (liveTitle) saveAgyTitle(pair.term.address, liveTitle, sharedTitles, setShared);
    }
    const agyTitles = loadAgyTitles(shared("chat.agyTitles"));
    const title = conversationTitle(pair.term, agyTitles) || pair.term.name || pair.term.report?.app || "Chat";
    const { blocked, questioning } = attentionState(pair.term, p);
    const chatMode = Boolean(props()?.presentation) || p.mod === "chat";
    const segment = (mode, label) => div().id(`view-${mode}-${p.pane}`).px(12).h(28).rounded(7)
      .flex().items_center().justify_center().cursor_pointer().text_size(12.5).font_medium()
      .bg((mode === "chat") === chatMode ? t.raised : t.chrome)
      .text_color((mode === "chat") === chatMode ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.selectView(pair, mode, cx); }).child(label);
    return h_flex().id(`conversation-header-${p.pane}`).size_full().px(14).gap(10).items_center()
      .bg(t.background).rounded_t(9).overflow_hidden().text_size(13)
      .on_hover((on, cx) => { this.hovered = on; cx.notify(); })
      .on_click(() => { if (!chatMode) run("pane.focus", { pane: p.pane }); })
      .child(div().flex_none().max_w(150).truncate().text_color(t.muted).child(space?.name ?? "herdr"))
      .child(div().flex_none().text_color(t.dim).child("/"))
      .child(div().flex_none().px(6).py(2).rounded(5).bg(t.chrome).text_size(11).text_color(t.muted)
        .tooltip("Terminal address").child(pair.term.address))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(title))
      .when(questioning, (el) => el.child(questionBadge(t)))
      .when(pair.term.status === "working" && !blocked, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
      .when(blocked, (el) => el.child(needsYouBadge(t)))
      .when(chatMode, (el) => el.child(div().id(`chat-refresh-${p.pane}`).size(26).flex_none()
        .flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh & resync from TUI")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          const at = Date.now();
          this.refreshingAt = at;
          setShared("chat.refresh", { term: pair.term.address, at });
          run("chat.refresh");
          cx.notify();
          cx.spawn(async (cx) => {
            await new Promise((resolve) => cx.timer.after(800, resolve));
            if (this.refreshingAt === at) { this.refreshingAt = 0; cx.notify(); }
          });
        })
        .child(svg("mods/chat/icons/refresh.svg").size(14)
          .when(Boolean(this.refreshingAt), (s) => s.spin(700)))))
      .when(chatMode, (el) => el.child(div().id(`chat-search-${p.pane}`).size(26).flex_none()
        .flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Search conversation")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); run("chat.search"); })
        .child(svg("mods/chat/icons/search.svg").size(14))))
      .when(this.hovered && !chatMode, (el) => el
        .child(this.splitButton(t, p, "right"))
        .child(this.splitButton(t, p, "down"))
        .child(this.button(t, `ph-z-${p.pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane: p.pane }))
        .child(this.closeButton(t, p)))
      .child(h_flex().flex_none().p(3).gap(2).rounded(9).bg(t.chrome)
        .child(segment("chat", "Chat")).child(segment("terminal", "TUI")));
  }

  splitButton(t, p, direction) {
    return div().id(`ph-${direction[0]}-${p.pane}`).p(3).rounded(4).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); this.split(p, direction, cx); })
      .child(svg(`mods/chat-pane/split-${direction}.svg`).size(14));
  }

  closeButton(t, p) {
    return div().id(`ph-x-${p.pane}`).p(3).rounded(4).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); this.closePane(p); })
      .child(svg("mods/chat-pane/close.svg").size(14));
  }

  answer(what, cx) {
    const { overlay, ask, term, chat } = props();
    closeOverlay(overlay);
    const chatPane = panes().find((x) => x.pane === chat);
    const agentTerm = () => terminals().find((x) => x.address === (term ?? panes().find((x) => x.pane === ask)?.terminal));
    // Its terminal hid away from the chat (Hide terminal): it's in a tab of its own.
    const hidden = away(agentTerm());
    if (what === "end") {
      // Ends the agent and closes its chat with it: the whole tab when that's all it holds.
      if (hidden) { run("terminal.kill", { terminal: agentTerm().address }); run("pane.close", { pane: chat }); return; }
      const tab = panes().find((x) => x.pane === ask)?.tab;
      if (tab && !panes().some((x) => x.tab === tab && x.pane !== ask && x.pane !== chat)) run("tab.close", { id: tab, confirmed: true });
      else { run("pane.close", { pane: ask }); run("pane.close", { pane: chat }); }
    }
    // Only the agent's terminal goes; other panes beside the chat stay.
    else if (what === "hide" && chatPane) cx.spawn(async () => { try { await hide(agentTerm(), chatPane.tab); } catch {} });
    // The chat goes and its terminal takes its place, back from its own tab if it hid.
    else if (what === "keep") {
      if (!hidden) return run("pane.close", { pane: chat });
      cx.spawn(async () => { try { await show(agentTerm()); } catch {} run("pane.close", { pane: chat }); });
    }
  }

  question(t) {
    const p = props();
    const button = (id, label, primary, what) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
        .cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.answer(what, cx)).child(label);
    return v_flex().id("ask").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.answer("end", cx);
        else if (e.key === "escape") this.answer("cancel", cx);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(12).bg(t.popover).text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("End this agent?"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).text_color(t.muted)
        .child(p.from === "chat"
          ? "Closing this chat ends the agent and closes its terminal. Keep running closes only the chat."
          : "Closing this terminal ends the agent and closes its chat. Hide terminal keeps it running."))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(button("cancel", "Cancel", false, "cancel"))
        .child(p.from === "chat" ? button("keep", "Keep running", false, "keep") : button("hide", "Hide terminal", false, "hide"))
        .child(button("end", "End agent", true, "end")));
  }
}
