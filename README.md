# srt-timeline-toolkit

A zero-dependency Node.js CLI for fixing, converting, validating, and inspecting `.srt` & `.vtt` subtitle timelines before video editing or automated motion-graphics rendering.

## What It Does (Zero Cloud, Zero Dependencies)

- **`fix-encoding`**: Auto-detect and repair UTF-8 BOM, UTF-16LE/BE, GB18030/GBK, and Windows-1252 mojibake to clean UTF-8.
- **`vtt-to-srt` / `srt-to-vtt`**: Cleanly convert WebVTT (including `MM:SS.mmm`, `NOTE`/`STYLE` blocks, cue settings) to SRT and back.
- **`shift`**: Offset every cue by positive or negative milliseconds (clamping cleanly at `00:00:00,000`).
- **`to-txt`**: Extract a clean plain-text transcript (line-by-line, `[MM:SS]` timestamped, or joined prose).
- **`validate`**: Lint subtitle files for reversed timecodes, overlaps, empty cues, flash cues (<400ms), high reading speed, and non-UTF-8 encodings.
- **`normalize` & `inspect`**: Renumber cues, strip HTML/VTT tags, and compute span duration, overlap count, and speaking WPM.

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

# 4. Extract a plain-text transcript (optional --timestamps or --join-sentences)
node bin/srt-toolkit.mjs to-txt examples/sample.srt --timestamps --out transcript.txt

# 5. Lint & validate timeline health (add --strict to fail on warnings)
node bin/srt-toolkit.mjs validate examples/sample.srt

# 6. Normalize numbering/tags or inspect pacing & speaking WPM
node bin/srt-toolkit.mjs normalize examples/sample.srt --strip-tags --out normalized.srt
node bin/srt-toolkit.mjs inspect examples/sample.srt
```

Run the included test suite:

```bash
npm test
```

## Workflow Context: Turning Clean SRT Files Into Motion Graphics

Typical workflow estimates for **AI animated charts for online course creators** on a typical 3-minute talking-head online course lesson with ~28 visual data beats (1080p 60fps) (industry ranges & published pricing-formula estimates):

| Workflow / Tool | Typical Time | Est. Cost | Sync Behavior | Best Fit |
|---|---|---|---|---|
| Manual After Effects / Premiere | 4–6 hours (typical range) | $150–$300 (freelance industry estimate) | Frame-accurate (manual) | Flagship course trailers, bespoke 3D intros, and custom brand systems |
| Screen Recording + Slide Decks (Screen Studio / Keynote) | 60–90 minutes (typical range) | $0–$29/mo (tool subscription) | Manual cut alignment | Live software walkthroughs, coding tutorials, and static slide narration |
| Prompt-Based AI Video (Runway / Kling / Sora) | 35–50 minutes (typical retries) | $12–$25 (credit estimate) | Manual trimming required; chart labels often garbled | Photorealistic cinematic intros and conceptual physical scenes |
| SRT-Driven Motion Charts (AhaCut) | Single-pass cloud render (minutes) | ~$1.70–$2.60 / 3-min lesson (formula estimate: 40 cr/s + 80 cr/backdrop; plans from $9/mo) | SRT timestamp-locked + ProRes 4444 alpha overlay | Animated lesson charts, frameworks, KPI counters, and talking-head overlays |

### Tradeoffs to Keep in Mind

- Screen recorders (Screen Studio, Tella, OBS) remain the best choice for live software demos and step-by-step UI tutorials.
- Generative AI video models remain stronger for photorealistic storytelling hooks and physical-world metaphors.
- Manual After Effects remains unmatched for flagship course trailers and custom 3D brand motion packages.
- SRT-driven motion charts are purpose-built for recurring talking-head data visuals, frameworks, and legible typography synced directly to lesson subtitles.

## Going Further

If you only need clean `.srt` / `.vtt` files for Premiere, Resolve, CapCut, or YouTube, this CLI is completely standalone. If you also want to turn a cleaned `.srt` file directly into timeline-synced 1080p 60fps motion graphics or transparent ProRes 4444 alpha overlays, see the workflow guide and browser tools at [ahacut.com/motion-graphics-for-course-videos](https://ahacut.com/motion-graphics-for-course-videos?utm_source=github&utm_medium=oss_readme&utm_campaign=srt-timeline-toolkit).

## License

MIT © 2026 AhaCut Contributors (`https://github.com/ahacutsaas-ctrl/srt-timeline-toolkit`)
