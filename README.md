# Shrink video for Discord

One web page that makes a video fit Discord's **20 MB** limit, entirely on your phone. Nothing is uploaded.

1. Open the page, tap **Choose a video** (one at a time).
2. It shows the plan: one video, or several equal parts if one piece would look blurry.
3. Tap the button and keep the screen on until it finishes.
4. Tap **Share** (pick Discord) or **Save** on each part.

## Several videos at once: `/queue/` (beta)

`https://<site>/queue/` takes up to **10 videos** and shrinks them **one after another**, never in parallel (a phone has one or two hardware video encoders and little memory, so parallel work is what crashes it). The single-video page at the root is unchanged and stays the stable version; the branch `v1` is a snapshot of it.

Limits, and why:

| Limit | Why |
| --- | --- |
| 10 videos per batch | Discord allows 10 files per message; longer queues mean the screen must stay on for longer. Extra videos are ignored with a notice. |
| 12 parts per video (about 30 minutes of HD) | Longer videos would need an hour of work and dozens of files. They are skipped with a reason ("trim it first"). |
| 4 finished parts in memory | Each part is under 20 MB. When 4 are held and none is shared or saved, the queue pauses; tapping **Share** or **Save** on one resumes it by itself. Shared/saved parts are dropped from memory only when room is needed. |

What keeps one bad video from breaking the rest:

- Every video is isolated: its own private-storage copy (deleted when that video ends), a fresh file handle for every encoding pass, and no state carried to the next video. A failure is shown on that video's card, with the reason, and the queue moves on after a short pause for the hardware to settle.
- **Stop** works at any moment, even while a read or the encoder is hung, and keeps everything finished so far. **Try the unfinished ones again** reruns only those.
- Every wait has a limit: reading the file (20 s per read, copy skipped after 25 s of no progress), reading its details (90 s), opening the encoder (60 s), and encoding (45 s without progress restarts the pass, and if the phone ignores the cancel the pass is abandoned after 8 s more). Retries go hardware, hardware with variable bitrate, then software.
- Each encoded part is opened and checked (has video, and the picture is not cut short) before it is kept, so a phone encoder that quietly produces nothing becomes a retry, not a broken file.
- "Choose more videos" asks before throwing away parts you have not shared or saved.

Tests: `node --test tests/*.test.mjs` (rules) and `node tests/e2e-queue.mjs` (drives a phone-sized Chromium through mixed batches, the memory pause, Stop and Retry, the 10-video limit, and simulated hung copies, silent and hung encoders, flaky reads and missing private storage; the failure tests check the debug log so they cannot pass without the failure happening). The page also accepts `?maxheld=2&aim=1500000` for tests (smaller memory cap, smaller size target so short clips split).

## How it stays reliable on weak phones

- The file is read lazily from disk, never loaded whole into memory.
- Hardware video decode/encode (WebCodecs); one pass at a time, one part at a time.
- Each part is under 20 MB, so at most a few small files are ever held in memory. After 3 unsaved parts it waits for you to save them.
- The screen is kept awake while working. A failed pass is retried, then retried in software.
- A part that comes out too big is redone smaller, and if that still fails it is cut in two.
- Quality rule: never below 480p and about 0.07 bits per pixel; if the video can't meet that in one piece it is split instead.

## Files

- `index.html`: the whole app. `plan.mjs`: sizing and splitting rules (tested). `vendor/`: pinned Mediabunny build (MPL-2.0).
- `sw.js`: removes the offline cache that older versions installed.

Must be served over https (or localhost). Works in Safari (iOS 16.4+) and Chrome on Android. `npm test` runs the planner tests.
