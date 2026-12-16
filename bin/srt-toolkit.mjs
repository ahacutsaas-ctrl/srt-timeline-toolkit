#!/usr/bin/env node
/**
 * srt-timeline-toolkit — Zero-dependency CLI for fixing SRT/VTT subtitle encoding,
 * converting VTT <-> SRT, shifting millisecond timestamps, extracting plain-text
 * transcripts, normalizing cues, inspecting pacing, and linting subtitle timelines.
 *
 * MIT License — https://ahacut.com
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.1.0";
const CUE_TIME_RE =
  /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{1,3})(.*)$/;

function pad(n, width = 2) {
  return String(Math.max(0, Math.floor(n))).padStart(width, "0");
}

export function parseTimecode(h, m, s, msRaw) {
  const ms = Number(String(msRaw).padEnd(3, "0").slice(0, 3));
  return ((Number(h || 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + ms;
}

export function formatTimecode(totalMs, sep = ",") {
  const clamped = Math.max(0, Math.round(totalMs));
  const h = Math.floor(clamped / 3_600_000);
  const m = Math.floor((clamped % 3_600_000) / 60_000);
  const s = Math.floor((clamped % 60_000) / 1000);
  const ms = clamped % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms, 3)}`;
}

export function formatShortTimestamp(totalMs) {
  const sec = Math.max(0, Math.floor(totalMs / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function stripSubtitleTags(text) {
  return String(text || "")
    .replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "")
    .replace(/<\/?[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "");
}

export function detectAndDecode(buf, forcedEncoding = "auto") {
  if (forcedEncoding && forcedEncoding !== "auto") {
    const text = new TextDecoder(forcedEncoding, { fatal: false }).decode(buf);
    return { encoding: forcedEncoding, text: text.replace(/^\uFEFF/, "") };
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { encoding: "utf-8-bom", text: buf.subarray(3).toString("utf8") };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { encoding: "utf-16le", text: new TextDecoder("utf-16le").decode(buf.subarray(2)) };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { encoding: "utf-16be", text: new TextDecoder("utf-16be").decode(buf.subarray(2)) };
  }
  try {
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return { encoding: "utf-8", text: strictUtf8.replace(/^\uFEFF/, "") };
  } catch {
    // Fallback order: GB18030 (superset of GBK, common in Jianying/CapCut/Windows exports), then Windows-1252.
    for (const enc of ["gb18030", "windows-1252"]) {
      try {
        const decoded = new TextDecoder(enc, { fatal: true }).decode(buf);
        return { encoding: enc, text: decoded.replace(/^\uFEFF/, "") };
      } catch {
        // try next
      }
    }
    return { encoding: "latin1", text: buf.toString("latin1") };
  }
}

export function parseSrt(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const timeLineIdx = lines.findIndex((l) => CUE_TIME_RE.test(l.trim()));
    if (timeLineIdx < 0) continue;
    const m = lines[timeLineIdx].trim().match(CUE_TIME_RE);
    if (!m) continue;
    const startMs = parseTimecode(m[1], m[2], m[3], m[4]);
    const endMs = parseTimecode(m[5], m[6], m[7], m[8]);
    const extra = (m[9] || "").trim();
    const textLines = lines.slice(timeLineIdx + 1).filter((l) => l.length > 0);
    cues.push({ startMs, endMs, extra, text: textLines.join("\n") });
  }
  return cues;
}

export function parseVtt(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    if (/^WEBVTT\b/i.test(trimmed) || /^NOTE\b/i.test(trimmed) || /^STYLE\b/i.test(trimmed) || /^REGION\b/i.test(trimmed)) {
      continue;
    }
    const lines = trimmed.split("\n").map((l) => l.trimEnd());
    const timeLineIdx = lines.findIndex((l) => CUE_TIME_RE.test(l.trim()));
    if (timeLineIdx < 0) continue;
    const m = lines[timeLineIdx].trim().match(CUE_TIME_RE);
    if (!m) continue;
    const startMs = parseTimecode(m[1], m[2], m[3], m[4]);
    const endMs = parseTimecode(m[5], m[6], m[7], m[8]);
    const textLines = lines.slice(timeLineIdx + 1).filter((l) => l.length > 0);
    cues.push({ startMs, endMs, extra: "", text: textLines.join("\n") });
  }
  return cues;
}

export function detectFormat(text, filePath = "") {
  if (/^\s*WEBVTT\b/i.test(text) || path.extname(filePath).toLowerCase() === ".vtt") {
    return "vtt";
  }
  return "srt";
}

export function parseSubtitles(text, filePath = "") {
  const format = detectFormat(text, filePath);
  const cues = format === "vtt" ? parseVtt(text) : parseSrt(text);
  return { format, cues };
}

export function serializeSrt(cues, { stripTags = false } = {}) {
  return (
    cues
      .map((cue, idx) => {
        const body = stripTags ? stripSubtitleTags(cue.text) : cue.text;
        const suffix = cue.extra ? ` ${cue.extra}` : "";
        return `${idx + 1}\n${formatTimecode(cue.startMs, ",")} --> ${formatTimecode(cue.endMs, ",")}${suffix}\n${body}`;
      })
      .join("\n\n") + "\n"
  );
}

export function serializeVtt(cues, { stripTags = false } = {}) {
  const body = cues
    .map((cue) => {
      const text = stripTags ? stripSubtitleTags(cue.text) : cue.text;
      return `${formatTimecode(cue.startMs, ".")} --> ${formatTimecode(cue.endMs, ".")}\n${text}`;
    })
    .join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

export function cuesToText(cues, { timestamps = false, joinSentences = false } = {}) {
  const cleaned = cues
    .map((c) => ({
      startMs: c.startMs,
      text: stripSubtitleTags(c.text).replace(/\s+/g, " ").trim(),
    }))
    .filter((c) => c.text.length > 0);

  if (timestamps) {
    return cleaned.map((c) => `[${formatShortTimestamp(c.startMs)}] ${c.text}`).join("\n") + "\n";
  }
  if (joinSentences) {
    return cleaned.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim() + "\n";
  }
  return cleaned.map((c) => c.text).join("\n") + "\n";
}

export function shiftCues(cues, deltaMs) {
  return cues.map((c) => {
    const startMs = Math.max(0, c.startMs + deltaMs);
    const duration = Math.max(1, c.endMs - c.startMs);
    const endMs = Math.max(startMs + 1, c.endMs + deltaMs > startMs ? c.endMs + deltaMs : startMs + duration);
    return { ...c, startMs, endMs };
  });
}

export function inspectCues(cues) {
  if (cues.length === 0) {
    return { cueCount: 0, firstStartMs: 0, lastEndMs: 0, spanSeconds: 0, overlaps: 0, wordCount: 0, estimatedWpm: 0 };
  }
  let overlaps = 0;
  let wordCount = 0;
  for (let i = 0; i < cues.length; i++) {
    if (i > 0 && cues[i].startMs < cues[i - 1].endMs) overlaps++;
    const tokens = stripSubtitleTags(cues[i].text).trim().split(/\s+/).filter(Boolean);
    wordCount += tokens.length;
  }
  const firstStartMs = cues[0].startMs;
  const lastEndMs = Math.max(...cues.map((c) => c.endMs));
  const spanSeconds = Number(((lastEndMs - firstStartMs) / 1000).toFixed(3));
  const estimatedWpm = spanSeconds > 0 ? Math.round((wordCount / spanSeconds) * 60) : 0;
  return { cueCount: cues.length, firstStartMs, lastEndMs, spanSeconds, overlaps, wordCount, estimatedWpm };
}

export function validateSubtitles(text, { filePath = "", detectedEncoding = "utf-8" } = {}) {
  const { format, cues } = parseSubtitles(text, filePath);
  const issues = [];

  if (detectedEncoding && detectedEncoding !== "utf-8") {
    issues.push({
      severity: "warning",
      cue: null,
      code: "NON_UTF8_ENCODING",
      message: `Detected ${detectedEncoding}; run fix-encoding to normalize to UTF-8 without BOM`,
    });
  }

  if (cues.length === 0) {
    issues.push({
      severity: "error",
      cue: null,
      code: "EMPTY_SUBTITLES",
      message: "No valid subtitle cues found",
    });
  }

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const num = i + 1;
    const durMs = cue.endMs - cue.startMs;
    const plain = stripSubtitleTags(cue.text).trim();

    if (!(cue.endMs > cue.startMs)) {
      issues.push({
        severity: "error",
        cue: num,
        code: "INVALID_TIMECODE_RANGE",
        message: `End time (${cue.endMs}ms) must be greater than start time (${cue.startMs}ms)`,
      });
    }
    if (!plain) {
      issues.push({
        severity: "error",
        cue: num,
        code: "EMPTY_CUE_TEXT",
        message: "Cue has no visible text",
      });
    }
    if (i > 0 && cue.startMs < cues[i - 1].endMs) {
      issues.push({
        severity: "warning",
        cue: num,
        code: "OVERLAPPING_CUES",
        message: `Starts at ${cue.startMs}ms before previous cue ends at ${cues[i - 1].endMs}ms`,
      });
    }
    if (durMs > 0 && durMs < 400) {
      issues.push({
        severity: "warning",
        cue: num,
        code: "FLASH_CUE",
        message: `Very short cue duration (${durMs}ms < 400ms)`,
      });
    }
    const lines = plain ? plain.split("\n") : [];
    if (lines.length > 2) {
      issues.push({
        severity: "warning",
        cue: num,
        code: "TOO_MANY_LINES",
        message: `Cue has ${lines.length} lines (recommended <= 2)`,
      });
    }
    const maxLineLen = lines.reduce((m, l) => Math.max(m, l.length), 0);
    if (maxLineLen > 84) {
      issues.push({
        severity: "warning",
        cue: num,
        code: "LINE_TOO_LONG",
        message: `Longest line is ${maxLineLen} chars (recommended <= 84)`,
      });
    }
    if (durMs > 0 && plain.length > 0) {
      const cps = plain.replace(/\s+/g, " ").length / (durMs / 1000);
      if (cps > 30) {
        issues.push({
          severity: "warning",
          cue: num,
          code: "HIGH_READING_SPEED",
          message: `Reading speed ${cps.toFixed(1)} chars/sec exceeds 30 cps`,
        });
      }
    }
  }

  const errorCount = issues.filter((x) => x.severity === "error").length;
  const warningCount = issues.filter((x) => x.severity === "warning").length;
  return {
    ok: errorCount === 0,
    format,
    detectedEncoding,
    cueCount: cues.length,
    errorCount,
    warningCount,
    issues,
  };
}

function getFlag(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
}

function printHelp() {
  console.log(`srt-timeline-toolkit v${VERSION} — Zero-dependency SRT/VTT encoding, conversion & timing CLI

Usage:
  srt-toolkit fix-encoding <in.srt> [--from auto|gb18030|big5|utf-16le|windows-1252] [--out <out.srt>]
  srt-toolkit shift <in.srt|vtt> --ms <deltaMs> [--out <out.srt>]
  srt-toolkit normalize <in.srt|vtt> [--strip-tags] [--out <out.srt>]
  srt-toolkit vtt-to-srt <in.vtt> [--strip-tags] [--out <out.srt>]
  srt-toolkit srt-to-vtt <in.srt> [--strip-tags] [--out <out.vtt>]
  srt-toolkit to-txt <in.srt|vtt> [--timestamps] [--join-sentences] [--out <out.txt>]
  srt-toolkit validate <in.srt|vtt> [--strict]
  srt-toolkit inspect <in.srt|vtt>
`);
}

function runCli(argv) {
  const [cmd, inputFile] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(VERSION);
    return;
  }
  if (!inputFile) {
    console.error(`Missing input subtitle file for command "${cmd}". Run with --help.`);
    process.exit(1);
  }
  const absIn = path.resolve(inputFile);
  const outPath = getFlag(argv, "out");
  const rawBuf = readFileSync(absIn);

  if (cmd === "fix-encoding") {
    const from = getFlag(argv, "from") || "auto";
    const { encoding, text } = detectAndDecode(rawBuf, from);
    const cleaned = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (outPath) {
      writeFileSync(path.resolve(outPath), cleaned, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, detectedEncoding: encoding, output: outPath }));
    } else {
      process.stdout.write(cleaned);
    }
    return;
  }

  const { encoding, text } = detectAndDecode(rawBuf, "auto");

  if (cmd === "validate") {
    const strict = argv.includes("--strict");
    const report = validateSubtitles(text, { filePath: absIn, detectedEncoding: encoding });
    console.log(JSON.stringify({ file: inputFile, ...report }, null, 2));
    if (!report.ok || (strict && report.warningCount > 0)) {
      process.exit(1);
    }
    return;
  }

  if (cmd === "vtt-to-srt") {
    const stripTags = argv.includes("--strip-tags");
    const cues = parseVtt(text);
    const output = serializeSrt(cues, { stripTags });
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, cues: cues.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (cmd === "srt-to-vtt") {
    const stripTags = argv.includes("--strip-tags");
    const cues = parseSrt(text);
    const output = serializeVtt(cues, { stripTags });
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, cues: cues.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  const { cues } = parseSubtitles(text, absIn);

  if (cmd === "to-txt") {
    const timestamps = argv.includes("--timestamps");
    const joinSentences = argv.includes("--join-sentences");
    const output = cuesToText(cues, { timestamps, joinSentences });
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, cues: cues.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (cmd === "inspect") {
    console.log(JSON.stringify({ file: inputFile, ...inspectCues(cues) }, null, 2));
    return;
  }

  if (cmd === "shift") {
    const msRaw = getFlag(argv, "ms");
    const deltaMs = Number(msRaw);
    if (!Number.isFinite(deltaMs)) {
      console.error("Missing or invalid --ms <integer> argument.");
      process.exit(1);
    }
    const output = serializeSrt(shiftCues(cues, deltaMs));
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, deltaMs, cues: cues.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (cmd === "normalize") {
    const stripTags = argv.includes("--strip-tags");
    const output = serializeSrt(cues, { stripTags });
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, stripTags, cues: cues.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exit(1);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}
if (isMainModule()) {
  runCli(process.argv.slice(2));
}
