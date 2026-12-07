import { exec, home, window as appWindow } from "herdr";

// 从图片文件头解析像素尺寸（PNG、JPEG、GIF、WebP），无需第三方依赖。
const SIZE = `
import re, struct, subprocess, sys
try: b = open(sys.argv[1], "rb").read(262144)
except OSError: sys.exit(1)
def out(w, h): print(w, h); sys.exit(0)
if b[:8] == b"\\x89PNG\\r\\n\\x1a\\n": out(*struct.unpack(">II", b[16:24]))
if b[:6] in (b"GIF87a", b"GIF89a"): out(*struct.unpack("<HH", b[6:10]))
if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
    k = b[12:16]
    if k == b"VP8 ": w, h = struct.unpack("<HH", b[26:30]); out(w & 0x3fff, h & 0x3fff)
    if k == b"VP8L": v = int.from_bytes(b[21:25], "little"); out((v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1)
    if k == b"VP8X": out(int.from_bytes(b[24:27], "little") + 1, int.from_bytes(b[27:30], "little") + 1)
if b[:2] == b"\\xff\\xd8":
    i = 2
    while i + 9 < len(b):
        if b[i] != 0xFF: i += 1; continue
        m = b[i + 1]
        if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC): h, w = struct.unpack(">HH", b[i + 5:i + 9]); out(w, h)
        i += 2 + struct.unpack(">H", b[i + 2:i + 4])[0]
if sys.platform == "darwin":
    try:
        s = subprocess.check_output(["sips", "-g", "pixelWidth", "-g", "pixelHeight", sys.argv[1]], stderr=subprocess.DEVNULL, text=True)
        mw = re.search(r"pixelWidth:\\s*(\\d+)", s)
        mh = re.search(r"pixelHeight:\\s*(\\d+)", s)
        if mw and mh: out(int(mw.group(1)), int(mh.group(1)))
    except Exception:
        pass
sys.exit(1)
`;

function isLocalWindows() {
  try { if (typeof process !== "undefined" && process?.platform === "win32") return true; } catch {}
  try { if (typeof appWindow === "function" && appWindow()?.platform === "windows") return true; } catch {}
  try { if (typeof home === "function" && /^[A-Za-z]:[\\/]/.test(home() ?? "")) return true; } catch {}
  return false;
}

export async function imageSize(path) {
  const args = ["-c", SIZE, path];
  const candidates = isLocalWindows()
    ? [["python", args], ["py", ["-3", ...args]], ["python3", args]]
    : [["python3", args], ["python", args]];
  let r = null;
  for (const [cmd, cmdArgs] of candidates) {
    try {
      const res = await exec(cmd, cmdArgs);
      r = res;
      if (res.code !== 9009 && res.code !== 127) break;
    } catch {}
  }
  const [w, h] = (r?.stdout ?? "").trim().split(" ").map(Number);
  return w > 0 && h > 0 ? { w, h } : null;
}
