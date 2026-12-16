#!/usr/bin/env node
/**
 * srt-timeline-toolkit — Zero-dependency CLI for fixing SRT/VTT subtitle encoding,
 * converting VTT <-> SRT, shifting and speed/FPS-scaling timelines, extracting/validating
 * YouTube chapters, merging bilingual SRT tracks, extracting plain-text transcripts,
 * normalizing cues, inspecting pacing, and linting subtitle timelines.
 *
 * MIT License — https://ahacut.com
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.2.0";
const CUE_TIME_RE =
  /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{2}):(\d{2})[,.](\d{1,3})(.*)$/;
const CHAPTER_LINE_RE = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:\s+|$)(.*)$/;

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

export function resolveSpeedFactor({ factor, fromFps, toFps } = {}) {
  const hasFactor = factor !== undefined;
  const hasFps = fromFps !== undefined || toFps !== undefined;

  if (hasFactor && hasFps) {
    throw new RangeError("Provide either --factor or --from-fps/--to-fps, not both.");
  }
  if (hasFactor) {
    const num = Number(factor);
    if (!Number.isFinite(num) || num <= 0) {
      throw new RangeError("Invalid --factor: must be a finite number greater than 0.");
    }
    return num;
  }
  if (hasFps) {
    const from = Number(fromFps);
    const to = Number(toFps);
    if (!Number.isFinite(from) || from <= 0 || !Number.isFinite(to) || to <= 0) {
      throw new RangeError("Both --from-fps and --to-fps must be finite numbers greater than 0.");
    }
    return from / to;
  }
  throw new RangeError("Missing scaling arguments: pass --factor <num> or --from-fps <fps> --to-fps <fps>.");
}

export function scaleCues(cues, factor) {
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new RangeError("Scale factor must be a finite number greater than 0.");
  }
  return cues.map((c) => {
    const startMs = Math.max(0, Math.round(Math.max(0, c.startMs) * factor));
    const rawEndMs = Math.round(Math.max(0, c.endMs) * factor);
    const endMs = Math.max(startMs + 1, rawEndMs);
    return { ...c, startMs, endMs };
  });
}

export function sanitizeChapterTitle(raw, maxLength = 80, fallback = "Chapter") {
  let cleaned = stripSubtitleTags(raw)
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  cleaned = cleaned
    .replace(/^#+\s*/, "")
    .replace(/^\[chapter\]\s*/i, "")
    .replace(/^chapter\s+\d+\s*[:.\-–—]\s*/i, "")
    .replace(/^chapter\s+\d+\s*$/i, "")
    .replace(/[:;,\-–—]+$/, "")
    .trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= maxLength) return cleaned;
  const slice = cleaned.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLength * 0.5) ? slice.slice(0, lastSpace) : slice;
  return cut.replace(/[,;:\-–—]+$/, "").trim() || fallback;
}

export function parseChaptersText(text) {
  const lines = String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");
  const chapters = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const m = trimmed.match(CHAPTER_LINE_RE);
    if (!m) continue;
    const hasHours = m[1] !== undefined;
    const h = hasHours ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    if (min >= 60 && hasHours) continue;
    if (sec >= 60) continue;
    const startMs = ((h * 60 + min) * 60 + sec) * 1000;
    const rawTimestamp = hasHours ? `${m[1]}:${m[2]}:${m[3]}` : `${m[2]}:${m[3]}`;
    chapters.push({
      startMs,
      timestamp: formatShortTimestamp(startMs),
      rawTimestamp,
      title: (m[4] || "").trim(),
      line: i + 1,
    });
  }
  return chapters;
}

export function validateChapters(chapters, { totalDurationMs = null } = {}) {
  const issues = [];

  if (chapters.length < 3) {
    issues.push({
      severity: "error",
      chapter: null,
      code: "MIN_CHAPTER_COUNT",
      message: `YouTube chapters require at least 3 chapters (found ${chapters.length})`,
    });
  }

  if (chapters.length > 0 && chapters[0].startMs !== 0) {
    issues.push({
      severity: "error",
      chapter: 1,
      code: "STARTS_AT_ZERO",
      message: `First chapter must start at 00:00 (found ${chapters[0].timestamp || formatShortTimestamp(chapters[0].startMs)})`,
    });
  }

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const num = i + 1;
    const title = String(ch.title || "").trim();

    if (!title) {
      issues.push({
        severity: "error",
        chapter: num,
        code: "EMPTY_CHAPTER_TITLE",
        message: "Chapter title cannot be empty",
      });
    }
    if (/[<>]/.test(title)) {
      issues.push({
        severity: "error",
        chapter: num,
        code: "ANGLE_BRACKET_FORBIDDEN",
        message: "YouTube chapter titles must not contain '<' or '>' angle brackets",
      });
    }
    if (i > 0) {
      const gapMs = ch.startMs - chapters[i - 1].startMs;
      if (gapMs <= 0) {
        issues.push({
          severity: "error",
          chapter: num,
          code: "NON_ASCENDING_TIMESTAMP",
          message: `Timestamp (${formatShortTimestamp(ch.startMs)}) must be strictly greater than previous chapter (${formatShortTimestamp(chapters[i - 1].startMs)})`,
        });
      } else if (gapMs < 10_000) {
        issues.push({
          severity: "error",
          chapter: num,
          code: "CHAPTER_TOO_SHORT",
          message: `Chapter ${num - 1} is ${(gapMs / 1000).toFixed(1)}s long (YouTube requires >= 10s per chapter)`,
        });
      }
    }
  }

  if (totalDurationMs !== null && Number.isFinite(totalDurationMs) && chapters.length > 0) {
    const last = chapters[chapters.length - 1];
    const tailMs = totalDurationMs - last.startMs;
    if (tailMs < 10_000) {
      issues.push({
        severity: "error",
        chapter: chapters.length,
        code: "CHAPTER_TOO_SHORT",
        message: `Final chapter is ${(tailMs / 1000).toFixed(1)}s long (YouTube requires >= 10s per chapter)`,
      });
    }
  }

  const errorCount = issues.filter((x) => x.severity === "error").length;
  return {
    ok: errorCount === 0,
    chapterCount: chapters.length,
    errorCount,
    issues,
  };
}

export function extractChapters(cues, { intervalSec = null, minGapSec = 10, maxChapters = 12, maxTitleLength = 80 } = {}) {
  const sorted = [...cues]
    .filter((c) => String(c.text || "").trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  if (sorted.length === 0) {
    const validation = validateChapters([], { totalDurationMs: 0 });
    return {
      chapters: [],
      totalDurationMs: 0,
      droppedCount: 0,
      warnings: validation.issues.map((i) => i.message),
      validation,
    };
  }

  const totalDurationMs = Math.max(...sorted.map((c) => c.endMs));
  const minGapMs = Math.max(10_000, Math.round(minGapSec * 1000));
  const cap = Math.max(3, Math.round(maxChapters));
  const explicitMarkerRe = /^\s*(?:#+\s*|\[chapter\]\s*)?chapter\s+\d+\b|^\s*\[chapter\]/i;
  const explicitCues = sorted.filter((c) => explicitMarkerRe.test(c.text));

  let chapters = [];
  let droppedCount = 0;
  const warnings = [];

  if (explicitCues.length >= 2 && (intervalSec === null || intervalSec === undefined)) {
    chapters.push({
      startMs: 0,
      timestamp: "00:00",
      title: sanitizeChapterTitle(explicitCues[0].text, maxTitleLength, "Intro"),
    });
    for (let i = 1; i < explicitCues.length && chapters.length < cap; i++) {
      const cue = explicitCues[i];
      const prevStartMs = chapters[chapters.length - 1].startMs;
      const cueSecMs = Math.round(Math.max(0, cue.startMs) / 1000) * 1000;
      const tailRemainingMs = totalDurationMs - cueSecMs;
      if (cueSecMs - prevStartMs < minGapMs) {
        droppedCount++;
        warnings.push(
          `Dropped chapter at ${formatShortTimestamp(cueSecMs)}: gap from previous chapter is ${((cueSecMs - prevStartMs) / 1000).toFixed(1)}s (< ${minGapMs / 1000}s).`,
        );
        continue;
      }
      if (tailRemainingMs < minGapMs) {
        droppedCount++;
        warnings.push(
          `Dropped chapter at ${formatShortTimestamp(cueSecMs)}: remaining duration is ${(tailRemainingMs / 1000).toFixed(1)}s (< ${minGapMs / 1000}s).`,
        );
        continue;
      }
      chapters.push({
        startMs: cueSecMs,
        timestamp: formatShortTimestamp(cueSecMs),
        title: sanitizeChapterTitle(cue.text, maxTitleLength, `Section ${chapters.length + 1}`),
      });
    }
  } else {
    const pickWithGap = (gapMs) => {
      const picked = [
        {
          startMs: 0,
          timestamp: "00:00",
          title: sanitizeChapterTitle(sorted[0].text, maxTitleLength, "Intro"),
        },
      ];
      let droppedShortTail = 0;
      for (let i = 1; i < sorted.length && picked.length < cap; i++) {
        const cue = sorted[i];
        const prevStartMs = picked[picked.length - 1].startMs;
        let cueSecMs = Math.round(Math.max(0, cue.startMs) / 1000) * 1000;
        if (cueSecMs < prevStartMs + gapMs && prevStartMs + gapMs < cue.endMs) {
          cueSecMs = Math.ceil((prevStartMs + gapMs) / 1000) * 1000;
        }
        const tailRemainingMs = totalDurationMs - cueSecMs;
        if (cueSecMs - prevStartMs >= gapMs && cueSecMs < cue.endMs) {
          if (tailRemainingMs < minGapMs) {
            droppedShortTail++;
            continue;
          }
          picked.push({
            startMs: cueSecMs,
            timestamp: formatShortTimestamp(cueSecMs),
            title: sanitizeChapterTitle(cue.text, maxTitleLength, `Section ${picked.length + 1}`),
          });
        }
      }
      return { picked, droppedShortTail };
    };

    let targetGapMs;
    if (intervalSec !== null && intervalSec !== undefined) {
      const parsedInterval = Number(intervalSec);
      if (!Number.isFinite(parsedInterval) || parsedInterval < 10) {
        throw new RangeError("--interval must be a finite number >= 10 seconds.");
      }
      targetGapMs = Math.round(parsedInterval * 1000);
    } else {
      const desiredCount = Math.min(cap, Math.max(3, Math.round(totalDurationMs / 60_000)));
      targetGapMs = Math.max(minGapMs, Math.floor(totalDurationMs / desiredCount));
    }

    let result = pickWithGap(targetGapMs);
    if ((intervalSec === null || intervalSec === undefined) && result.picked.length < 3 && targetGapMs > minGapMs) {
      result = pickWithGap(minGapMs);
    }
    chapters = result.picked;
    droppedCount = result.droppedShortTail;
    if (droppedCount > 0 && chapters.length < 3) {
      warnings.push(
        `Skipped ${droppedCount} candidate chapter(s) near the end of the timeline because fewer than ${minGapMs / 1000}s remained.`,
      );
    }
  }

  const validation = validateChapters(chapters, { totalDurationMs });
  for (const issue of validation.issues) {
    warnings.push(issue.message);
  }
  return { chapters, totalDurationMs, droppedCount, warnings, validation };
}

export function formatChapters(chapters) {
  return chapters.map((ch) => `${formatShortTimestamp(ch.startMs)} ${ch.title}`).join("\n") + (chapters.length ? "\n" : "");
}

export function mergeBilingualCues(
  primaryCues,
  secondaryCues,
  { order = "primary-top", toleranceMs = 500, includeUnmatched = true } = {},
) {
  if (order !== "primary-top" && order !== "secondary-top") {
    throw new RangeError('Invalid --order: expected "primary-top" or "secondary-top".');
  }
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0) {
    throw new RangeError("Invalid --tolerance: must be a finite number >= 0.");
  }

  const tol = Math.round(toleranceMs);
  const primary = primaryCues.filter((c) => String(c.text || "").trim().length > 0);
  const secondary = secondaryCues.filter((c) => String(c.text || "").trim().length > 0);

  if (primary.length === 0 && secondary.length === 0) {
    return {
      cues: [],
      stats: { totalCues: 0, primaryCues: 0, secondaryCues: 0, matchedPairs: 0, unmatchedSecondary: 0 },
    };
  }

  const assignedByPrimary = primary.map(() => []);
  const usedSecondary = new Set();

  secondary.forEach((s, sIdx) => {
    const sMid = (s.startMs + s.endMs) / 2;
    let bestPIdx = -1;
    let bestOverlap = -Infinity;
    let bestContains = false;
    let bestDist = Infinity;
    let bestDur = Infinity;

    primary.forEach((p, pIdx) => {
      const overlap = Math.min(p.endMs, s.endMs) - Math.max(p.startMs, s.startMs);
      const pMid = (p.startMs + p.endMs) / 2;
      const dist = Math.abs(pMid - sMid);
      const windowOverlap = Math.min(p.endMs + tol, s.endMs) - Math.max(p.startMs - tol, s.startMs);
      if (!(overlap > 0 || windowOverlap >= 0 || dist <= tol)) return;

      const effOverlap = Math.max(0, overlap);
      const strictlyContains = sMid >= p.startMs && sMid <= p.endMs;
      const pDur = Math.max(0, p.endMs - p.startMs);

      const isBetter =
        bestPIdx === -1 ||
        effOverlap > bestOverlap ||
        (effOverlap === bestOverlap && strictlyContains && !bestContains) ||
        (effOverlap === bestOverlap && strictlyContains === bestContains && dist < bestDist) ||
        (effOverlap === bestOverlap && strictlyContains === bestContains && dist === bestDist && pDur < bestDur);

      if (isBetter) {
        bestPIdx = pIdx;
        bestOverlap = effOverlap;
        bestContains = strictlyContains;
        bestDist = dist;
        bestDur = pDur;
      }
    });

    if (bestPIdx !== -1) {
      assignedByPrimary[bestPIdx].push(sIdx);
      usedSecondary.add(sIdx);
    }
  });

  const merged = [];
  let matchedPairs = 0;

  primary.forEach((p, pIdx) => {
    const matchedIdxs = assignedByPrimary[pIdx].sort((a, b) => secondary[a].startMs - secondary[b].startMs);
    const priText = p.text.trim();
    if (matchedIdxs.length > 0) {
      matchedPairs++;
      const secText = matchedIdxs.map((idx) => secondary[idx].text.trim()).join("\n");
      const text = order === "primary-top" ? `${priText}\n${secText}` : `${secText}\n${priText}`;
      merged.push({ startMs: p.startMs, endMs: p.endMs, extra: p.extra || "", text });
    } else {
      merged.push({ startMs: p.startMs, endMs: p.endMs, extra: p.extra || "", text: priText });
    }
  });

  let unmatchedSecondary = 0;
  secondary.forEach((s, sIdx) => {
    if (!usedSecondary.has(sIdx)) {
      unmatchedSecondary++;
      if (includeUnmatched) {
        merged.push({ startMs: s.startMs, endMs: s.endMs, extra: s.extra || "", text: s.text.trim() });
      }
    }
  });

  merged.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  return {
    cues: merged,
    stats: {
      totalCues: merged.length,
      primaryCues: primary.length,
      secondaryCues: secondary.length,
      matchedPairs,
      unmatchedSecondary,
    },
  };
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
  srt-toolkit speed <in.srt|vtt> (--factor <num> | --from-fps <fps> --to-fps <fps>) [--out <out.srt>]
  srt-toolkit chapters <in.srt|vtt|txt> [--validate] [--interval <sec>] [--max <count>] [--json] [--out <out.txt>]
  srt-toolkit bilingual <primary.srt|vtt> <secondary.srt|vtt> [--order primary-top|secondary-top] [--tolerance <ms>] [--drop-unmatched] [--out <out.srt>]
  srt-toolkit normalize <in.srt|vtt> [--strip-tags] [--out <out.srt>]
  srt-toolkit vtt-to-srt <in.vtt> [--strip-tags] [--out <out.srt>]
  srt-toolkit srt-to-vtt <in.srt> [--strip-tags] [--out <out.vtt>]
  srt-toolkit to-txt <in.srt|vtt> [--timestamps] [--join-sentences] [--out <out.txt>]
  srt-toolkit validate <in.srt|vtt> [--strict]
  srt-toolkit inspect <in.srt|vtt>
`);
}

function runCli(argv) {
  const [cmd, inputFile, secondArg] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(VERSION);
    return;
  }
  if (!inputFile || inputFile.startsWith("--")) {
    console.error(`Missing input subtitle file for command "${cmd}". Run with --help.`);
    process.exit(1);
  }
  const outPath = getFlag(argv, "out");

  if (cmd === "bilingual") {
    if (!secondArg || secondArg.startsWith("--")) {
      console.error('Command "bilingual" requires two input files: <primary.srt|vtt> <secondary.srt|vtt>.');
      process.exit(1);
    }
    const absPri = path.resolve(inputFile);
    const absSec = path.resolve(secondArg);
    const priDecoded = detectAndDecode(readFileSync(absPri), "auto");
    const secDecoded = detectAndDecode(readFileSync(absSec), "auto");
    const priCues = parseSubtitles(priDecoded.text, absPri).cues;
    const secCues = parseSubtitles(secDecoded.text, absSec).cues;
    const order = getFlag(argv, "order") || "primary-top";
    const tolRaw = getFlag(argv, "tolerance");
    const toleranceMs = tolRaw !== undefined ? Number(tolRaw) : 500;
    const includeUnmatched = !argv.includes("--drop-unmatched");
    let merged;
    try {
      merged = mergeBilingualCues(priCues, secCues, { order, toleranceMs, includeUnmatched });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    const output = serializeSrt(merged.cues);
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, order, toleranceMs, ...merged.stats, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

  const absIn = path.resolve(inputFile);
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

  if (cmd === "chapters") {
    const validateOnly = argv.includes("--validate");
    const asJson = argv.includes("--json");
    const intervalRaw = getFlag(argv, "interval");
    const maxRaw = getFlag(argv, "max");
    const intervalSec = intervalRaw !== undefined ? Number(intervalRaw) : null;
    const maxChapters = maxRaw !== undefined ? Number(maxRaw) : 12;

    const ext = path.extname(absIn).toLowerCase();
    const looksLikeSubtitle =
      ext === ".srt" || ext === ".vtt" || text.split(/\r?\n/).some((line) => CUE_TIME_RE.test(line.trim()));

    if (validateOnly) {
      let chapters;
      let totalDurationMs = null;
      let mode = "chapters-text";
      if (looksLikeSubtitle) {
        mode = "subtitle-extract";
        const { cues } = parseSubtitles(text, absIn);
        try {
          const extracted = extractChapters(cues, { intervalSec, maxChapters });
          chapters = extracted.chapters;
          totalDurationMs = extracted.totalDurationMs;
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
          process.exit(1);
        }
      } else {
        chapters = parseChaptersText(text);
      }
      const report = validateChapters(chapters, { totalDurationMs });
      console.log(JSON.stringify({ file: inputFile, mode, ...report, chapters }, null, 2));
      if (!report.ok) {
        process.exit(1);
      }
      return;
    }

    const { cues } = parseSubtitles(text, absIn);
    let extracted;
    try {
      extracted = extractChapters(cues, { intervalSec, maxChapters });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    if (extracted.warnings.length > 0) {
      for (const w of extracted.warnings) {
        console.error(`Warning: ${w}`);
      }
    }
    const output = asJson ? JSON.stringify(extracted, null, 2) + "\n" : formatChapters(extracted.chapters);
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(
        JSON.stringify({
          ok: extracted.validation.ok,
          command: cmd,
          chapterCount: extracted.chapters.length,
          droppedCount: extracted.droppedCount,
          errorCount: extracted.validation.errorCount,
          warnings: extracted.warnings,
          output: outPath,
        }),
      );
    } else {
      process.stdout.write(output);
    }
    return;
  }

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

  if (cmd === "speed") {
    const factorRaw = getFlag(argv, "factor");
    const fromFpsRaw = getFlag(argv, "from-fps");
    const toFpsRaw = getFlag(argv, "to-fps");
    let factor;
    try {
      factor = resolveSpeedFactor({ factor: factorRaw, fromFps: fromFpsRaw, toFps: toFpsRaw });
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    const scaled = scaleCues(cues, factor);
    const output = serializeSrt(scaled);
    if (outPath) {
      writeFileSync(path.resolve(outPath), output, "utf8");
      console.log(JSON.stringify({ ok: true, command: cmd, factor: Number(factor.toFixed(6)), cues: scaled.length, output: outPath }));
    } else {
      process.stdout.write(output);
    }
    return;
  }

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
