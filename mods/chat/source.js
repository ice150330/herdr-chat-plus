// Finds the session log an agent terminal is writing, and reads it as it grows.
import { exec } from "herdr";
import * as fs from "fs/promises";
import { Buffer } from "buffer";

// Start this far from the end of a long log; earlier history is skipped.
const TAIL_BYTES = 4 * 1024 * 1024;
const TAIL_CHUNK_BYTES = 4 * 1024 * 1024;

const sh = (script, args, on) => exec("sh", ["-c", script, "sh", ...args], { on });

export const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);

export function agentKind(term) {
  const argv0 = term?.argv?.[0]?.split("/").pop() ?? "";
  const what = `${term?.report?.app ?? ""} ${term?.foreground?.name ?? ""} ${term?.program?.key ?? ""} ${argv0}`.toLowerCase();
  return what.includes("claude") ? "claude" : what.includes("codex") ? "codex" : /\b(agy|antigravity)\b/.test(what) ? "agy" : null;
}

// Claude Code writes ~/.claude/sessions/<pid>.json with the live session id.
const CLAUDE = `
for p in "$1" $(pgrep -P "$1"); do
  f="$HOME/.claude/sessions/$p.json"
  [ -f "$f" ] || continue
  id=$(sed -n 's/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$f")
  [ -n "$id" ] || continue
  log=$(ls "$HOME"/.claude/projects/*/"$id".jsonl 2>/dev/null | head -1)
  [ -n "$log" ] && echo "$log" && exit 0
done`;

// An open rollout is a candidate, not proof after an in-process fork.
const CODEX = `
kids=$(pgrep -P "$1" | tr '\\n' ' ')
grand=$(for k in $kids; do pgrep -P "$k"; done | tr '\\n' ' ')
for p in "$1" $kids $grand; do
  { lsof -nP -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p'; ls -l "/proc/$p/fd" 2>/dev/null | sed 's/.* -> //'; } | grep '/sessions/.*rollout-.*\\.jsonl$'
done | sort -u | { files=$(cat); [ "$(printf '%s\\n' "$files" | grep -c .)" = 1 ] && printf '%s\\n' "$files"; }`;

// Antigravity (agy) writes ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl.
// Root user conversations always begin at step 0 with USER_INPUT; subagents begin with SYSTEM_MESSAGE.
const AGY = `
kids=$(pgrep -P "$1" 2>/dev/null | tr '\\n' ' ')
grand=$(for k in $kids; do pgrep -P "$k" 2>/dev/null; done | tr '\\n' ' ')
pids="$1 $kids $grand"
ids=$(ps -o args= -p "$1" 2>/dev/null | grep -Eo -- '--conversation[= ][0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}')
if [ -z "$ids" ]; then
  ids=$(ps -o args= -p $pids 2>/dev/null | grep -Eo -- '--conversation[= ][0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}')
fi
if [ -z "$ids" ]; then
  # Prefer the CLI process's own open presence/conversation handles before
  # scanning child/grandchild daemons that may be shared across sessions.
  ids=$({ lsof -nP -p "$1" -Fn 2>/dev/null | sed -n 's/^n//p'; ls -l "/proc/$1/fd" 2>/dev/null | sed 's/.* -> //'; } | grep -Eo '/antigravity-cli/(presence|conversations|brain)/[0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}$' | sort -u)
fi
if [ -z "$ids" ]; then
  ids=$(for p in $kids $grand; do
    { lsof -nP -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p'; ls -l "/proc/$p/fd" 2>/dev/null | sed 's/.* -> //'; }
  done | grep -Eo '/antigravity-cli/(presence|conversations|brain)/[0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}$' | sort -u)
fi
best=""
for id in $ids; do
  d="$HOME/.gemini/antigravity-cli/brain/$id/.system_generated/logs"
  log=""
  if [ -f "$d/transcript_full.jsonl" ]; then log="$d/transcript_full.jsonl"
  elif [ -f "$d/transcript.jsonl" ]; then log="$d/transcript.jsonl"
  fi
  [ -n "$log" ] || continue
  head -n 1 "$log" 2>/dev/null | grep -q '"USER_INPUT"' || continue
  if [ -z "$best" ] || [ "$log" -nt "$best" ]; then best="$log"; fi
done
[ -n "$best" ] && printf '%s\\n' "$best"`;

export async function locate(term, kind) {
  const pid = term?.foreground?.pid;
  if (!pid) return null;
  const on = machineOf(term.address);
  const script = kind === "codex" ? CODEX : kind === "agy" ? AGY : CLAUDE;
  const r = await sh(script, [String(pid), term.foreground.cwd ?? ""], on);
  return r.stdout.trim().split("\n")[0] || null;
}

// Track raw byte offsets in Python before UTF-8 decoding so splitting a
// multi-byte character at the tail boundary never shifts future offsets, and
// cap each read well below Herdr's 8 MiB exec stdout limit.
export const TAIL_PY = `
import json, os, sys
path, off, budget, skip, cap = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] == "1", int(sys.argv[5])
size = os.path.getsize(path)
trunc = False
if off < 0:
    off = max(0, size - budget)
    skip = off > 0
    trunc = skip
elif off > size:
    off = 0
    skip = False
MAX_LINE = 2 * 1024 * 1024
end = min(size, off + cap)
with open(path, "rb") as f:
    f.seek(off)
    data = f.read(max(0, end - off))
    if b"\\n" not in data and end < size:
        # Advance cleanly across an oversized single JSONL record (e.g. giant
        # base64 or tool dump) instead of stalling or exceeding stdout caps.
        scan = end
        found_nl = -1
        while scan < size and scan - off < 64 * 1024 * 1024:
            step = f.read(min(1024 * 1024, size - scan))
            if not step: break
            idx = step.find(b"\\n")
            if idx >= 0:
                found_nl = (scan - off) + idx
                if len(data) + idx <= 4 * 1024 * 1024:
                    data += step[:idx + 1]
                break
            if len(data) < 4 * 1024 * 1024:
                data += step
            scan += len(step)
        if found_nl >= 0 and b"\\n" not in data:
            # Oversized record (>4 MiB): skip past it safely while keeping offset monotonic.
            off += found_nl + 1
            skip = False
            sys.stdout.write(f"{off} {int(trunc)} {int(skip)} {size}\\n")
            sys.exit(0)
cut = data.rfind(b"\\n")
if cut < 0:
    sys.stdout.write(f"{off} {int(trunc)} {int(skip)} {size}\\n")
    sys.exit(0)
chunk = data[:cut + 1]
off += cut + 1
if skip:
    chunk = chunk.split(b"\\n", 1)[1]
    skip = False
if len(chunk) > MAX_LINE:
    slim = []
    for raw_line in chunk.splitlines():
        if len(raw_line) > MAX_LINE:
            try:
                obj = json.loads(raw_line)
                if obj.get("type") == "compacted":
                    raw_line = b'{"type":"compacted"}'
                elif isinstance(obj.get("content"), str) and len(obj["content"]) > 200000:
                    obj["content"] = obj["content"][:200000] + "\\n...[truncated huge output]"
                    raw_line = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            except Exception:
                continue
        slim.append(raw_line)
    chunk = b"\\n".join(slim) + (b"\\n" if slim else b"")
sys.stdout.write(f"{off} {int(trunc)} {int(skip)} {size}\\n")
sys.stdout.write(chunk.decode("utf-8", errors="replace"))
`;

// Reads complete new lines from `file` since the last call.
export class Tail {
  constructor(file, on, bytes = TAIL_BYTES) {
    this.bytes = bytes;
    this.file = file;
    this.on = on;
    this.offset = null;
    this.skipFirst = false;
    this.truncated = false;
  }

  async readLocal() {
    if (this.on || typeof fs === "undefined" || typeof fs?.stat !== "function") return null;
    const st = await fs.stat(this.file).catch(() => null);
    if (!st || !Number.isFinite(st.size)) return null;
    const size = st.size;
    if (this.offset !== null && size === this.offset) return [];
    const first = this.offset === null;
    let off = first ? Math.max(0, size - this.bytes) : (this.offset > size ? 0 : this.offset);
    let skip = first ? off > 0 : this.skipFirst;
    const trunc = first && off > 0;
    if (typeof fs.open === "function") {
      // Incremental byte-range read: only read newly appended bytes instead of
      // re-reading the entire multi-megabyte transcript on every log update.
      const fh = await fs.open(this.file, "r").catch(() => null);
      if (fh && typeof fh.read === "function") {
        try {
          const out = [];
          let curOff = off;
          let curSkip = skip;
          for (let guard = 0; guard < 16 && curOff < size; guard++) {
            const toRead = Math.min(size - curOff, TAIL_CHUNK_BYTES);
            const buf = Buffer.allocUnsafe(toRead);
            let got = 0;
            while (got < toRead) {
              const res = await fh.read(buf, got, toRead - got, curOff + got);
              const n = res?.bytesRead ?? 0;
              if (n <= 0) break;
              got += n;
            }
            if (got <= 0) break;
            const part = buf.subarray(0, got);
            const cut = part.lastIndexOf(0x0a);
            if (cut < 0) {
              if (got >= TAIL_CHUNK_BYTES) return null;
              break;
            }
            let chunk = part.subarray(0, cut + 1);
            curOff += cut + 1;
            if (curSkip) {
              const nl = chunk.indexOf(0x0a);
              chunk = nl >= 0 ? chunk.subarray(nl + 1) : Buffer.alloc(0);
              curSkip = false;
            }
            const text = chunk.toString("utf8");
            if (text) out.push(...text.split("\n").filter(Boolean));
          }
          this.offset = curOff;
          if (first) this.truncated = trunc;
          this.skipFirst = curSkip;
          return out;
        } catch {
          // Fall through to readFile / TAIL_PY.
        } finally {
          await fh.close?.().catch(() => {});
        }
      }
    }
    // Fallback when fs.open is unavailable in the runtime: cap at 16 MiB.
    if (typeof fs.readFile !== "function" || size > 16 * 1024 * 1024) return null;
    const raw = await fs.readFile(this.file).catch(() => null);
    if (!raw || typeof raw === "string") return null;
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const total = buf.length;
    off = first ? Math.max(0, total - this.bytes) : (this.offset > total ? 0 : this.offset);
    skip = first ? off > 0 : this.skipFirst;
    const slice = buf.subarray(off, total);
    const cut = slice.lastIndexOf(0x0a);
    if (cut < 0) {
      this.offset = off;
      if (first) this.truncated = trunc;
      this.skipFirst = skip;
      return [];
    }
    let chunk = slice.subarray(0, cut + 1);
    off += cut + 1;
    if (skip) {
      const nl = chunk.indexOf(0x0a);
      chunk = nl >= 0 ? chunk.subarray(nl + 1) : Buffer.alloc(0);
      skip = false;
    }
    this.offset = off;
    if (first) this.truncated = trunc;
    this.skipFirst = skip;
    const text = chunk.toString("utf8");
    return text ? text.split("\n").filter(Boolean) : [];
  }

  async read() {
    const localLines = await this.readLocal();
    if (localLines !== null) return localLines;
    const out = [];
    let targetSize = null;
    for (let guard = 0; guard < 64; guard++) {
      const first = this.offset === null;
      const r = await exec("python3", [
        "-c", TAIL_PY, this.file, String(first ? -1 : this.offset),
        String(this.bytes), this.skipFirst ? "1" : "0", String(TAIL_CHUNK_BYTES),
      ], { on: this.on, timeout: 60000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "can't read the session log");
      const nl = r.stdout.indexOf("\n");
      const [nextOff, trunc, nextSkip, fileSize] = (nl < 0 ? r.stdout : r.stdout.slice(0, nl)).trim().split(" ").map(Number);
      const prevOff = this.offset;
      this.offset = nextOff;
      if (first) this.truncated = Boolean(trunc);
      this.skipFirst = Boolean(nextSkip);
      if (targetSize === null) targetSize = fileSize;
      const body = nl < 0 ? "" : r.stdout.slice(nl + 1);
      if (body) out.push(...body.split("\n").filter(Boolean));
      if (this.offset >= targetSize || this.offset === prevOff || !body && first) break;
    }
    return out;
  }
}

// Fork candidates are offered explicitly: a sibling branch is not proof of
// which thread the running TUI currently owns.
export async function forkCandidates(file, term) {
  const script = `
import json,pathlib,sys
cwd=sys.argv[2]
root=pathlib.Path.home()/".codex"/"sessions"
found=[]
for path in root.rglob("rollout-*.jsonl"):
    try:
        with path.open() as stream: m=json.loads(stream.readline()).get("payload",{})
        if m.get("cwd")==cwd and m.get("originator")=="codex-tui":
            found.append({"file":str(path),"id":m["id"],"timestamp":m.get("timestamp","")})
    except Exception: pass
print(json.dumps(sorted(found,key=lambda x:x["timestamp"],reverse=True)))
`;
  const result = await exec("python3", ["-c", script, file ?? "", term.foreground?.cwd ?? ""], { on: machineOf(term.address) });
  if (result.code !== 0) return [];
  try { return JSON.parse(result.stdout); } catch { return []; }
}
