// 查找智能体终端正在写入的会话日志，并随增长增量读取。
import { exec, home, window as appWindow } from "herdr";
import * as fs from "fs/promises";
import { Buffer } from "buffer";

// 长日志默认从末尾倒推读取的字节数。
const TAIL_BYTES = 4 * 1024 * 1024;
const TAIL_CHUNK_BYTES = 4 * 1024 * 1024;

const sh = (script, args, on) => exec("sh", ["-c", script, "sh", ...args], { on });

function isLocalWin() {
  try { if (typeof process !== "undefined" && process?.platform === "win32") return true; } catch {}
  try { if (typeof appWindow === "function" && appWindow()?.platform === "windows") return true; } catch {}
  try { if (typeof home === "function" && /^[A-Za-z]:[\\/]/.test(home() ?? "")) return true; } catch {}
  return false;
}

// 跨平台执行 Python：本地 Windows 优先 python，远程或类 Unix 优先 python3
async function runPy(args, options = {}) {
  const localWin = !options?.on && isLocalWin();
  const candidates = localWin
    ? [["python", args], ["py", ["-3", ...args]], ["python3", args]]
    : [["python3", args], ["python", args]];
  let lastResult = null;
  let lastError = null;
  for (const [cmd, cmdArgs] of candidates) {
    try {
      const r = await exec(cmd, cmdArgs, options);
      lastResult = r;
      if (r.code !== 9009 && r.code !== 127) return r;
      if (r.stdout && r.stdout.trim()) return r;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastResult) return lastResult;
  throw lastError ?? new Error("Python runtime not found");
}

export const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);

export function agentKind(term) {
  const argv0 = term?.argv?.[0]?.split(/[\\/]/).pop() ?? "";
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
// IMPORTANT: An agy process often watches multiple sibling `brain/<id>` folders in the same workspace,
// whereas `presence/<id>.lock` (and `conversations/<id>.db`) belong specifically to the session this
// process owns. Resolve strictly by tier (CLI flag > own presence lock > own conversation DB > own brain > child FDs)
// so two concurrent agy sessions in the same workspace never hijack each other's transcript.
const AGY = `
pick_best() {
  best=""
  for id in $1; do
    d="$HOME/.gemini/antigravity-cli/brain/$id/.system_generated/logs"
    log=""
    if [ -f "$d/transcript_full.jsonl" ]; then log="$d/transcript_full.jsonl"
    elif [ -f "$d/transcript.jsonl" ]; then log="$d/transcript.jsonl"
    fi
    [ -n "$log" ] || continue
    head -n 1 "$log" 2>/dev/null | grep -q '"USER_INPUT"' || continue
    if [ -z "$best" ] || [ "$log" -nt "$best" ]; then best="$log"; fi
  done
  [ -n "$best" ] && printf '%s\\n' "$best"
}
pick_from_fds() {
  fds="$1"
  for bucket in presence conversations brain; do
    ids=$(printf '%s\\n' "$fds" | grep -Eo "/antigravity-cli/$bucket/[0-9a-fA-F-]{36}" | grep -Eo '[0-9a-fA-F-]{36}$' | sort -u)
    [ -n "$ids" ] || continue
    hit=$(pick_best "$ids")
    [ -n "$hit" ] && printf '%s\\n' "$hit"
    return 0
  done
  return 1
}
kids=$(pgrep -P "$1" 2>/dev/null | tr '\\n' ' ')
grand=$(for k in $kids; do pgrep -P "$k" 2>/dev/null; done | tr '\\n' ' ')
pids="$1 $kids $grand"
ids=$(ps -o args= -p "$1" 2>/dev/null | grep -Eo -- '--conversation[= ][0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}')
if [ -n "$ids" ]; then
  hit=$(pick_best "$ids")
  [ -n "$hit" ] && printf '%s\\n' "$hit" && exit 0
fi
ids=$(ps -o args= -p $pids 2>/dev/null | grep -Eo -- '--conversation[= ][0-9a-fA-F-]{36}' | grep -Eo '[0-9a-fA-F-]{36}')
if [ -n "$ids" ]; then
  hit=$(pick_best "$ids")
  [ -n "$hit" ] && printf '%s\\n' "$hit" && exit 0
fi
fds_self=$({ lsof -nP -p "$1" -Fn 2>/dev/null | sed -n 's/^n//p'; ls -l "/proc/$1/fd" 2>/dev/null | sed 's/.* -> //'; })
if [ -n "$fds_self" ]; then
  if hit=$(pick_from_fds "$fds_self"); then
    [ -n "$hit" ] && printf '%s\\n' "$hit"
    exit 0
  fi
fi
fds_kids=$(for p in $kids $grand; do
  { lsof -nP -p "$p" -Fn 2>/dev/null | sed -n 's/^n//p'; ls -l "/proc/$p/fd" 2>/dev/null | sed 's/.* -> //'; }
done)
if [ -n "$fds_kids" ]; then
  if hit=$(pick_from_fds "$fds_kids"); then
    [ -n "$hit" ] && printf '%s\\n' "$hit"
    exit 0
  fi
fi`;

// Windows 原生会话日志定位器：使用 Toolhelp32 枚举进程树 + Restart Manager 检测文件锁句柄，无需 lsof/pgrep。
const LOCATE_WIN_PY = `
import ctypes, ctypes.wintypes as wt, glob, json, os, pathlib, re, sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

kind = sys.argv[1]
root_pid = int(sys.argv[2])
raw_argv = json.loads(sys.argv[3]) if len(sys.argv) > 3 else []
home = pathlib.Path.home()

# 枚举指定 PID 及其所有子孙进程
TH32CS_SNAPPROCESS = 0x2
class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD), ("cntUsage", wt.DWORD), ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD), ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", wt.LONG), ("dwFlags", wt.DWORD), ("szExeFile", wt.WCHAR * 260)
    ]

def process_tree(pid):
    k32 = ctypes.windll.kernel32
    snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    children = {}
    if snap and snap != -1:
        try:
            pe = PROCESSENTRY32W()
            pe.dwSize = ctypes.sizeof(pe)
            if k32.Process32FirstW(snap, ctypes.byref(pe)):
                while True:
                    children.setdefault(pe.th32ParentProcessID, []).append(pe.th32ProcessID)
                    if not k32.Process32NextW(snap, ctypes.byref(pe)):
                        break
        finally:
            k32.CloseHandle(snap)
    tree, q, seen = [], [pid], {pid}
    while q:
        cur = q.pop(0)
        tree.append(cur)
        for cid in children.get(cur, []):
            if cid not in seen:
                seen.add(cid)
                q.append(cid)
    return tree

class RM_UNIQUE_PROCESS(ctypes.Structure):
    _fields_ = [("dwProcessId", wt.DWORD), ("ProcessStartTime", wt.FILETIME)]

class RM_PROCESS_INFO(ctypes.Structure):
    _fields_ = [
        ("Process", RM_UNIQUE_PROCESS), ("strAppName", wt.WCHAR * 256),
        ("strServiceShortName", wt.WCHAR * 64), ("ApplicationType", wt.DWORD),
        ("AppStatus", wt.ULONG), ("TSSessionId", wt.DWORD), ("bRestartable", wt.BOOL)
    ]

def holder_pids(path_str):
    try:
        rm = ctypes.windll.rstrtmgr
        sess = wt.DWORD(0)
        key = ctypes.create_unicode_buffer(64)
        if rm.RmStartSession(ctypes.byref(sess), 0, key) != 0:
            return set()
        try:
            arr = (wt.LPCWSTR * 1)(path_str)
            if rm.RmRegisterResources(sess, 1, arr, 0, None, 0, None) != 0:
                return set()
            needed, count, reason = wt.UINT(0), wt.UINT(16), wt.DWORD(0)
            infos = (RM_PROCESS_INFO * 16)()
            res = rm.RmGetList(sess, ctypes.byref(needed), ctypes.byref(count), infos, ctypes.byref(reason))
            if res == 234 and needed.value > 0:
                infos = (RM_PROCESS_INFO * needed.value)()
                count = wt.UINT(needed.value)
                res = rm.RmGetList(sess, ctypes.byref(needed), ctypes.byref(count), infos, ctypes.byref(reason))
            if res != 0:
                return set()
            return {infos[i].Process.dwProcessId for i in range(count.value)}
        finally:
            rm.RmEndSession(sess)
    except Exception:
        return set()

tree = process_tree(root_pid)
tree_set = set(tree)

if kind == "claude":
    sess_dir = home / ".claude" / "sessions"
    proj_dir = home / ".claude" / "projects"
    for p in tree:
        f = sess_dir / f"{p}.json"
        if not f.is_file():
            continue
        try:
            sid = json.loads(f.read_text(encoding="utf-8", errors="replace")).get("sessionId")
            if not sid:
                continue
            hits = glob.glob(str(proj_dir / "*" / f"{sid}.jsonl"))
            if hits:
                print(hits[0])
                sys.exit(0)
        except Exception:
            pass
    sys.exit(0)

if kind == "codex":
    root = home / ".codex" / "sessions"
    if root.is_dir():
        candidates = sorted(root.rglob("rollout-*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:40]
        held = []
        for path in candidates:
            if holder_pids(str(path)) & tree_set:
                held.append(str(path))
                if len(held) > 1:
                    break
        if len(held) == 1:
            print(held[0])
    sys.exit(0)

if kind == "agy":
    ids = []
    # 1. 从启动参数提取显式 --conversation <uuid>
    joined = " ".join(str(x) for x in raw_argv)
    for m in re.finditer(r"--conversation[= ]([0-9a-fA-F-]{36})", joined):
        cid = m.group(1)
        if cid not in ids:
            ids.append(cid)
    # 2. 通过 Restart Manager 匹配当前进程（优先根进程，再进程树）持有的 presence/*.lock 文件
    if not ids:
        pres_dir = home / ".gemini" / "antigravity-cli" / "presence"
        if pres_dir.is_dir():
            own_ids, tree_ids = [], []
            for lock in sorted(pres_dir.glob("*.lock"), key=lambda p: p.stat().st_mtime, reverse=True):
                holders = holder_pids(str(lock))
                if not (holders & tree_set):
                    continue
                m = re.fullmatch(r"([0-9a-fA-F-]{36})\\.lock", lock.name)
                if not m:
                    continue
                cid = m.group(1)
                if root_pid in holders:
                    if cid not in own_ids: own_ids.append(cid)
                elif cid not in tree_ids:
                    tree_ids.append(cid)
            ids = own_ids or tree_ids
    # 3. 兜底：若未持有 presence.lock，再匹配当前进程树持有的 conversations/*.db
    if not ids:
        conv_dir = home / ".gemini" / "antigravity-cli" / "conversations"
        if conv_dir.is_dir():
            own_ids, tree_ids = [], []
            for db in sorted(conv_dir.glob("*.db"), key=lambda p: p.stat().st_mtime, reverse=True):
                holders = holder_pids(str(db))
                if not (holders & tree_set):
                    continue
                m = re.fullmatch(r"([0-9a-fA-F-]{36})\\.db", db.name)
                if not m:
                    continue
                cid = m.group(1)
                if root_pid in holders:
                    if cid not in own_ids: own_ids.append(cid)
                elif cid not in tree_ids:
                    tree_ids.append(cid)
            ids = own_ids or tree_ids
    best = None
    best_mtime = -1.0
    for cid in ids:
        d = home / ".gemini" / "antigravity-cli" / "brain" / cid / ".system_generated" / "logs"
        log = d / "transcript_full.jsonl"
        if not log.is_file():
            log = d / "transcript.jsonl"
        if not log.is_file():
            continue
        try:
            with log.open("r", encoding="utf-8", errors="replace") as fh:
                first = fh.readline()
            if '"USER_INPUT"' not in first:
                continue
            mt = log.stat().st_mtime
            if mt > best_mtime:
                best_mtime = mt
                best = str(log)
        except Exception:
            pass
    if best:
        print(best)
`;

export async function locate(term, kind) {
  const pid = term?.foreground?.pid;
  if (!pid) return null;
  const on = machineOf(term.address);
  if (!on && isLocalWin()) {
    const argv = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])];
    const r = await runPy(["-c", LOCATE_WIN_PY, kind ?? "claude", String(pid), JSON.stringify(argv)]);
    return (r?.stdout ?? "").trim().split(/\r?\n/)[0] || null;
  }
  const script = kind === "codex" ? CODEX : kind === "agy" ? AGY : CLAUDE;
  const r = await sh(script, [String(pid), term.foreground.cwd ?? ""], on);
  return r.stdout.trim().split("\n")[0] || null;
}

// Track raw byte offsets in Python before UTF-8 decoding so splitting a
// multi-byte character at the tail boundary never shifts future offsets, and
// cap each read well below Herdr's 8 MiB exec stdout limit.
export const TAIL_PY = `
import json, os, sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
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
      const r = await runPy([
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
import json, os, pathlib, sys
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
cwd = sys.argv[2]
norm = lambda p: os.path.normcase(os.path.normpath(p)) if p else ""
cwd_n = norm(cwd)
root = pathlib.Path.home()/".codex"/"sessions"
found = []
for path in root.rglob("rollout-*.jsonl"):
    try:
        with path.open(encoding="utf-8", errors="replace") as stream: m = json.loads(stream.readline()).get("payload",{})
        if norm(m.get("cwd","")) == cwd_n and m.get("originator") == "codex-tui":
            found.append({"file":str(path),"id":m["id"],"timestamp":m.get("timestamp","")})
    except Exception: pass
print(json.dumps(sorted(found,key=lambda x:x["timestamp"],reverse=True)))
`;
  const result = await runPy(["-c", script, file ?? "", term.foreground?.cwd ?? ""], { on: machineOf(term.address) });
  if (result.code !== 0) return [];
  try { return JSON.parse(result.stdout); } catch { return []; }
}
