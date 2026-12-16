# srt-timeline-toolkit

A zero-dependency Node.js (ESM) CLI for fixing, converting, scaling, merging, extracting chapters from, and validating `.srt` & `.vtt` subtitle timelines locally before video editing or motion-graphics rendering.

## What It Does (Zero Cloud, Zero Dependencies)

- **`fix-encoding`**: Auto-detect and repair UTF-8 BOM, UTF-16LE/BE, GB18030/GBK, and Windows-1252 mojibake to clean UTF-8.
- **`vtt-to-srt` / `srt-to-vtt`**: Convert WebVTT (including `MM:SS.mmm`, `NOTE`/`STYLE`/`REGION` blocks, and cue settings) to SRT and back.
- **`shift`**: Offset every cue by positive or negative milliseconds (clamping cleanly at `00:00:00,000`).
- **`speed`**: Scale subtitle timestamps by a numeric `--factor` (timestamp multiplier: `newTime = oldTime * factor`, i.e. the inverse of playback speed — use `--factor 0.5` for 2x faster playback or `--factor 2` for 0.5x slower playback) or frame-rate conversion (`--from-fps` / `--to-fps`), preventing negative or inverted timecode ranges.
- **`chapters`**: Extract YouTube-ready chapter lists from `.srt`/`.vtt` (writing warnings to `stderr` if short chapters are dropped or fewer than 3 chapters remain) or validate existing chapter lists against YouTube rules (`00:00` start, `>= 3` chapters, `>= 10s` per chapter, `0` `<`/`>` angle brackets).
- **`bilingual`**: Merge two subtitle tracks into a single bilingual `.srt` using maximum-overlap + midpoint-containment matching (with `--order primary-top|secondary-top` and `--tolerance <ms>`).
- **`to-txt`**: Extract a clean plain-text transcript (line-by-line, `[MM:SS]` timestamped, or joined prose).
- **`validate`**: Lint subtitle files for reversed timecodes, overlaps, empty cues, flash cues (`< 400ms`), high reading speed, and non-UTF-8 encodings.
- **`normalize` & `inspect`**: Renumber cues, strip HTML/VTT tags, and compute span duration, overlap count, and estimated speaking WPM.

## Requirements

- Node.js `>= 18`

## Usage

```bash
# 1. Fix legacy encoding (auto-detects UTF-8 BOM, UTF-16LE/BE, GB18030, Windows-1252)
node bin/srt-toolkit.mjs fix-encoding examples/sample.srt --out clean.srt

# 2. Convert WebVTT <-> SRT
node bin/srt-toolkit.mjs srt-to-vtt examples/sample.srt --out sample.vtt
node bin/srt-toolkit.mjs vtt-to-srt sample.vtt --strip-tags --out restored.srt

# 3. Shift every cue by +250ms (or negative values like -150)
node bin/srt-toolkit.mjs shift examples/sample.srt --ms 250 --out shifted.srt

# 4. Scale subtitle timestamps by multiplier or frame rate
# Note: --factor multiplies timestamps directly (inverse of web playback speed:
# --factor 0.5 = 2x faster playback; --factor 2.0 = 0.5x slower playback).
node bin/srt-toolkit.mjs speed examples/sample.srt --factor 0.5 --out fast.srt
node bin/srt-toolkit.mjs speed examples/sample.srt --from-fps 23.976 --to-fps 25 --out pal.srt

# 5. Extract or validate YouTube chapters (00:00 start, >=3 chapters, >=10s each, 0 angle brackets)
node bin/srt-toolkit.mjs chapters examples/sample.srt --out chapters.txt
node bin/srt-toolkit.mjs chapters chapters.txt --validate

# 6. Merge two subtitle files into a bilingual SRT track
node bin/srt-toolkit.mjs bilingual en.srt zh.srt --order primary-top --tolerance 500 --out bilingual.srt

# 7. Extract a plain-text transcript (optional --timestamps or --join-sentences)
node bin/srt-toolkit.mjs to-txt examples/sample.srt --timestamps --out transcript.txt

# 8. Lint & validate timeline health (add --strict to fail on warnings)
node bin/srt-toolkit.mjs validate examples/sample.srt

# 9. Normalize numbering/tags or inspect pacing & speaking WPM
node bin/srt-toolkit.mjs normalize examples/sample.srt --strip-tags --out normalized.srt
node bin/srt-toolkit.mjs inspect examples/sample.srt
```

Run the included test suite (`node:test`):

```bash
npm test
```

## Browser Tools & Workflow Context

If you only need clean `.srt` / `.vtt` files for Premiere Pro, DaVinci Resolve, CapCut, Final Cut Pro, or YouTube, this CLI is completely standalone and runs 100% locally.

- Free browser-based subtitle utilities (encoding fix, VTT/ASS/SBV conversion, bilingual merge, speed/FPS resync, YouTube chapters, word/CPS counter): [ahacut.com/tools/](https://ahacut.com/tools/)
- If you also want to turn a cleaned `.srt` file into timeline-synced 1080p motion graphics or transparent ProRes 4444 alpha overlays (published credit formula: `40 cr/s + 80 cr/img`; plans from `$9/mo`), see [ahacut.com/srt-to-motion-graphics/](https://ahacut.com/srt-to-motion-graphics/) or the agent skill manifest at [ahacut.com/skill.md](https://ahacut.com/skill.md).

## License

MIT © 2026 AhaCut Contributors (`https://github.com/ahacutsaas-ctrl/srt-timeline-toolkit`)
