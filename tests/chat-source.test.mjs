import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import * as fsPromises from "node:fs/promises";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../mods/chat/source.js", import.meta.url), "utf8");

function createTailClass(chunkOverride = null) {
  let code = source.replace(/^import .*;\n/gm, "").replace(/export /g, "");
  if (chunkOverride != null) {
    code = code.replace("const TAIL_CHUNK_BYTES = 4 * 1024 * 1024;", `const TAIL_CHUNK_BYTES = ${chunkOverride};`);
  }
  const execMock = async (cmd, args) => {
    const out = execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return { code: 0, stdout: out, stderr: "" };
  };
  return runInNewContext(`${code}\nTail`, { exec: execMock });
}

test("Tail preserves exact byte offsets when initial tail boundary splits multi-byte UTF-8 characters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-tail-"));
  const file = join(dir, "session.jsonl");
  try {
    const line1 = JSON.stringify({ id: 1, text: "中文🚀".repeat(20) }) + "\n";
    const line2 = JSON.stringify({ id: 2, text: "完整的第二条消息" }) + "\n";
    const buf1 = Buffer.from(line1, "utf8");
    const buf2 = Buffer.from(line2, "utf8");
    writeFileSync(file, Buffer.concat([buf1, buf2]));

    // Pick a byte budget that lands mid-codepoint inside line1's UTF-8 sequence
    const Tail = createTailClass();
    const budget = buf2.length + 11; // 11 bytes into the end of line1 (inside 3/4-byte UTF-8 sequence)
    const tail = new Tail(file, null, budget);

    const initial = await tail.read();
    assert.equal(tail.truncated, true);
    assert.equal(initial.length, 1);
    assert.equal(JSON.parse(initial[0]).id, 2);
    assert.equal(tail.offset, buf1.length + buf2.length);

    // Append line3 and ensure zero byte drift (the opening '{"id":3' is not eaten!)
    const line3 = JSON.stringify({ id: 3, text: "后续新增消息不会丢失" }) + "\n";
    appendFileSync(file, line3);
    const next = await tail.read();
    assert.equal(next.length, 1);
    assert.deepEqual(JSON.parse(next[0]), { id: 3, text: "后续新增消息不会丢失" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Tail paginates large reads across chunks and preserves skipFirst across unfinished lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-tail-chunk-"));
  const file = join(dir, "session.jsonl");
  try {
    const records = Array.from({ length: 25 }, (_, i) => JSON.stringify({ i, body: "x".repeat(120) }) + "\n");
    writeFileSync(file, records.join(""));

    // Small chunk cap (600 bytes) forces multiple Python invocations inside a single tail.read()
    const Tail = createTailClass(600);
    const tail = new Tail(file, null, 100_000);
    const all = await tail.read();
    assert.equal(tail.truncated, false);
    assert.equal(all.length, 25);
    assert.deepEqual(
      Array.from(all, (l) => JSON.parse(l).i),
      Array.from({ length: 25 }, (_, i) => i),
    );

    // Now test initial read landing inside an unfinished line (no newline yet in tail window)
    const file2 = join(dir, "unfinished.jsonl");
    const firstLine = JSON.stringify({ i: 0, body: "a".repeat(200) }) + "\n";
    const partialSecond = '{"i":1,"body":"still-writing';
    writeFileSync(file2, firstLine + partialSecond);

    const tail2 = new Tail(file2, null, 15); // lands inside partialSecond, no '\n' yet
    assert.deepEqual(Array.from(await tail2.read()), []);
    assert.equal(tail2.skipFirst, true);

    // Complete partialSecond (skipped because truncated) and write line 2
    appendFileSync(file2, '"}\n{"i":2,"body":"complete"}\n');
    const afterFinish = await tail2.read();
    assert.equal(afterFinish.length, 1);
    assert.equal(JSON.parse(afterFinish[0]).i, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Tail uses native local fs without spawning python3 when fs/promises is available", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-tail-local-"));
  const file = join(dir, "session.jsonl");
  try {
    let execCalls = 0;
    const code = source.replace(/^import .*;\n/gm, "").replace(/export /g, "");
    const Tail = runInNewContext(`${code}\nTail`, {
      exec: async () => { execCalls++; throw new Error("should not spawn python3 for local reads"); },
      fs: fsPromises,
      Buffer,
    });
    const line1 = JSON.stringify({ id: 1, text: "中文🚀测试" }) + "\n";
    const line2 = JSON.stringify({ id: 2, text: "第二条" }) + "\n";
    const b1 = Buffer.from(line1, "utf8");
    const b2 = Buffer.from(line2, "utf8");
    writeFileSync(file, Buffer.concat([b1, b2]));

    const tail = new Tail(file, null, b2.length + 5);
    const first = await tail.read();
    assert.equal(execCalls, 0);
    assert.equal(tail.truncated, true);
    assert.deepEqual(Array.from(first, (l) => JSON.parse(l).id), [2]);

    // No-op read when file size unchanged must return [] with 0 exec calls
    assert.deepEqual(Array.from(await tail.read()), []);
    assert.equal(execCalls, 0);

    // Append new line -> reads incrementally with 0 exec calls
    appendFileSync(file, JSON.stringify({ id: 3, text: "增量读取" }) + "\n");
    const next = await tail.read();
    assert.equal(execCalls, 0);
    assert.deepEqual(Array.from(next, (l) => JSON.parse(l).id), [3]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Tail.readLocal reads only newly appended byte ranges via fs.open without calling fs.readFile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-tail-inc-"));
  const file = join(dir, "session.jsonl");
  try {
    let readFileCalls = 0;
    let bytesReadTotal = 0;
    const wrappedFs = {
      stat: (...a) => fsPromises.stat(...a),
      readFile: async (...a) => { readFileCalls++; return fsPromises.readFile(...a); },
      open: async (...a) => {
        const fh = await fsPromises.open(...a);
        return {
          async read(buf, offset, length, position) {
            const res = await fh.read(buf, offset, length, position);
            bytesReadTotal += res.bytesRead;
            return res;
          },
          close: () => fh.close(),
        };
      },
    };
    const code = source.replace(/^import .*;\n/gm, "").replace(/export /g, "");
    const Tail = runInNewContext(`${code}\nTail`, {
      exec: async () => { throw new Error("should not spawn python3"); },
      fs: wrappedFs,
      Buffer,
    });
    const bigLine = JSON.stringify({ id: 1, pad: "x".repeat(4000) }) + "\n";
    writeFileSync(file, bigLine);
    const tail = new Tail(file, null, 100_000);
    const first = await tail.read();
    assert.equal(first.length, 1);
    assert.equal(readFileCalls, 0);

    // Append a small 30-byte line and verify we read ONLY ~30 bytes, not the 4KB prefix.
    bytesReadTotal = 0;
    const delta = JSON.stringify({ id: 2, ok: true }) + "\n";
    appendFileSync(file, delta);
    const next = await tail.read();
    assert.equal(readFileCalls, 0);
    assert.equal(bytesReadTotal, Buffer.byteLength(delta, "utf8"));
    assert.deepEqual(Array.from(next, (l) => JSON.parse(l).id), [2]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("TAIL_PY advances cleanly past oversized single JSONL records (>4 MiB) without stalling", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-tail-huge-"));
  const file = join(dir, "huge.jsonl");
  try {
    const line1 = JSON.stringify({ id: 1, text: "before" }) + "\n";
    const hugeLine = JSON.stringify({ id: 2, type: "GENERIC", content: "A".repeat(4_600_000) }) + "\n";
    const line3 = JSON.stringify({ id: 3, text: "after" }) + "\n";
    writeFileSync(file, line1 + hugeLine + line3);

    const Tail = createTailClass();
    const tail = new Tail(file, null, 8 * 1024 * 1024);
    const lines = await tail.read();
    const ids = Array.from(lines, (l) => JSON.parse(l).id);
    assert.ok(ids.includes(1));
    assert.ok(ids.includes(3));
    assert.equal(tail.offset, Buffer.byteLength(line1 + hugeLine + line3));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AGY locate prioritizes presence.lock > conversations.db > brain and never hijacks newer sibling brain dirs", { skip: process.platform === "win32" }, () => {
  const homeDir = mkdtempSync(join(tmpdir(), "chat-agy-home-"));
  try {
    const idOwn = "a5bd7370-5a4a-4b0c-ad6a-101378fcd5d1";
    const idSibling = "c90bd1fd-4b69-402a-a331-ff50116952ee";
    const idBrandNew = "11111111-2222-3333-4444-555555555555";
    const makeLog = (id, mtimeSec) => {
      const logDir = join(homeDir, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs");
      mkdirSync(logDir, { recursive: true });
      const logFile = join(logDir, "transcript_full.jsonl");
      writeFileSync(logFile, JSON.stringify({ type: "USER_INPUT", content: "hi" }) + "\n");
      utimesSync(logFile, mtimeSec, mtimeSec);
      return logFile;
    };
    const ownLog = makeLog(idOwn, 1700000000);
    const siblingLog = makeLog(idSibling, 1700000500); // much newer mtime!

    const agyMatch = /const AGY = `([\s\S]*?)`;/.exec(source);
    assert.ok(agyMatch);
    const agyScript = agyMatch[1].replace(/\\\\/g, "\\");
    // Extract pick_best + pick_from_fds to unit-test the exact shell tier resolution.
    const helperEnd = agyScript.indexOf("\nkids=");
    const helpers = agyScript.slice(0, helperEnd);

    // Case 1: Process holds presence/<idOwn>.lock AND watches brain/<idSibling> (newer mtime) -> MUST pick ownLog!
    const fds1 = [
      `${homeDir}/.gemini/antigravity-cli/presence/${idOwn}.lock`,
      `${homeDir}/.gemini/antigravity-cli/brain/${idOwn}`,
      `${homeDir}/.gemini/antigravity-cli/brain/${idSibling}`,
    ].join("\n");
    const out1 = execFileSync("sh", ["-c", `${helpers}\npick_from_fds "$1"`, "sh", fds1], {
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8",
    }).trim();
    assert.equal(out1, ownLog);

    // Case 2: No presence.lock, holds conversations/<idSibling>.db AND watches brain/<idOwn> -> MUST pick siblingLog!
    const fds2 = [
      `${homeDir}/.gemini/antigravity-cli/conversations/${idSibling}.db`,
      `${homeDir}/.gemini/antigravity-cli/brain/${idOwn}`,
      `${homeDir}/.gemini/antigravity-cli/brain/${idSibling}`,
    ].join("\n");
    const out2 = execFileSync("sh", ["-c", `${helpers}\npick_from_fds "$1"`, "sh", fds2], {
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8",
    }).trim();
    assert.equal(out2, siblingLog);

    // Case 3: Brand-new presence/<idBrandNew>.lock with NO log yet + sibling brain/<idSibling> -> MUST return empty, NOT hijack sibling!
    const fds3 = [
      `${homeDir}/.gemini/antigravity-cli/presence/${idBrandNew}.lock`,
      `${homeDir}/.gemini/antigravity-cli/brain/${idSibling}`,
    ].join("\n");
    const out3 = execFileSync("sh", ["-c", `${helpers}\npick_from_fds "$1"`, "sh", fds3], {
      env: { ...process.env, HOME: homeDir },
      encoding: "utf8",
    }).trim();
    assert.equal(out3, "");
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});
