// 桌面平台能力适配（macOS / Linux / Windows）：剪贴板、文件选择器、打开文件与图片尺寸读取。
import { exec, home, window as appWindow, pickFiles as herdrPickFiles } from "herdr";
import { Buffer } from "buffer";

const sh = (script, ...args) => exec("sh", ["-c", script, "sh", ...args]);

// 判断当前本地运行环境是否为 Windows（兼容 GPUI 与 Node 测试环境）
export function isLocalWindows() {
  try {
    if (typeof process !== "undefined" && process?.platform === "win32") return true;
  } catch {}
  try {
    if (typeof appWindow === "function" && appWindow()?.platform === "windows") return true;
  } catch {}
  try {
    if (typeof home === "function" && /^[A-Za-z]:[\\/]/.test(home() ?? "")) return true;
  } catch {}
  return false;
}

// 跨平台调用 Python：本地 Windows 优先使用 python（避开 Microsoft Store 的 python3 占位符），远程或类 Unix 优先 python3
export async function execPython(args, options = {}) {
  const localWin = !options?.on && isLocalWindows();
  const candidates = localWin
    ? [["python", args], ["py", ["-3", ...args]], ["python3", args]]
    : [["python3", args], ["python", args]];
  let lastResult = null;
  let lastError = null;
  for (const [cmd, cmdArgs] of candidates) {
    try {
      const r = await exec(cmd, cmdArgs, options);
      lastResult = r;
      // 9009 为 Windows 应用商店占位符/命令不存在退出码，127 为类 Unix 命令不存在
      if (r.code !== 9009 && r.code !== 127) return r;
      if (r.stdout && r.stdout.trim()) return r;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastResult) return lastResult;
  throw lastError ?? new Error("Python runtime not found");
}

const ps = (script, ...args) => exec(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-STA", "-Command", script, ...args],
);

// 将文本写入系统剪贴板；若缺少剪贴板工具则返回 false。
export async function copyText(text) {
  if (isLocalWindows()) {
    const b64 = Buffer.from(String(text ?? ""), "utf8").toString("base64");
    const r = await ps(
      "$bytes = [Convert]::FromBase64String($args[0]); $txt = [System.Text.Encoding]::UTF8.GetString($bytes); Set-Clipboard -Value $txt",
      b64,
    ).catch(() => ({ code: 1 }));
    return r.code === 0;
  }
  const r = await sh(`
    if command -v pbcopy >/dev/null 2>&1; then printf "%s" "$1" | pbcopy
    elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then printf "%s" "$1" | wl-copy
    elif command -v xclip >/dev/null 2>&1; then printf "%s" "$1" | xclip -selection clipboard
    elif command -v xsel >/dev/null 2>&1; then printf "%s" "$1" | xsel --clipboard --input
    elif command -v wl-copy >/dev/null 2>&1; then printf "%s" "$1" | wl-copy
    elif q=$(command -v qdbus6 || command -v qdbus) && "$q" org.kde.klipper /klipper >/dev/null 2>&1; then "$q" org.kde.klipper /klipper setClipboardContents "$1"
    else exit 3; fi`, text);
  return r.code === 0;
}

// 将图片文件写入系统剪贴板；失败返回 false，无工具返回 "missing"。
export async function copyImage(path) {
  if (isLocalWindows()) {
    const b64 = Buffer.from(String(path ?? ""), "utf8").toString("base64");
    const r = await ps(`
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $p = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0]))
      if (-not (Test-Path -LiteralPath $p)) { exit 1 }
      $img = [System.Drawing.Image]::FromFile($p)
      try {
        $bmp = New-Object System.Drawing.Bitmap($img)
        try { [System.Windows.Forms.Clipboard]::SetImage($bmp) } finally { $bmp.Dispose() }
      } finally { $img.Dispose() }
    `, b64).catch(() => ({ code: 1 }));
    return r.code === 0;
  }
  const r = await sh(`
    if command -v osascript >/dev/null 2>&1; then
      osascript - "$1" >/dev/null 2>&1 <<'APPLESCRIPT'
use framework "AppKit"
use scripting additions
on run argv
  set img to current application's NSImage's alloc()'s initWithContentsOfFile:(item 1 of argv)
  if img is missing value then error "invalid image"
  set tiffData to img's TIFFRepresentation()
  set rep to current application's NSBitmapImageRep's imageRepWithData:tiffData
  set pngData to rep's representationUsingType:(current application's NSPNGFileType) |properties|:(missing value)
  set pb to current application's NSPasteboard's generalPasteboard()
  pb's clearContents()
  pb's setData:pngData forType:(current application's NSPasteboardTypePNG)
  pb's setData:tiffData forType:(current application's NSPasteboardTypeTIFF)
end run
APPLESCRIPT
    elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null 2>&1; then wl-copy --type image/png < "$1"
    elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -i "$1"
    elif command -v wl-copy >/dev/null 2>&1; then wl-copy --type image/png < "$1"
    else exit 3; fi`, path);
  return r.code === 3 ? "missing" : r.code === 0;
}

// 读取剪贴板中复制的文件路径列表（如资源管理器 Ctrl+C 或 Finder Cmd+C）。
export async function pasteClipboardFiles() {
  if (isLocalWindows()) {
    const r = await ps(`
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
        foreach ($f in [System.Windows.Forms.Clipboard]::GetFileDropList()) { [Console]::WriteLine($f) }
      }
    `).catch(() => ({ code: 1, stdout: "" }));
    if (r.code !== 0 || !r.stdout) return [];
    return r.stdout.split("\n").map((l) => l.replace(/\r$/, "").trim()).filter(Boolean);
  }
  const r = await sh(`
    if command -v osascript >/dev/null 2>&1; then
      osascript 2>/dev/null <<'APPLESCRIPT'
use framework "AppKit"
use scripting additions
set pb to current application's NSPasteboard's generalPasteboard()
set classes to current application's NSArray's arrayWithObject:(current application's NSURL)
set opts to current application's NSDictionary's dictionaryWithObject:true forKey:(current application's NSPasteboardURLReadingFileURLsOnlyKey)
set urls to pb's readObjectsForClasses:classes options:opts
if urls is missing value then return ""
set out to ""
repeat with u in urls
  set p to (u's |path|()) as text
  if p is not "" then set out to out & p & linefeed
end repeat
return out
APPLESCRIPT
    elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null 2>&1 && wl-paste --list-types 2>/dev/null | grep -q '^text/uri-list'; then
      wl-paste --type text/uri-list 2>/dev/null | sed -n 's|^file://||p' | python3 -c 'import sys,urllib.parse; print("\n".join(urllib.parse.unquote(l.strip()) for l in sys.stdin if l.strip()))'
    elif command -v xclip >/dev/null 2>&1 && xclip -selection clipboard -t TARGETS -o 2>/dev/null | grep -q '^text/uri-list'; then
      xclip -selection clipboard -t text/uri-list -o 2>/dev/null | sed -n 's|^file://||p' | python3 -c 'import sys,urllib.parse; print("\n".join(urllib.parse.unquote(l.strip()) for l in sys.stdin if l.strip()))'
    fi`);
  if (r.code !== 0 || !r.stdout) return [];
  return r.stdout.split("\n").map((l) => l.replace(/\r$/, "").trim()).filter(Boolean);
}

// 将剪贴板中的图片保存为 PNG 到指定路径：成功返回 true，无图片返回 false，无工具返回 "missing"。
export async function pasteImage(path) {
  if (isLocalWindows()) {
    const b64 = Buffer.from(String(path ?? ""), "utf8").toString("base64");
    const r = await ps(`
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $p = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0]))
      $img = [System.Windows.Forms.Clipboard]::GetImage()
      if ($null -eq $img) { exit 1 }
      try {
        $img.Save($p, [System.Drawing.Imaging.ImageFormat]::Png)
      } finally { $img.Dispose() }
    `, b64).catch(() => ({ code: 1 }));
    return r.code === 0;
  }
  const r = await sh(`
    if command -v osascript >/dev/null 2>&1; then
      osascript - "$1" >/dev/null 2>&1 <<'APPLESCRIPT'
use framework "AppKit"
use scripting additions
on run argv
  set pb to current application's NSPasteboard's generalPasteboard()
  set img to current application's NSImage's alloc()'s initWithPasteboard:pb
  if img is missing value then error "no image"
  set tiffData to img's TIFFRepresentation()
  if tiffData is missing value then error "no tiff"
  set rep to current application's NSBitmapImageRep's imageRepWithData:tiffData
  set pngData to rep's representationUsingType:(current application's NSPNGFileType) |properties|:(missing value)
  pngData's writeToFile:(item 1 of argv) atomically:true
end run
APPLESCRIPT
    elif command -v wl-paste >/dev/null 2>&1 && wl-paste --list-types 2>/dev/null | grep -q '^image/png'; then wl-paste --type image/png > "$1"
    elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -o > "$1" 2>/dev/null
    else exit 3; fi
    if [ -s "$1" ]; then exit 0; else rm -f "$1"; exit 1; fi`, path);
  return r.code === 3 ? "missing" : r.code === 0;
}

// 使用系统默认应用打开文件。
export function openFile(path) {
  if (isLocalWindows()) {
    return execPython(["-c", "import os, sys; os.startfile(sys.argv[1])", path]).catch(() => ({ code: 1, stdout: "", stderr: "" }));
  }
  return sh(`if command -v open >/dev/null 2>&1 && [ "$(uname)" = Darwin ]; then open "$1"; else xdg-open "$1" >/dev/null 2>&1 & fi`, path);
}

// 打开系统文件选择器（支持多选）；取消返回 []，不可用返回 null。
export async function pickFiles(prompt = "Attach to your message") {
  // 优先使用 Herdr 原生文件选择器（Windows / macOS / Linux 均原生支持）
  if (typeof herdrPickFiles === "function") {
    try {
      const chosen = await herdrPickFiles({ prompt, multiple: true });
      return Array.isArray(chosen) ? chosen : [];
    } catch {}
  }
  if (isLocalWindows()) {
    const b64 = Buffer.from(String(prompt ?? ""), "utf8").toString("base64");
    const r = await ps(`
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      $dlg = New-Object System.Windows.Forms.OpenFileDialog
      $dlg.Title = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[0]))
      $dlg.Multiselect = $true
      if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
        foreach ($f in $dlg.FileNames) { [Console]::WriteLine($f) }
      }
    `, b64).catch(() => ({ code: 1, stdout: "" }));
    if (r.code !== 0) return null;
    return r.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
  }
  const r = await sh(`
    if command -v osascript >/dev/null 2>&1; then
      osascript - "$1" <<'APPLESCRIPT'
on run argv
  set fs to choose file with prompt (item 1 of argv) with multiple selections allowed
  set out to ""
  repeat with f in fs
    set out to out & POSIX path of f & linefeed
  end repeat
  return out
end run
APPLESCRIPT
    elif command -v kdialog >/dev/null 2>&1; then kdialog --title "$1" --getopenfilename "$HOME" --multiple --separate-output
    elif command -v zenity >/dev/null 2>&1; then zenity --file-selection --multiple --separator="
" --title="$1"
    elif command -v yad >/dev/null 2>&1; then yad --file --multiple --separator="
" --title="$1"
    else exit 3; fi; true`, prompt);
  if (r.code === 3) return null;
  return r.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
}

export { imageSize } from "./image-size.js";
