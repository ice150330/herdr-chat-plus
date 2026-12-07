// Presentation-only projections: keep the source transcript and its keys intact.
const SETTING = /^\/(effort|model|fast|permissions|config|settings|vim|theme|output-style|color)(?:\s|$)/;
export function compactSettings(entries) {
  const result = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.command && SETTING.test(entry.text ?? "")) {
      const next = entries[index + 1];
      const success = next?.kind === "notice" && next.event === "settings_changed";
      const cancelled = next?.kind === "output" && /^cancelled\.?$/i.test(next.text.trim());
      const match = success && /^Set effort level to (\S+)/i.exec(next.text);
      const text = match ? `Effort · ${match[1]}` : cancelled ? `${entry.text} · cancelled`
        : success ? next.text : entry.text;
      result.push({ ...entry, kind: "notice", event: "settings_changed", text,
        detail: [entry.text, next && (success || cancelled) ? next.detail ?? next.text : null].filter(Boolean).join("\n"),
        aliasKeys: success || cancelled ? [entry.key, next.key] : [entry.key] });
      if (success || cancelled) index++;
      continue;
    }
    result.push(entry);
  }
  return result;
}
// GPUI truncates horizontal overflow but still honors embedded newlines.
export const summaryLine = text => String(text ?? "").split(/\r?\n/).find(line => line.trim())?.trim() ?? "";
export const commandPreview = text => String(text ?? "").replace(/\s+/g, " ").trim();
export function toolSummary(items, running = false) {
  const active = running && items.find(item => item.result === null);
  if (active || items.length === 1) {
    const item = active || items[0];
    const summary = summaryLine(item.summary);
    return `${item.name}${summary ? " · " + summary : ""}`;
  }
  const groups = new Map(), edited = new Set();
  for (const item of items) {
    const name = item.name.toLowerCase();
    const category = /^(edit|write|multiedit|apply_patch|file_change|edit_file|write_file|replace_file_content|multi_replace_file_content)$/.test(name) ? "edits"
      : /^(read|read_file|file_read|view_file|list_dir)$/.test(name) ? "reads"
      : /^(grep|glob|search|file_search|grep_search|find_by_name)$/.test(name) ? "searches"
      : /^(bash|shell|exec_command|write_stdin|command_execution|run_command)$/.test(name) ? "commands"
      : /^(web|websearch|webfetch|web_search|web_fetch|search_web)$/.test(name) ? "web calls"
      : /^(task|agent|spawn_agent|invoke_subagent|manage_subagents|swarm)$/.test(name) ? "agents" : item.name;
    if (category === "edits" && item.changes?.length) {
      if (item.commands?.length) groups.set("commands", (groups.get("commands") ?? 0) + item.commands.length);
      for (const file of item.changes) {
        if (edited.has(file.path)) continue;
        edited.add(file.path);
        groups.set(category, (groups.get(category) ?? 0) + 1);
      }
      continue;
    }
    if (category === "edits") {
      let input = item.input;
      if (typeof input === "string") { try { input = JSON.parse(input); } catch {} }
      const path = input?.file_path ?? input?.path ?? input?.Path ?? input?.TargetFile;
      if (path && edited.has(path)) continue;
      if (path) edited.add(path);
    }
    groups.set(category, (groups.get(category) ?? 0) + 1);
  }
  const labels = {edits:["edit","edits"],reads:["read","reads"],searches:["search","searches"],commands:["command","commands"],"web calls":["web call","web calls"],agents:["agent","agents"]};
  return [...groups].map(([category,count]) => `${count} ${labels[category]?.[count === 1 ? 0 : 1] ?? category}`).join(" · ");
}

// Split a list of entries into user-delimited turns while keeping user entries
// aligned 1-to-1 between raw compacted entries and withChanges(compacted).
function splitTurns(entries = []) {
  const turns = [];
  let i = 0;
  while (i < entries.length) {
    if (entries[i]?.kind === "user") {
      turns.push({ user: entries[i], items: [] });
      i++;
      continue;
    }
    const items = [];
    while (i < entries.length && entries[i]?.kind !== "user") {
      items.push(entries[i]);
      i++;
    }
    if (turns.length && turns[turns.length - 1].items.length === 0) {
      turns[turns.length - 1].items = items;
    } else {
      turns.push({ user: null, items });
    }
  }
  return turns;
}

// ChatGPT-style master turn folding: collapse the entire turn's intermediate
// thinking, tool calls, and pre-final updates into ONE top-level toggle above
// the final reply, while preserving strict chronological interleaving inside
// the expanded drawer (never lumping all thoughts together before all tools).
export function foldThoughtProcess(displayEntries = [], rawEntries = null, opts = {}) {
  const working = Boolean(opts?.working);
  const displayTurns = splitTurns(displayEntries);
  const rawTurns = rawEntries ? splitTurns(rawEntries) : displayTurns;
  const aligned = rawTurns.length === displayTurns.length;
  const out = [];

  for (let ti = 0; ti < displayTurns.length; ti++) {
    const dTurn = displayTurns[ti];
    if (dTurn.user) out.push(dTurn.user);
    const displayItems = dTurn.items;
    if (!displayItems.length) continue;
    const rawItems = aligned ? rawTurns[ti].items : displayItems;
    const isLastTurn = ti === displayTurns.length - 1;

    const hasProcess = rawItems.some((e) => e?.kind === "thinking" || e?.kind === "tools");
    if (!hasProcess) {
      out.push(...displayItems);
      continue;
    }

    let lastAssistantIdx = -1;
    let lastProcessIdx = -1;
    for (let k = rawItems.length - 1; k >= 0; k--) {
      const kind = rawItems[k]?.kind;
      if (lastAssistantIdx < 0 && kind === "assistant") lastAssistantIdx = k;
      if (lastProcessIdx < 0 && (kind === "thinking" || kind === "tools")) lastProcessIdx = k;
      if (lastAssistantIdx >= 0 && lastProcessIdx >= 0) break;
    }

    // Preserve the final assistant reply outside the master toggle whenever it
    // follows the process steps, or when a finished turn has no later reply.
    const preserveLastAssistant = lastAssistantIdx >= 0
      && (lastAssistantIdx > lastProcessIdx || !(isLastTurn && working));
    const finalAssistantKey = preserveLastAssistant ? rawItems[lastAssistantIdx]?.key ?? null : null;

    const processSteps = [];
    const foldedKeys = new Set();
    for (let k = 0; k < rawItems.length; k++) {
      const e = rawItems[k];
      if (!e) continue;
      const isProcess = e.kind === "thinking" || e.kind === "tools";
      const isIntermediate = e.kind === "assistant" && e.key !== finalAssistantKey;
      if (!isProcess && !isIntermediate) continue;
      if (e.key) foldedKeys.add(e.key);
      if (e.kind === "thinking") {
        const text = (e.text ?? "").trim();
        if (!text) continue;
        const prev = processSteps[processSteps.length - 1];
        if (prev?.kind === "thinking") {
          if (prev.text !== text && !prev.text.endsWith(text)) {
            processSteps[processSteps.length - 1] = { ...prev, text: `${prev.text}\n\n${text}` };
          }
        } else {
          processSteps.push({ ...e, text });
        }
      } else if (e.kind === "tools") {
        const items = Array.isArray(e.items) ? e.items : [];
        if (!items.length) continue;
        const prev = processSteps[processSteps.length - 1];
        if (prev?.kind === "tools") {
          processSteps[processSteps.length - 1] = { ...prev, items: [...prev.items, ...items] };
        } else {
          processSteps.push({ ...e, items: [...items] });
        }
      } else {
        processSteps.push(e);
      }
    }

    if (!processSteps.length) {
      out.push(...displayItems);
      continue;
    }

    const preserved = displayItems.filter((e) => {
      if (!e) return false;
      if (e.kind === "thinking" || e.kind === "tools") return false;
      if (e.kind === "assistant" && foldedKeys.has(e.key)) return false;
      return true;
    });

    let thoughtCount = 0;
    let toolCount = 0;
    let noteCount = 0;
    for (const step of processSteps) {
      if (step.kind === "thinking") thoughtCount++;
      else if (step.kind === "tools") toolCount += step.items?.length ?? 1;
      else if (step.kind === "assistant") noteCount++;
    }

    out.push({
      kind: "thought_group",
      key: `thought-group-${processSteps[0].key}`,
      steps: processSteps,
      thoughtCount,
      toolCount,
      noteCount,
      hasReply: Boolean(finalAssistantKey),
    });
    out.push(...preserved);
  }
  return out;
}
