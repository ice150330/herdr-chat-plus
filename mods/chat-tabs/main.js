import { openChat as openConversation, findNode, presentationPane, activePage, pageMeta } from "./presentation.js";
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, terminals, run, exec, home, notify, openOverlay, theme, window, shared, setShared, layout, settings } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Claude Code or Codex (and Antigravity): the agents the chat mod can show.
function isAgent(pane) {
  const term = pane.terminal && terminals().find((x) => x.address === pane.terminal);
  const argv0 = term?.argv?.[0]?.split(/[\\/]/).pop() ?? "";
  const what = `${term?.report?.app ?? ""} ${term?.foreground?.name ?? ""} ${term?.program?.key ?? ""} ${argv0}`.toLowerCase();
  return what.includes("claude") || what.includes("codex") || /\b(agy|antigravity)\b/.test(what);
}

// An agent terminal that moved out of its chat's tab (the chat's Hide terminal).
function hasChat(pane) {
  return Boolean(chatTabOf(pane));
}

// The tab of the chat that agent terminal stepped out of, as tabs are named in
// the lists (with the machine in front for another machine's terminal).
function chatTabOf(pane) {
  const term = pane.terminal && terminals().find((x) => x.address === pane.terminal);
  const id = term?.labels?.["chat.tab"];
  if (!id) return null;
  const tab = term.address.includes("/") ? `${term.address.split("/")[0]}/${id}` : id;
  // Closing a chat can leave its terminal label behind. Only a live chat
  // pane counts; an orphaned label must not hide Move to chat.
  return panes().some((p) => p.tab === tab && p.mod === "chat") ? tab : null;
}

const narrow = (sidebar) => Boolean(sidebar?.hidden) || (sidebar?.size?.px ?? Infinity) < 160;

function toggleSidebar() {
  const sidebar = find(layout(), "sidebar");
  const isNarrow = narrow(sidebar);
  if (!isNarrow && sidebar?.size?.px) setShared("sidebar.width", sidebar.size.px);
  setShared("sidebar.collapsed", !isNarrow);
  if (sidebar?.hidden) run("layout.show", { id: "sidebar" });
  run("layout.resize", { id: "sidebar", px: isNarrow ? (shared("sidebar.width") ?? 268) : 44 });
}

export default class Tabs extends View {
  init() {
    this.pressed = null;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null;
        const canRestore = Boolean(stored) && (enabled.includes(stored)
          || (stored === "chat-preview" && Boolean(body?.children?.some((child) => child.id === "chat-preview"))));
        const want = canRestore ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // "Move to chat": shown while the tab has a Claude or Codex terminal and no
  // chat. Opens one beside the agent's terminal (the focused one first) and
  // zooms it. Once there's a chat, its own header shows or hides the terminal.
  // "Back to chat": shown in the tab of an agent terminal that Hide terminal
  // moved out of its chat (Herdr shows that tab when the agent is picked from
  // the lists). Goes to the chat's tab and puts this one away again.
  chatIn(tab, space) {
    const inTab = panes().filter((p) => p.tab === tab?.id);
    const back = inTab.map(chatTabOf).find((id) => id && id !== tab?.id && space?.tabs?.some((x) => x.id === id));
    return {
      back,
      chat: inTab.find((p) => p.mod === "chat"),
      // Not an agent whose chat it hid from (Hide terminal): that one has a chat.
      agent: inTab.find((p) => p.focused && isAgent(p) && !hasChat(p)) ?? inTab.find((p) => isAgent(p) && !hasChat(p)),
    };
  }

  openChat(tab, cx) {
    const { agent } = this.chatIn(tab);
    if (!agent || this.openingChat) return;
    this.openingChat = true;
    cx.spawn(async (cx) => {
      try {
        await openConversation({ pane: agent.pane, tab: tab.id, terminal: agent.terminal });
      } catch (error) { notify({ title: "Couldn't open the chat", body: String(error?.message ?? error), level: "error" }); }
      this.openingChat = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    // Only distinguish keyboard focus when multiple panes are visible.
    // A zoomed pane is the only visible pane even if its tab has siblings.
    const activeTab = space?.tabs?.find((tab) => tab.active);
    const tabPanes = panes().filter((pane) => pane.tab === activeTab?.id);
    const single = tabPanes.length <= 1 || tabPanes.some((pane) => pane.zoomed);
    const tree = layout();
    const view = findNode(tree, "conversation-view");
    const meta = pageMeta(activePage(tree));
    const owner = meta && presentationPane(meta, panes());
    this.tabViews ??= new Map();
    const current = activeTab?.id;
    if (this.pendingView) {
      if (view?.active === this.pendingView.child || this.pendingView.tab !== current || Date.now() >= this.pendingView.until) {
        this.pendingView = null;
      }
    }
    if (this.viewTab && this.viewTab !== current && view) {
      if (view.active !== "main" && owner?.tab === this.viewTab)
        this.tabViews.set(this.viewTab, view.active);
      else if (view.active === "main" && this.pendingView?.tab !== this.viewTab) this.tabViews.delete(this.viewTab);
    }
    if (!this.viewTab && owner && view && view.active !== "main")
      this.tabViews.set(owner.tab, view.active);
    if (this.viewTab !== current) {
      this.viewTab = current;
      this.leavingChat = false;
      const saved = this.tabViews.get(current);
      const target = saved && presentationPane(pageMeta(findNode(tree, saved)) ?? {}, panes());
      if (target && target.tab === current) {
        this.pendingView = { child: saved, tab: current, until: Date.now() + 800 };
        run("layout.select", { stack: "conversation-view", child: saved });
        return div();
      }
      this.pendingView = null;
    }
    const awaitingView = Boolean(this.pendingView && this.pendingView.tab === current && view?.active !== this.pendingView.child);
    const leaveChat = !awaitingView && view && view.active !== "main" && (!owner || owner.tab !== current);
    if (leaveChat && !this.leavingChat) {
      this.leavingChat = true;
      run("layout.select", { stack: "conversation-view", child: "main" });
    }
    if (!leaveChat) this.leavingChat = false;
    const frame = find(tree, "main")?.content?.pane;
    const focusColor = single ? (frame?.border?.color ?? "border") : "accent";
    // run() is asynchronous. Do not resend a file-writing command on every
    // redraw while it is pending (or if an older app rejects the change).
    if (frame?.focus?.color === focusColor) this.pendingFocusColor = null;
    if (!awaitingView && !leaveChat && (!view || view.active === "main") && frame && frame.focus?.color !== focusColor && this.pendingFocusColor !== focusColor) {
      this.pendingFocusColor = focusColor;
      const updated = JSON.parse(JSON.stringify(tree));
      find(updated, "main").content.pane.focus = {
        width: frame.border?.width ?? 1, color: focusColor,
      };
      run("layout.set", { layout: updated });
    }
    // Settled tabs are put away (a chat's hidden agent terminal lives in one) unless shown.
    const shown = (space?.tabs ?? []).filter((x) => !x.settled || x.active);
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    const collapsed = narrow(sidebar);
    const sidebarWidth = sidebar?.size?.px ?? 268;
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, Math.round((root.traffic_lights[0] + 64) / (settings().zoom || 1)))
      : 14;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    const previewOpen = Boolean(panel && !panel.hidden && body?.active === "chat-preview");
    const previewCloseButton = h_flex().id("panel-preview-hide").h(26).px(9).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).font_medium().bg(t.selected).text_color(t.accent).border_1().border_color(t.border)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
      .on_click(() => run("layout.hide", { id: "panel" }))
      .child("Hide Diff ×");
    const tab = shown.find((c) => c.active);
    const { chat, agent, back } = this.chatIn(tab, space);
    const backButton = h_flex().id("panel-back-chat").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).bg(t.chrome).text_color(t.accent).border_1().border_color(t.accent)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click(() => { run("tab.select", { id: back }); run("tab.settle", { id: tab.id }); })
      .child(svg("mods/chat-tabs/chat.svg").size(14)).child("Back to chat");
    return h_flex().size_full().min_w(0).pr(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .when(!collapsed, el => el.child(
        h_flex().w(sidebarWidth).h_full().flex_none().pl(lightsPadding).pr(10).gap(4).items_center()
          .child(h_flex().flex_1().min_w(0).gap(8).items_center()
            .child(image("frame/welcome/herdr.png").size(20).rounded(5))
            .child(div().font_semibold().text_size(13.5).text_color(t.foreground).truncate().child("Herdr")))
          .child(button("search", svg("mods/workspace-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" })).tooltip("Search"))
          .child(button("sidebar-toggle", svg("mods/workspace-chrome/sidebar.svg").size(15), toggleSidebar).tooltip("Collapse sidebar"))
      ))
      .when(collapsed, el => el.child(
        h_flex().h_full().flex_none().pl(lightsPadding).pr(6).items_center()
          .child(button("sidebar-toggle", svg("mods/workspace-chrome/sidebar.svg").size(15), toggleSidebar).tooltip("Expand sidebar"))
      ))
      .child(div().w(1).h(18).flex_none().bg(t.border))
      .child(h_flex().flex_1().min_w(0).h_full().pl(8).gap(3).items_center()
        .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().children(shown.map(item)))
        .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
        .when(Boolean(back && !chat), el => el.child(backButton))
        .when(previewOpen, el => el.child(previewCloseButton))
        .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/chat-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
          .child(button("maximize", w.platform === "windows" ? svg(`mods/chat-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
          .child(button("close-window", w.platform === "windows" ? svg("mods/chat-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close")))));
  }
}
