import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../plan.mjs';

test('short clip stays one video at 720p', () => {
  const p = P.makePlan({ duration: 60, width: 1920, height: 1080, fps: 30 });
  assert.equal(p.parts, 1);
  assert.equal(p.shortSide, 720);
});
test('long clip splits instead of going soft', () => {
  const p = P.makePlan({ duration: 1800, width: 1920, height: 1080, fps: 30 });
  assert.ok(p.parts > 1);
  assert.ok(p.shortSide >= 480);
  assert.ok(p.videoBps / (p.width * p.height * p.fps) >= P.MIN_BPP);
});
test('parts fit the budget', () => {
  for (const d of [30, 200, 600, 3600]) {
    const p = P.makePlan({ duration: d, width: 1080, height: 1920, fps: 60 });
    assert.ok(((p.videoBps + p.audioBps) * p.partSeconds) / 8 <= P.AIM_BYTES, `duration ${d}`);
    assert.equal(p.fps, 30);
  }
});
test('never upscales and dimensions are even', () => {
  const p = P.makePlan({ duration: 20, width: 641, height: 361, fps: 24 });
  assert.ok(p.width <= 642 && p.height <= 362 && p.width % 2 === 0 && p.height % 2 === 0);
});
test('ranges cover everything', () => {
  const r = P.splitRanges(100, 3);
  assert.equal(r[0].start, 0); assert.equal(r[2].end, 100); assert.equal(r[0].end, r[1].start);
});
test('retry bitrate shrinks when too big', () => assert.ok(P.retryBitrate(1e6, 17.8e6, 21e6) < 1e6));

test('short clips can keep 1080p when it is well fed; the default (720p max) is unchanged', () => {
  const clip = { duration: 17, width: 1080, height: 1920, fps: 30 };
  const hd = P.makePlan({ ...clip, maxShortSide: 1080 });
  assert.equal(hd.parts, 1); assert.equal(hd.shortSide, 1080);
  assert.ok(hd.videoBps > 7_000_000, 'the spare room goes into the picture');
  assert.equal(P.makePlan(clip).shortSide, 720, 'without the option nothing changes');
  const longer = P.makePlan({ duration: 60, width: 1080, height: 1920, fps: 30, maxShortSide: 1080 });
  assert.equal(longer.shortSide, 720, 'too little bitrate for 1080p: steps down to 720p, not a mushy 1080p');
  assert.equal(longer.parts, 1);
});
