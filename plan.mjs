// Works out how to fit a video under Discord's limit: one video if it can stay sharp, otherwise several equal parts.
// Pure functions, no browser needed (tested in tests/plan.test.mjs).

export const LIMIT_BYTES = 20 * 1000 * 1000; // Discord's free limit: 20 MB
export const HARD_MAX_BYTES = 19_500_000; // anything bigger than this is redone smaller
export const AIM_BYTES = 17_800_000; // what we ask the encoder for; leaves room for overshoot and MP4 overhead
export const MIN_BPP = 0.07; // bits per pixel per frame below which a picture starts to look mushy
export const MIN_BPP_HD = 0.11; // above 720p a picture must be this well fed, otherwise 720p with more bits looks better
export const MIN_SHORT_SIDE = 480; // never go softer than this: split into more parts instead
export const FLOOR_SHORT_SIDE = 360; // only used when a video would need an absurd number of parts
export const MAX_SHORT_SIDE = 720; // Discord shows videos small; 720p is plenty
export const MAX_FPS = 30;
export const MAX_PARTS = 60;
export const AUDIO_BPS = 96_000;

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export function formatBytes(n) {
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
}

export function formatDuration(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/** Output size for a given short side, keeping the aspect ratio. Never bigger than the source. */
export function sizeFor(srcW, srcH, shortSide) {
  const srcShort = Math.min(srcW, srcH);
  const side = Math.min(shortSide, srcShort);
  const scale = side / srcShort;
  return { width: even(srcW * scale), height: even(srcH * scale) };
}

/** Video bitrate that fits `seconds` of footage into `bytes`, given the sound's bitrate. */
export function videoBitrate(seconds, bytes, audioBps) {
  return Math.floor((bytes * 8 * 0.97) / seconds - audioBps);
}

/**
 * Picks the number of parts and the picture size.
 * Fewest parts that still keep the picture at least MIN_SHORT_SIDE (or the source's own size, if smaller) and a healthy bitrate.
 */
export function makePlan({ duration, width, height, fps, audioBps = AUDIO_BPS, aimBytes = AIM_BYTES, maxShortSide = MAX_SHORT_SIDE }) {
  const outFps = Math.min(MAX_FPS, fps > 1 ? fps : 30);
  const srcShort = Math.min(width, height);
  const top = Math.min(maxShortSide, srcShort);
  const ladder = (floor) => [top, 720, 540, 480, 360].filter((s, i) => i === 0 || (s < top && s >= Math.min(floor, top)));
  for (const floor of [MIN_SHORT_SIDE, FLOOR_SHORT_SIDE]) {
    for (let parts = 1; parts <= MAX_PARTS; parts++) {
      const partSeconds = duration / parts;
      const vbps = videoBitrate(partSeconds, aimBytes, audioBps);
      if (vbps <= 0) continue;
      for (const side of ladder(floor)) {
        const { width: w, height: h } = sizeFor(width, height, side);
        if (vbps / (w * h * outFps) >= (side > MAX_SHORT_SIDE ? MIN_BPP_HD : MIN_BPP)) {
          return { parts, partSeconds, width: w, height: h, fps: outFps, videoBps: vbps, audioBps, shortSide: Math.min(w, h) };
        }
      }
    }
  }
  // Extremely long video: smallest picture, as many parts as allowed.
  const { width: w, height: h } = sizeFor(width, height, FLOOR_SHORT_SIDE);
  const partSeconds = duration / MAX_PARTS;
  return { parts: MAX_PARTS, partSeconds, width: w, height: h, fps: outFps, videoBps: Math.max(150_000, videoBitrate(partSeconds, aimBytes, audioBps)), audioBps, shortSide: Math.min(w, h) };
}

/** Equal time ranges. */
export function splitRanges(duration, parts) {
  const len = duration / parts;
  return Array.from({ length: parts }, (_, i) => ({ start: i * len, end: i === parts - 1 ? duration : (i + 1) * len }));
}

/** After a pass that came out `actual` bytes when we aimed for `aim`, the bitrate to ask for next. */
export function retryBitrate(videoBps, aim, actual) {
  return Math.max(100_000, Math.floor(videoBps * (aim / actual) * 0.9));
}

// ---- added for the multi-video page (queue/); makePlan above is unchanged ----
export const MAX_BPP = 0.2; // above this many bits per pixel per frame extra bitrate is wasted on a phone-sized video

/** Short clips would otherwise be given the whole 20 MB budget; no picture needs that. */
export function capBitrate(bps, width, height, fps) {
  return Math.min(bps, Math.round(MAX_BPP * width * height * fps));
}
