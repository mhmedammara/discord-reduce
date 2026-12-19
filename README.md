# Shrink video for Discord

One web page that makes a video fit Discord's **20 MB** limit, entirely on your phone. Nothing is uploaded.

The main page takes **1 to 10 videos** and shrinks them one after another (never in parallel: a phone has one or two hardware encoders and little memory, so parallel work is what crashes it).

1. Open the page, tap **Choose videos**.
2. Keep the screen on until it finishes. A long video is cut into equal parts so it stays sharp.
3. Results appear only when everything is done. Tap **Share** (pick Discord) or **Save** on each, or **Save all**.

The previous single-video page is kept on the branch `v1`; the older queue page stays at `/queue/`; `/queue-next/` redirects to the main page.

Size target: results aim for **19.0 MB** and anything over **19.9 MB** is redone smaller, so every file stays under Discord's 20 MB (20,000,000 bytes) while using nearly all of it. Short clips keep up to 1080p when the bitrate is high enough for it to look good; otherwise 720p, then lower, or more parts.

## Limits and reliability

Limits, and why:

| Limit | Why |
| --- | --- |
| 10 videos per batch | Discord allows 10 files per message; longer queues mean the screen must stay on for longer. Extra videos are ignored with a notice. |
| 12 parts per video (about 30 minutes of HD) | Longer videos would need an hour of work and dozens of files. They are skipped with a reason ("trim it first"). |
| Results wait on disk, not in memory | Each finished part is written to the page's private storage, so any number can wait without using memory. Nothing is shown until **all** videos are done (so nobody leaves to share video 1 while the rest is still running); then **Save all** saves everything in one tap, and each file has its own **Share** button (no "share all": Chrome on Android refuses to share more than about 50 MB of files at once). Files are named `<name>-compressed.mp4` / `<name>-compressed-part2.mp4`; a video already under 20 MB is left as is, with its own name. |
| Free space check | Before every part there must be 60 MB free; otherwise that video stops with "out of storage" and can be retried. |
| Fallback without disk (old iPhones) | Parts are kept in memory (max 4) and shown as they finish; when 4 are unsaved, the queue pauses until one is shared or saved. |

What keeps one bad video from breaking the rest:

- Every video is isolated: its own private-storage copy (deleted when that video ends), a fresh file handle for every encoding pass, and no state carried to the next video. A failure is shown on that video's card, with the reason, and the queue moves on after a short pause for the hardware to settle.
- **Stop** works at any moment, even while a read or the encoder is hung, and keeps everything finished so far. **Try the unfinished ones again** reruns only those.
- Every wait has a limit: reading the file (20 s per read, copy skipped after 25 s of no progress), reading its details (90 s), opening the encoder (60 s), and encoding (45 s without progress restarts the pass, and if the phone ignores the cancel the pass is abandoned after 8 s more). Retries go hardware, hardware with variable bitrate, then software.
- Each encoded part is opened and checked (has video, and the picture is not cut short) before it is kept, so a phone encoder that quietly produces nothing becomes a retry, not a broken file.
- "Choose more videos" asks before throwing away parts you have not shared or saved.

Tests: `node --test tests/*.test.mjs` (rules) and `node tests/e2e-queue.mjs` (drives a phone-sized Chromium through mixed batches, results hidden until the end, Save all, a full phone, orphan-file cleanup, the memory-mode pause, Stop and Retry, the 10-video limit, and simulated hung copies, silent and hung encoders, flaky reads and missing private storage; the failure tests check the debug log so they cannot pass without the failure happening). The page also accepts `?maxheld=2&aim=1500000&results=memory` for tests (smaller memory cap, smaller size target so short clips split, results kept in memory instead of on disk).

## How it stays reliable on weak phones

- The file is read lazily from disk, never loaded whole into memory.
- Hardware video decode/encode (WebCodecs); one pass at a time, one part at a time.
- Each part is under 20 MB and goes straight to disk, so memory stays flat however many videos are queued.
- The screen is kept awake while working. A failed pass is retried, then retried in software.
- A part that comes out too big is redone smaller, and if that still fails it is cut in two.
- Quality rule: never below 480p and about 0.07 bits per pixel; if the video can't meet that in one piece it is split instead.

## Files

- `index.html`: the whole app. `plan.mjs`: sizing and splitting rules (tested). `queue.mjs`: queue rules (tested). `queue/`: the older queue page, kept as it was. `vendor/`: pinned Mediabunny build (MPL-2.0).
- `sw.js`: removes the offline cache that older versions installed.

Must be served over https (or localhost). Works in Safari (iOS 16.4+) and Chrome on Android. `npm test` runs the planner tests.
