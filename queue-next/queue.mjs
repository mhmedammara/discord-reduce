// Rules for the multi-video queue. Pure functions, no browser needed (tested in tests/queue.test.mjs).

export const MAX_VIDEOS = 10; // per batch; also Discord's limit of files in one message
export const MAX_PARTS_PER_VIDEO = 12; // about 30 minutes of HD video; longer ones must be trimmed first
export const MAX_HELD = 4; // finished parts kept in memory at once (each is under 20 MB)

/** Keeps the first `max` files. */
export function limitFiles(files, max = MAX_VIDEOS) {
  return { kept: files.slice(0, max), dropped: Math.max(0, files.length - max) };
}

export function safeBase(name) {
  return String(name || 'video').replace(/\.[^.]+$/, '').replace(/[^\w.\- ]+/g, '_').trim().slice(0, 50) || 'video';
}

/** One output name per input, never repeated (two "clip.mp4" from different folders get "clip" and "clip-2"). */
export function uniqueBases(names) {
  const used = new Set();
  return names.map((n) => {
    const base = safeBase(n);
    let candidate = base;
    for (let k = 2; used.has(candidate.toLowerCase()); k++) candidate = `${base}-${k}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * Memory policy. `parts` are in creation order: { held: has its data in memory, saved: user shared/saved it }.
 * To start another part there must be fewer than `maxHeld` held. Saved ones are dropped, oldest first, only as needed.
 * Returns the parts to drop and whether we must wait for the user to save something.
 */
export function planRelease(parts, maxHeld = MAX_HELD) {
  const held = parts.filter((p) => p.held);
  const release = [];
  let count = held.length;
  for (const p of held) {
    if (count < maxHeld) break;
    if (p.saved) {
      release.push(p);
      count--;
    }
  }
  return { release, wait: count >= maxHeld };
}

/** Failures that would come out the same on a second try (retrying them is pointless). */
export function isPermanent(e) {
  return ['novideo', 'codec', 'cantEncode', 'toolong'].includes(e && e.code);
}

export const MIN_FREE_BYTES = 60e6; // keep this much free before starting another part

/** Result file name: "<name>-compressed.mp4", or "<name>-compressed-part2.mp4" when a video is cut into parts. */
export function resultName(base, n, multi) {
  return multi ? `${base}-compressed-part${n}.mp4` : `${base}-compressed.mp4`;
}

/** Discord takes 10 files per message: groups of at most `size` for the "share all" buttons. */
export function groupsOf(list, size = MAX_VIDEOS) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Is there room for another part? Unknown free space counts as room. */
export function hasRoom(quota, usage) {
  if (!(quota > 0) || typeof usage !== 'number') return true;
  return quota - usage >= MIN_FREE_BYTES;
}

export function queueCounts(items) {
  const c = { total: items.length, done: 0, failed: 0, stopped: 0, waiting: 0, working: 0, retryable: 0 };
  for (const it of items) {
    c[it.state] = (c[it.state] || 0) + 1;
    if (it.state !== 'done' && !(it.state === 'failed' && it.permanent)) c.retryable++;
  }
  c.unfinished = c.failed + c.stopped + c.waiting + c.working;
  return c;
}

export const FAILURE = {
  novideo: 'There is no video in this file.',
  codec: "This browser can't open this video's format. Try Chrome on Android or Safari on iPhone.",
  cantEncode: "This browser can't shrink videos. Use Chrome on Android or Safari (iOS 16.4+) on iPhone.",
  toobig: "Couldn't get it under 20 MB. Try a shorter video.",
  unreadable: "Couldn't read this file. Pick it again, from Files.",
  nospace: "The phone is nearly out of storage. Free some space (delete a few videos), then try again.",
  readfail: "The phone wouldn't hand over this file. Pick it again, from Files (not the gallery).",
};

export function isReadError(e) {
  return /network error|NotReadable|NotFound|Timeout|could not be read|abandoned/i.test(`${e && e.name} ${e && e.message}`);
}

/** Plain-language reason a video didn't finish. `e.code` / `e.detail` come from the page's own Friendly errors. */
export function failureMessage(e) {
  const code = e && e.code;
  if (code === 'toolong') {
    const d = e.detail || {};
    return `Too long: this would need ${d.parts} parts (the limit is ${MAX_PARTS_PER_VIDEO}, about 30 minutes). Trim it first, then try again.`;
  }
  if (FAILURE[code]) return FAILURE[code];
  if (isReadError(e)) return FAILURE.readfail;
  const msg = String((e && e.message) || e || 'unknown error').replace(/\s+/g, ' ').slice(0, 80);
  return `Something went wrong (${msg}). Closing other apps can help; the debug log has details.`;
}
