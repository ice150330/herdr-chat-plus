// Task progress & current project details aggregation for the top-right HUD card.

function parseInput(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeStatus(raw) {
  const value = String(raw ?? "pending").toLowerCase().trim();
  if (value === "done" || value === "completed") return "completed";
  if (value === "in_progress" || value === "in-progress" || value === "running" || value === "active") return "in_progress";
  if (value === "failed" || value === "error") return "failed";
  if (value === "skipped" || value === "cancelled" || value === "canceled") return "skipped";
  return "pending";
}

function flattenActions(item) {
  const input = parseInput(item?.input);
  if (!input) return [];
  if (Array.isArray(input.tool_uses)) {
    return input.tool_uses.map((call) => ({
      name: String(call?.recipient_name ?? "").replace(/^functions\./, ""),
      input: parseInput(call?.parameters) ?? call?.parameters,
    }));
  }
  return [{ name: String(item?.name ?? ""), input }];
}

export function extractTasks(entries = []) {
  let snapshot = [];
  let explanation = "";
  const incremental = new Map();
  let nextTaskId = 1;
  let lastSource = null;

  for (const entry of entries) {
    if (entry?.kind !== "tools" || !Array.isArray(entry.items)) continue;
    for (const item of entry.items) {
      for (const action of flattenActions(item)) {
        const name = action.name ?? "";
        const input = action.input;
        if (!input || typeof input !== "object") continue;

        if (/(?:^|:)TodoWrite$/.test(name) && Array.isArray(input.todos)) {
          snapshot = input.todos
            .filter((t) => t?.content)
            .map((t) => ({
              text: String(t.content).trim(),
              activeForm: String(t.activeForm ?? "").trim(),
              status: normalizeStatus(t.status),
            }));
          explanation = "";
          lastSource = "snapshot";
        } else if (/(?:^|:)update_plan$/.test(name) && Array.isArray(input.plan)) {
          snapshot = input.plan
            .filter((t) => t?.step)
            .map((t) => ({
              text: String(t.step).trim(),
              activeForm: "",
              status: normalizeStatus(t.status),
            }));
          explanation = typeof input.explanation === "string" ? input.explanation.trim() : "";
          lastSource = "snapshot";
        } else if (/(?:^|:)update_steps$/.test(name) && Array.isArray(input.steps)) {
          snapshot = input.steps
            .filter((s) => s?.title || s?.step || s?.content)
            .map((s) => ({
              text: String(s.title ?? s.step ?? s.content).trim(),
              activeForm: "",
              status: normalizeStatus(s.status),
            }));
          explanation = "";
          lastSource = "snapshot";
        } else if (/(?:^|:)TaskCreate$/.test(name) && (input.subject || input.title)) {
          const id = String(input.taskId ?? input.id ?? nextTaskId++);
          incremental.set(id, {
            text: String(input.subject ?? input.title).trim(),
            activeForm: String(input.activeForm ?? "").trim(),
            status: normalizeStatus(input.status ?? "pending"),
          });
          lastSource = "incremental";
        } else if (/(?:^|:)TaskUpdate$/.test(name) && input.taskId != null) {
          const id = String(input.taskId);
          const prev = incremental.get(id) ?? { text: `Task #${id}`, activeForm: "", status: "pending" };
          if (String(input.status ?? "").toLowerCase() === "deleted") {
            incremental.delete(id);
          } else {
            incremental.set(id, {
              text: input.subject ? String(input.subject).trim() : prev.text,
              activeForm: input.activeForm ? String(input.activeForm).trim() : prev.activeForm,
              status: input.status ? normalizeStatus(input.status) : prev.status,
            });
          }
          lastSource = "incremental";
        }
      }
    }
  }

  const items = lastSource === "incremental" ? [...incremental.values()] : snapshot;
  const done = items.filter((t) => t.status === "completed").length;
  const inProgress = items.filter((t) => t.status === "in_progress").length;
  const total = items.length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return { items, done, inProgress, total, pct, explanation };
}

export function summarizeSessionChanges(entries = []) {
  const byPath = new Map();
  for (const entry of entries) {
    if (entry?.kind !== "changes" || !Array.isArray(entry.files)) continue;
    for (const file of entry.files) {
      if (!file?.path) continue;
      const prev = byPath.get(file.path);
      if (!prev) {
        byPath.set(file.path, { ...file });
      } else {
        byPath.set(file.path, {
          ...file,
          added: prev.added == null || file.added == null ? null : prev.added + file.added,
          removed: prev.removed == null || file.removed == null ? null : prev.removed + file.removed,
          diff: [prev.diff, file.diff].filter(Boolean).join("\n"),
        });
      }
    }
  }
  const files = [...byPath.values()];
  let added = 0;
  let removed = 0;
  let hasStats = false;
  for (const file of files) {
    if (Number.isFinite(file.added)) { added += file.added; hasStats = true; }
    if (Number.isFinite(file.removed)) { removed += file.removed; hasStats = true; }
  }
  return {
    count: files.length,
    added: hasStats ? added : null,
    removed: hasStats ? removed : null,
    files,
  };
}

export function formatTokens(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

function stripAnsiCodes(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function parseCountdownMs(text) {
  if (!text) return null;
  let totalMs = 0;
  let matched = false;
  const re = /(\d+)\s*(d|天|h|hr|hrs|小时|m|min|mins|分)/gi;
  for (const m of String(text).matchAll(re)) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(n)) continue;
    matched = true;
    if (unit === "d" || unit === "天") totalMs += n * 86400000;
    else if (unit.startsWith("h") || unit === "小时") totalMs += n * 3600000;
    else totalMs += n * 60000;
  }
  return matched && totalMs > 0 ? totalMs : null;
}

function parseQuotaWindow(text, labelPattern, now) {
  const re = new RegExp(`(?:^|[\\s|·,:：/])(${labelPattern})\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?)%([^|\\n·]*)`, "i");
  const match = re.exec(text);
  if (!match) return null;
  const rawPct = Number(match[2]);
  if (!Number.isFinite(rawPct)) return null;
  const tail = match[3] ?? "";
  const isUsed = /\bused\b|已用/i.test(tail);
  const isRemaining = /\b(?:left|rem(?:aining)?)\b|剩余/i.test(tail) || !isUsed;
  const usedPct = isRemaining ? Math.max(0, Math.min(100, 100 - rawPct)) : Math.max(0, Math.min(100, rawPct));
  const countdownMs = parseCountdownMs(tail);
  return {
    pct: Math.round(usedPct),
    resetsAt: countdownMs != null ? now + countdownMs : null,
  };
}

export function parseQuotaFromScreen(screen, now = Date.now()) {
  const clean = stripAnsiCodes(screen);
  if (!clean.trim()) return null;
  const lines = clean.split(/\r?\n/).reverse();
  for (const line of lines) {
    if (!/(?:5h|7d|周|weekly|quota|配额)/i.test(line)) continue;
    const fiveHour = parseQuotaWindow(line, "5h", now);
    const sevenDay = parseQuotaWindow(line, "7d|weekly|wk|周", now);
    if (fiveHour || sevenDay) return { fiveHour, sevenDay };
  }
  return null;
}

export function formatResetCountdown(resetsAt, now = Date.now()) {
  if (resetsAt == null) return "";
  const ms = typeof resetsAt === "number"
    ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt)
    : Date.parse(resetsAt);
  if (!Number.isFinite(ms)) return "";
  const diff = ms - now;
  if (diff <= 0) return "now";
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function quotaSummary(snapshot, now = Date.now()) {
  const limits = snapshot?.limits ?? null;
  const build = (win) => {
    if (!win || !Number.isFinite(win.pct)) return null;
    const usedPct = Math.max(0, Math.min(100, Math.round(win.pct)));
    const remainingPct = 100 - usedPct;
    const tone = remainingPct <= 15 ? "crit" : remainingPct <= 30 ? "warn" : "ok";
    return {
      usedPct,
      remainingPct,
      resetText: formatResetCountdown(win.resetsAt, now),
      tone,
    };
  };
  const fiveHour = build(limits?.fiveHour);
  const sevenDay = build(limits?.sevenDay);
  return {
    fiveHour,
    sevenDay,
    hasAny: Boolean(fiveHour || sevenDay),
    fetchedAt: snapshot?.fetchedAt ?? 0,
    source: snapshot?.source ?? null,
  };
}

function collectTerminalSubagents(allTerminals, rootAddress, depth = 0, seen = new Set()) {
  if (!rootAddress || !Array.isArray(allTerminals)) return [];
  const kids = allTerminals.filter((t) => t && t.parent === rootAddress && t.state === "live" && !seen.has(t.address));
  const out = [];
  for (const kid of kids) {
    seen.add(kid.address);
    const status = kid.status === "working" ? "working"
      : kid.status === "blocked" || kid.status === "error" ? "blocked"
      : kid.status === "done" ? "completed"
      : "idle";
    out.push({
      id: `term:${kid.address}`,
      source: "terminal",
      address: kid.address,
      name: kid.title || kid.program?.name || kid.address,
      detail: kid.program?.name && kid.title && kid.title !== kid.program.name ? kid.program.name : kid.address,
      status,
      depth,
    });
    out.push(...collectTerminalSubagents(allTerminals, kid.address, depth + 1, seen));
  }
  return out;
}

export function extractSubagents({ termAddress = null, allTerminals = [], entries = [] } = {}) {
  const result = collectTerminalSubagents(allTerminals, termAddress, 0, new Set(termAddress ? [termAddress] : []));

  // Also include sub-agent tool invocations (running anywhere, or belonging to the latest turn).
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.kind === "user" && !entries[i]?.command) { lastUserIdx = i; break; }
  }
  let callSeq = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry?.kind !== "tools" || !Array.isArray(entry.items)) continue;
    const inLatestTurn = i > lastUserIdx;
    for (const item of entry.items) {
      const running = item?.result === null;
      if (!running && !inLatestTurn) continue;
      for (const action of flattenActions(item)) {
        const name = String(action.name ?? "");
        const input = action.input && typeof action.input === "object" ? action.input : {};
        const isSwarmAdd = /(?:^|:)swarm$/.test(name) && input.action === "add";
        const isSubagentTool = /(?:^|:)(invoke_subagent|spawn_agent|Agent|Task)$/.test(name) || isSwarmAdd;
        if (!isSubagentTool) continue;
        const role = input.Role ?? input.role ?? input.name ?? input.description ?? input.subagent_type ?? input.TypeName ?? "Sub-agent";
        const detail = input.TypeName ?? input.subagent_type ?? input.model ?? (isSwarmAdd ? "swarm" : name.split(":").pop());
        const status = running ? "working" : item?.error ? "failed" : "completed";
        result.push({
          id: `tool:${item?.id ?? `${entry.key}-${callSeq++}`}`,
          source: "tool",
          address: null,
          name: String(role).trim() || "Sub-agent",
          detail: detail && String(detail) !== String(role) ? String(detail) : "",
          status,
          depth: 0,
        });
      }
    }
  }
  return result;
}

export function projectSummary({
  space = null,
  pane = null,
  term = null,
  machine = null,
  agentLabel = null,
  modelLabel = null,
  context = null,
  changes = null,
  promptCount = 0,
  running = null,
  homeDir = null,
} = {}) {
  const cwd = pane?.cwd ?? term?.foreground?.cwd ?? term?.cwd ?? null;
  const normCmp = (p) => (typeof p === "string" ? (/^[A-Za-z]:[\\/]/.test(p) ? p.replace(/\\/g, "/").toLowerCase() : p) : "");
  const displayCwd = cwd && homeDir && normCmp(cwd).startsWith(normCmp(homeDir))
    ? `~${cwd.slice(homeDir.length) || ""}`
    : cwd;
  const baseName = cwd ? (cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || cwd) : null;
  const name = space?.name || baseName || "Workspace";
  const branch = pane?.branch ?? space?.branch ?? null;
  const status = term?.status ?? "idle";
  const ctx = context?.window > 0
    ? {
        used: context.used ?? 0,
        window: context.window,
        pct: Math.min(100, Math.max(0, Math.round((100 * (context.used ?? 0)) / context.window))),
      }
    : null;
  const statusLabel = running?.title
    ? running.title
    : status === "working" ? "Working"
    : status === "blocked" ? "Needs input"
    : status === "done" ? "Done"
    : "Idle";
  return {
    name,
    cwd,
    displayCwd,
    branch,
    machine: machine || "Local",
    isRemote: Boolean(machine),
    status,
    statusLabel,
    agentLabel: agentLabel || null,
    modelLabel: modelLabel || null,
    context: ctx,
    changes: changes ?? { count: 0, added: null, removed: null, files: [] },
    promptCount,
  };
}
