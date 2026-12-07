// "Hide terminal" without zoom: the chat's agent terminal steps out of the
// chat's tab into a tab of its own, settled so tab lists leave it out, and
// whatever else sits beside the chat stays. "Show terminal" brings it back.
// Herdr places a terminal by its labels (herdr.space, herdr.tab): parking
// takes its pane and those labels away, and labelling it again adopts it
// into that tab, still running. `chat.tab` on the terminal remembers the
// chat's tab while it's away. The chat and its pane header each keep a copy
// of this file (a mod can't import another's): change both together.

import { exec, hc, panes, home, window as appWindow } from "herdr";

function isLocalWindows() {
  try { if (typeof process !== "undefined" && process?.platform === "win32") return true; } catch {}
  try { if (typeof appWindow === "function" && appWindow()?.platform === "windows") return true; } catch {}
  try { if (typeof home === "function" && /^[A-Za-z]:[\\/]/.test(home() ?? "")) return true; } catch {}
  return false;
}

// 直接调用 herdr-app CLI 执行同步命令，避免在 Windows 下依赖 sh。
export async function herdr(command, args) {
  const payload = JSON.stringify(args);
  const h = typeof home === "function" ? (home() ?? "") : "";
  const candidates = isLocalWindows()
    ? [
        "herdr-app",
        ...(h ? [`${h}\\AppData\\Local\\Programs\\herdr-app\\herdr-app.exe`] : []),
      ]
    : [
        "herdr-app",
        ...(h ? [`${h}/.local/bin/herdr-app`] : []),
        "/Applications/Herdr.app/Contents/MacOS/Herdr",
        "/Applications/Agents/Herdr.app/Contents/MacOS/Herdr",
      ];
  let r = null;
  let lastError = null;
  for (const bin of candidates) {
    try {
      const res = await exec(bin, ["do", command, payload]);
      r = res;
      if (res.code !== 127 && res.code !== 9009) break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!r) throw lastError ?? new Error("herdr-app CLI not found");
  let out = null;
  try { out = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error ?? (r.stderr.trim() || `${command} failed`));
  return out;
}

const local = (id) => String(id).split("/").pop();
const machine = (address) => (address.includes("/") ? address.split("/")[0] : null);
// 跨平台短暂停顿：Windows 下使用 Python sleep，类 Unix 直接调用 sleep
const pause = async (s) => {
  const sec = Number(s) || 0.1;
  if (isLocalWindows()) {
    try { await exec("python", ["-c", `import time; time.sleep(${sec})`]); return; } catch {}
    try { await exec("py", ["-3", "-c", `import time; time.sleep(${sec})`]); return; } catch {}
  }
  try { await exec("sleep", [String(sec)]); return; } catch {}
  await exec("sh", ["-c", `sleep ${sec}`]).catch(() => {});
};

async function labels(address) {
  const r = await hc(["get", address, "--json"]);
  try { return JSON.parse(r.stdout).labels ?? {}; } catch { return {}; }
}

// Parks the terminal and labels it into `tab` of `space` (ids on its machine).
async function moveTo(address, space, tab) {
  await herdr("terminal.park", { terminal: address });
  // The park lands once the machine replies: until then, new labels would be lost.
  let parked = false;
  for (let i = 0; i < 30; i++) {
    if (!(await labels(address))["herdr.tab"]) { parked = true; break; }
    await pause(0.1);
  }
  if (!parked) throw new Error("Timed out waiting for terminal to park");
  await hc(["label", address, `herdr.space=${space}`, `herdr.tab=${tab}`]);
}

// The tab whose chat this terminal belongs to, as panes() names tabs.
export function chatTab(term) {
  const id = term?.labels?.["chat.tab"];
  const m = term ? machine(term.address) : null;
  return id ? (m ? `${m}/${id}` : id) : null;
}

// Whether the terminal is out of the chat's tab, in its own.
export function away(term) {
  const id = term?.labels?.["chat.tab"];
  return Boolean(id && term.labels["herdr.tab"] && term.labels["herdr.tab"] !== id);
}

// Moves the terminal out of `fromTab` (the chat's) into a new settled tab.
export async function hide(term, fromTab) {
  const space = term?.labels?.["herdr.space"];
  if (!space) throw new Error("The terminal isn't in a space");
  const tab = "tb" + Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  await hc(["label", term.address, `chat.tab=${local(fromTab)}`]);
  await moveTo(term.address, space, tab);
  // Herdr adopts it on its next look: settle the tab once it exists.
  const m = machine(term.address);
  for (let i = 0; i < 30; i++) {
    await pause(0.1);
    try { return await herdr("tab.settle", { id: m ? `${m}/${tab}` : tab }); } catch {}
  }
}

// Brings the terminal back into the chat's tab.
export async function show(term) {
  const tab = term?.labels?.["chat.tab"];
  const space = term?.labels?.["herdr.space"];
  if (!tab || !space) return;
  await moveTo(term.address, space, tab);
  await hc(["label", term.address, "chat.tab="]);
}

// Switch the existing pair in place. Never split, swap, park or kill on a
// view toggle. Restore terminals parked by older versions before selecting.
export async function switchView(chatPane, terminal, mode) {
  let chat;
  for (let i = 0; i < 30; i++) {
    chat = panes().find((p) => p.pane === chatPane && p.mod === "chat");
    if (chat) break;
    await pause(0.1);
  }
  if (!chat) throw new Error("This chat pane is no longer available");
  if (mode === "terminal" && away(terminal)) await show(terminal);
  let target;
  for (let i = 0; i < 30; i++) {
    target = mode === "chat" ? panes().find((p) => p.pane === chatPane)
      : panes().find((p) => p.terminal === terminal.address && p.tab === chat.tab);
    if (target) break;
    await pause(0.1);
  }
  if (!target) throw new Error("The agent terminal is no longer available");
  if (!target.zoomed) await herdr("pane.zoom", { pane: target.pane });
  await herdr("pane.focus", { pane: target.pane });
}
