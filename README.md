# Shrink video for Discord

One web page that makes a video fit Discord's **20 MB** limit, entirely on your phone. Nothing is uploaded.

1. Open the page, tap **Choose a video** (one at a time).
2. It shows the plan: one video, or several equal parts if one piece would look blurry.
3. Tap the button and keep the screen on until it finishes.
4. Tap **Share** (pick Discord) or **Save** on each part.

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
