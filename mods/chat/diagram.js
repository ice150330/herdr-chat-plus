// Detects ASCII / Unicode box-drawing diagrams (architecture, sequence, flow,
// tree) in fenced code blocks and converts them into a column-aligned vector
// geometry + semantic token representation so boxes, junctions, and arrows
// align to the exact pixel even when labels mix CJK, symbols, and ASCII.

const DIAGRAM_LANGS = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "ascii",
  "diagram",
  "art",
  "box",
  "flow",
  "arch",
  "architecture",
  "sequence",
  "tree",
]);

const EXPLICIT_DIAGRAM_LANGS = new Set([
  "ascii",
  "diagram",
  "art",
  "box",
  "flow",
  "arch",
  "architecture",
  "sequence",
]);

const BOX_CHAR_RE = /[┌┐└┘─│├┤┬┴┼╭╮╰╯═║╔╗╚╝╠╣╦╩╬━┃┏┓┗┛┣┫┳┻╋╌╍╎╏┄┅┆┇┈┉┊┋]/g;
const ARROW_RE = /(?:<--+|--+>|<-+─+|─+-+>|──+[▶►]|◀──+|◄──+|<==+|==+>|<->|<=>|->|<-|=>|[▶▼▲◀►◄→←↑↓⟶⟵⟹⟸])/;
const ASCII_BORDER_RE = /\+[-=]{2,}\+/;
const ASCII_BOX_ROW_RE = /(?:^|\s)\|[^|\n]{1,80}\|(?:\s|$)/;
const PIPE_CONNECTOR_RE = /^\s*[│║┃|↓↑▼▲v^](?:\s+[│║┃|↓↑▼▲v^])*\s*$/;
const TREE_ROW_RE = /^\s*(?:[│┃ ]*)[├└┣┗][─━]{1,2}\s+\S/;
const SEQ_LIFELINE_RE = /^\s*[│║┃|](?:\s{3,}[│║┃|])+\s*$/;
const SEQ_MSG_RE = /[│║┃|]\s*(?:──+|─+|--+|==+|◀|◄|<)[^\n]*(?:▶|►|>|──+|--+|==+)\s*[│║┃|]/;
const BOX_CORNER_RE = /[┌┐└┘╭╮╰╯╔╗╚╝┏┓┗┛]/g;
const MD_TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

// Box-drawing connectivity table: { l, r, u, d } for exact 1px GPUI grid geometry.
const BOX_GEOM = {
  "─": { l: 1, r: 1 }, "━": { l: 1, r: 1 }, "═": { l: 1, r: 1 },
  "┄": { l: 1, r: 1 }, "┅": { l: 1, r: 1 }, "┈": { l: 1, r: 1 }, "┉": { l: 1, r: 1 },
  "╌": { l: 1, r: 1 }, "╍": { l: 1, r: 1 },
  "│": { u: 1, d: 1 }, "┃": { u: 1, d: 1 }, "║": { u: 1, d: 1 },
  "┆": { u: 1, d: 1 }, "┇": { u: 1, d: 1 }, "┊": { u: 1, d: 1 }, "┋": { u: 1, d: 1 },
  "╎": { u: 1, d: 1 }, "╏": { u: 1, d: 1 },
  "┌": { r: 1, d: 1 }, "╭": { r: 1, d: 1 }, "┏": { r: 1, d: 1 }, "╔": { r: 1, d: 1 },
  "┐": { l: 1, d: 1 }, "╮": { l: 1, d: 1 }, "┓": { l: 1, d: 1 }, "╗": { l: 1, d: 1 },
  "└": { r: 1, u: 1 }, "╰": { r: 1, u: 1 }, "┗": { r: 1, u: 1 }, "╚": { r: 1, u: 1 },
  "┘": { l: 1, u: 1 }, "╯": { l: 1, u: 1 }, "┛": { l: 1, u: 1 }, "╝": { l: 1, u: 1 },
  "├": { u: 1, d: 1, r: 1 }, "┣": { u: 1, d: 1, r: 1 }, "╠": { u: 1, d: 1, r: 1 },
  "┤": { u: 1, d: 1, l: 1 }, "┫": { u: 1, d: 1, l: 1 }, "╣": { u: 1, d: 1, l: 1 },
  "┬": { l: 1, r: 1, d: 1 }, "┳": { l: 1, r: 1, d: 1 }, "╦": { l: 1, r: 1, d: 1 },
  "┴": { l: 1, r: 1, u: 1 }, "┻": { l: 1, r: 1, u: 1 }, "╩": { l: 1, r: 1, u: 1 },
  "┼": { l: 1, r: 1, u: 1, d: 1 }, "╋": { l: 1, r: 1, u: 1, d: 1 }, "╬": { l: 1, r: 1, u: 1, d: 1 },
};

const ARROW_TIPS = new Set(["▶", "►", "◀", "◄", "▼", "▲", "→", "←", "↓", "↑", "⟶", "⟵", "⟹", "⟸"]);

export function charCols(ch) {
  const cp = ch.codePointAt(0);
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x1f300
  ) {
    return 2;
  }
  return 1;
}

export function displayCols(str) {
  let cols = 0;
  for (const ch of String(str ?? "")) cols += charCols(ch);
  return cols;
}

export function detectDiagram(code, lang = "") {
  const normLang = String(lang ?? "").trim().toLowerCase();
  if (!DIAGRAM_LANGS.has(normLang)) return null;
  const raw = String(code ?? "").replace(/\r\n/g, "\n").replace(/\t/g, "    ");
  const lines = raw.split("\n");
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 3) return null;

  if (nonEmpty.length >= 2 && MD_TABLE_SEP_RE.test(nonEmpty[1]) && nonEmpty.every((l) => l.includes("|"))) {
    return null;
  }

  let boxLines = 0;
  let boxCharCount = 0;
  let boxCornerCount = 0;
  let asciiBorderLines = 0;
  let asciiBoxRowLines = 0;
  let arrowLines = 0;
  let pipeConnectorLines = 0;
  let treeLines = 0;
  let seqLifelineLines = 0;
  let seqMsgLines = 0;
  let shellPromptLines = 0;
  let maxCols = 0;

  for (const line of lines) {
    const cols = displayCols(line);
    if (cols > maxCols) maxCols = cols;
    if (!line.trim()) continue;
    const boxes = line.match(BOX_CHAR_RE);
    if (boxes) {
      boxLines++;
      boxCharCount += boxes.length;
    }
    const corners = line.match(BOX_CORNER_RE);
    if (corners) boxCornerCount += corners.length;
    if (ASCII_BORDER_RE.test(line)) asciiBorderLines++;
    if (ASCII_BOX_ROW_RE.test(line)) asciiBoxRowLines++;
    if (ARROW_RE.test(line)) arrowLines++;
    if (PIPE_CONNECTOR_RE.test(line)) pipeConnectorLines++;
    if (TREE_ROW_RE.test(line)) treeLines++;
    if (SEQ_LIFELINE_RE.test(line)) seqLifelineLines++;
    if (SEQ_MSG_RE.test(line)) seqMsgLines++;
    if (/^\s*[$%]\s+\S/.test(line)) shellPromptLines++;
  }

  if (normLang === "" && shellPromptLines >= 2 && boxLines === 0 && asciiBorderLines === 0) {
    return null;
  }

  const isUnicodeDiagram = boxLines >= 2 && boxCharCount >= 6;
  const isAsciiBoxDiagram = asciiBorderLines >= 2 && (arrowLines >= 1 || pipeConnectorLines >= 1 || asciiBoxRowLines >= 1 || asciiBorderLines >= 3);
  const isSequenceDiagram = (seqLifelineLines >= 2 && arrowLines >= 1) || (seqMsgLines >= 1 && (seqLifelineLines >= 1 || seqMsgLines >= 2));
  const isFlowDiagram = arrowLines >= 2 && pipeConnectorLines >= 1;
  const isExplicit = EXPLICIT_DIAGRAM_LANGS.has(normLang);

  if (!isUnicodeDiagram && !isAsciiBoxDiagram && !isSequenceDiagram && !isFlowDiagram && !isExplicit) {
    return null;
  }

  let kind = "diagram";
  let label = "Diagram";
  if (normLang === "sequence" || (isSequenceDiagram && seqLifelineLines >= 2 && boxCornerCount < 8)) {
    kind = "sequence";
    label = "Sequence Diagram";
  } else if (normLang === "tree" || (treeLines >= 2 && treeLines >= boxLines - 1 && arrowLines === 0 && asciiBorderLines === 0)) {
    kind = "tree";
    label = "Structure Tree";
  } else if (normLang === "arch" || normLang === "architecture" || ((isUnicodeDiagram || isAsciiBoxDiagram) && (arrowLines >= 1 || pipeConnectorLines >= 1))) {
    kind = "architecture";
    label = "Architecture Diagram";
  } else if (normLang === "flow" || arrowLines >= 2) {
    kind = "flow";
    label = "Flow Diagram";
  }

  return {
    kind,
    label,
    maxCols,
    lineCount: lines.length,
  };
}

const TOKEN_RE = new RegExp(
  [
    "(?<arrow>(?:<--+|--+>|<-+─+|─+-+>|──+[▶►]|◀──+|◄──+|<==+|==+>|<->|<=>|->|<-|=>|[▶▼▲◀►◄→←↑↓⟶⟵⟹⟸]))",
    "(?<box>(?:[┌┐└┘─│├┤┬┴┼╭╮╰╯═║╔╗╚╝╠╣╦╩╬━┃┏┓┗┛┣┫┳┻╋╌╍╎╏┄┅┆┇┈┉┊┋]+|\\+[-=]{2,}\\+|(?<=^|\\s)\\|(?=$|\\s)))",
    "(?<badge>(?:[①②③④⑤⑥⑦⑧⑨⑩]|\\[[A-Z0-9_/+.-]{2,12}\\]))",
    "(?<note>(?:\\([^()\\n]{1,42}\\)|（[^（）\\n]{1,42}）))",
  ].join("|"),
  "g",
);

export function tokenizeDiagramLine(line) {
  const clean = String(line ?? "").replace(/\t/g, "    ");
  if (!clean) return [{ kind: "text", text: " ", col: 0, cols: 1 }];
  const tokens = [];
  let cursor = 0;
  let col = 0;
  TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = TOKEN_RE.exec(clean)) !== null) {
    if (match.index > cursor) {
      const seg = clean.slice(cursor, match.index);
      const segCols = displayCols(seg);
      pushToken(tokens, "text", seg, col, segCols);
      col += segCols;
    }
    const g = match.groups ?? {};
    const kind = g.arrow ? "arrow" : g.box ? "box" : g.badge ? "badge" : "note";
    const segCols = displayCols(match[0]);
    pushToken(tokens, kind, match[0], col, segCols);
    col += segCols;
    cursor = match.index + match[0].length;
  }
  if (cursor < clean.length) {
    const seg = clean.slice(cursor);
    const segCols = displayCols(seg);
    pushToken(tokens, "text", seg, col, segCols);
  }
  return tokens.length ? tokens : [{ kind: "text", text: " ", col: 0, cols: 1 }];
}

function pushToken(list, kind, text, col, cols) {
  if (!text) return;
  const prev = list[list.length - 1];
  if (prev && prev.kind === kind && prev.col + prev.cols === col) {
    prev.text += text;
    prev.cols += cols;
  } else {
    list.push({ kind, text, col, cols });
  }
}

// Build a column-indexed vertical lookup so ASCII `+` corners know whether
// they connect upward/downward to `|` / `│` on neighboring rows.
function buildVerticalMap(rawLines) {
  return rawLines.map((line) => {
    const map = new Map();
    let col = 0;
    for (const ch of line) {
      const w = charCols(ch);
      if (ch === "|" || ch === "+" || BOX_GEOM[ch]?.u || BOX_GEOM[ch]?.d) {
        map.set(col, ch);
      }
      col += w;
    }
    return map;
  });
}

// Convert tokenized lines into exact pixel-grid primitives per row:
// - hLines: merged horizontal 1px runs { col, cols, colorKey: "box"|"arrow", halfL?, halfR? }
// - vLines: vertical 1px lines { col, halfU?, halfD?, colorKey }
// - labels: positioned text/badge/note/arrow-tip runs { col, maxCols, kind, text }
function buildGridRows(rawLines, tokenizedLines) {
  const vMaps = buildVerticalMap(rawLines);
  return tokenizedLines.map((tokens, rowIdx) => {
    const hLines = [];
    const vLines = [];
    const labels = [];
    const prevV = rowIdx > 0 ? vMaps[rowIdx - 1] : null;
    const nextV = rowIdx + 1 < vMaps.length ? vMaps[rowIdx + 1] : null;

    // Collect vertical wall columns on this row to prevent text bleeding over a box wall.
    const wallCols = [];

    const addCellGeom = (col, g, colorKey) => {
      if (g.l && g.r) {
        const last = hLines[hLines.length - 1];
        if (last && last.colorKey === colorKey && !last.halfL && !last.halfR && last.col + last.cols === col) {
          last.cols += 1;
        } else {
          hLines.push({ col, cols: 1, colorKey });
        }
      } else if (g.l) {
        hLines.push({ col, cols: 1, colorKey, halfL: true });
      } else if (g.r) {
        hLines.push({ col, cols: 1, colorKey, halfR: true });
      }
      if (g.u || g.d) {
        vLines.push({ col, halfU: Boolean(g.u && !g.d), halfD: Boolean(g.d && !g.u), colorKey });
        if (g.u && g.d) wallCols.push(col);
      }
    };

    for (const tok of tokens) {
      if (tok.kind === "box") {
        let c = tok.col;
        const chars = [...tok.text];
        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i];
          const w = charCols(ch);
          if (BOX_GEOM[ch]) {
            addCellGeom(c, BOX_GEOM[ch], "box");
          } else if (ch === "-" || ch === "=") {
            addCellGeom(c, { l: 1, r: 1 }, "box");
          } else if (ch === "|") {
            addCellGeom(c, { u: 1, d: 1 }, "box");
          } else if (ch === "+") {
            const leftConn = i > 0 && (chars[i - 1] === "-" || chars[i - 1] === "=" || Boolean(BOX_GEOM[chars[i - 1]]?.r));
            const rightConn = i + 1 < chars.length && (chars[i + 1] === "-" || chars[i + 1] === "=" || Boolean(BOX_GEOM[chars[i + 1]]?.l));
            const upConn = Boolean(prevV?.has(c));
            const downConn = Boolean(nextV?.has(c));
            addCellGeom(c, {
              l: leftConn ? 1 : 0,
              r: rightConn ? 1 : 0,
              u: upConn ? 1 : 0,
              d: downConn ? 1 : 0,
            }, "box");
          }
          c += w;
        }
        continue;
      }

      if (tok.kind === "arrow") {
        let c = tok.col;
        const chars = [...tok.text];
        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i];
          const w = charCols(ch);
          if (ch === "─" || ch === "━" || ch === "═" || ch === "-" || ch === "=") {
            addCellGeom(c, { l: 1, r: 1 }, "arrow");
          } else if (ch === ">") {
            addCellGeom(c, { l: 1 }, "arrow");
            labels.push({ col: c, cols: w, kind: "arrow", text: "▶", center: true });
          } else if (ch === "<") {
            addCellGeom(c, { r: 1 }, "arrow");
            labels.push({ col: c, cols: w, kind: "arrow", text: "◀", center: true });
          } else if (ARROW_TIPS.has(ch)) {
            if (ch === "▶" || ch === "►" || ch === "→") addCellGeom(c, { l: 1 }, "arrow");
            else if (ch === "◀" || ch === "◄" || ch === "←") addCellGeom(c, { r: 1 }, "arrow");
            labels.push({ col: c, cols: w, kind: "arrow", text: ch, center: true });
          } else {
            labels.push({ col: c, cols: w, kind: "arrow", text: ch });
          }
          c += w;
        }
        continue;
      }

      // Trim pure-whitespace text runs (positioned layout doesn't need empty space divs).
      if (!tok.text.trim()) continue;
      // Preserve leading spaces via column offset so text sits at its exact visual start column.
      const leadMatch = /^ +/.exec(tok.text);
      const lead = leadMatch ? leadMatch[0].length : 0;
      const trimmed = tok.text.slice(lead).replace(/ +$/, "");
      if (!trimmed) continue;
      labels.push({
        col: tok.col + lead,
        cols: displayCols(trimmed),
        kind: tok.kind,
        text: trimmed,
      });
    }

    // Attach optional maxCols clip before the next vertical box wall on this row.
    wallCols.sort((a, b) => a - b);
    for (const lbl of labels) {
      if (lbl.kind === "arrow") continue;
      const nextWall = wallCols.find((wc) => wc > lbl.col);
      if (nextWall != null) {
        lbl.maxCols = Math.max(1, nextWall - lbl.col);
      }
    }

    return { hLines, vLines, labels };
  });
}

const DIAGRAM_CACHE = new Map();
const DIAGRAM_CACHE_MAX = 256;

export function parseDiagram(code, lang = "") {
  const key = `${lang}\0${code}`;
  if (DIAGRAM_CACHE.has(key)) return DIAGRAM_CACHE.get(key);
  const meta = detectDiagram(code, lang);
  if (!meta) {
    if (DIAGRAM_CACHE.size >= DIAGRAM_CACHE_MAX) DIAGRAM_CACHE.clear();
    DIAGRAM_CACHE.set(key, null);
    return null;
  }
  const normalized = String(code ?? "").replace(/\r\n/g, "\n").replace(/\t/g, "    ");
  const rawLines = normalized.split("\n");
  const lines = rawLines.map(tokenizeDiagramLine);
  const rows = buildGridRows(rawLines, lines);
  const result = { ...meta, lines, rows };
  if (DIAGRAM_CACHE.size >= DIAGRAM_CACHE_MAX) DIAGRAM_CACHE.clear();
  DIAGRAM_CACHE.set(key, result);
  return result;
}
