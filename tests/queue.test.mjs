import test from 'node:test';
import assert from 'node:assert/strict';
import * as Q from '../queue-next/queue.mjs';
import * as P from '../plan.mjs';

test('at most 10 videos per batch, first ones kept', () => {
  const files = Array.from({ length: 13 }, (_, i) => ({ name: `v${i}.mp4` }));
  const { kept, dropped } = Q.limitFiles(files);
  assert.equal(kept.length, 10);
  assert.equal(dropped, 3);
  assert.equal(kept[0].name, 'v0.mp4');
  assert.equal(Q.limitFiles(files.slice(0, 3)).dropped, 0);
});

test('output names are unique and safe', () => {
  assert.deepEqual(Q.uniqueBases(['clip.mp4', 'clip.mov', 'Clip.MP4']), ['clip', 'clip-2', 'Clip-3']);
  assert.deepEqual(Q.uniqueBases(['a.mp4', 'a.mp4', 'a-2.mp4']), ['a', 'a-2', 'a-2-2']);
  assert.equal(Q.safeBase('my video: "final"?.mp4'), 'my video_ _final_');
  assert.equal(Q.safeBase(''), 'video');
  assert.ok(Q.safeBase('x'.repeat(200) + '.mp4').length <= 50);
});

const part = (held, saved) => ({ held, saved });

test('memory policy: drops saved parts oldest-first, only as needed', () => {
  const parts = [part(true, true), part(true, true), part(true, false), part(true, false)];
  const r = Q.planRelease(parts, 4);
  assert.equal(r.wait, false);
  assert.deepEqual(r.release, [parts[0]]); // only one needs to go
});

test('memory policy: waits when everything held is unsaved', () => {
  const parts = [part(true, false), part(true, false), part(true, false), part(true, false)];
  const r = Q.planRelease(parts, 4);
  assert.equal(r.wait, true);
  assert.equal(r.release.length, 0);
});

test('memory policy: room is free below the cap, released parts do not count', () => {
  assert.deepEqual(Q.planRelease([part(true, false), part(true, false), part(true, false)], 4), { release: [], wait: false });
  const r = Q.planRelease([part(false, true), part(false, true), part(true, false), part(true, false)], 2);
  assert.equal(r.wait, true);
  const r2 = Q.planRelease([part(false, true), part(true, true), part(true, false)], 2);
  assert.equal(r2.wait, false);
  assert.equal(r2.release.length, 1);
});

test('queue counts', () => {
  const c = Q.queueCounts([{ state: 'done' }, { state: 'done' }, { state: 'failed' }, { state: 'stopped' }, { state: 'waiting' }]);
  assert.equal(c.done, 2);
  assert.equal(c.unfinished, 3);
  assert.equal(c.total, 5);
  assert.equal(c.retryable, 3);
  const d = Q.queueCounts([{ state: 'failed', permanent: true }, { state: 'failed' }, { state: 'done' }]);
  assert.equal(d.retryable, 1, 'a "too long" failure is not offered for retry');
  assert.equal(d.unfinished, 2);
});

test('which failures are permanent', () => {
  for (const code of ['toolong', 'novideo', 'codec', 'cantEncode']) assert.equal(Q.isPermanent({ code }), true);
  assert.equal(Q.isPermanent(new Error('boom')), false);
  assert.equal(Q.isPermanent({ code: 'unreadable' }), false);
  assert.equal(Q.isPermanent(null), false);
});

test('failure messages', () => {
  assert.match(Q.failureMessage({ code: 'toolong', detail: { parts: 30 } }), /30 parts.*12/);
  assert.equal(Q.failureMessage({ code: 'novideo' }), Q.FAILURE.novideo);
  assert.equal(Q.failureMessage(new TypeError('network error')), Q.FAILURE.readfail);
  assert.equal(Q.failureMessage(Object.assign(new Error('x'), { name: 'NotReadableError' })), Q.FAILURE.readfail);
  assert.match(Q.failureMessage(new Error('boom')), /boom/);
});

test('a 30 minute HD video is allowed, 90 minutes is not', () => {
  const parts = (minutes) => P.makePlan({ duration: minutes * 60, width: 1920, height: 1080, fps: 30 }).parts;
  assert.ok(parts(25) <= Q.MAX_PARTS_PER_VIDEO);
  assert.ok(parts(90) > Q.MAX_PARTS_PER_VIDEO);
});

test('bitrate cap only lowers, never raises', () => {
  assert.equal(P.capBitrate(1_000_000, 1280, 720, 30), 1_000_000);
  assert.equal(P.capBitrate(20_000_000, 1280, 720, 30), Math.round(0.2 * 1280 * 720 * 30));
});

test('resultName always says compressed, parts are numbered', () => {
  assert.equal(Q.resultName('clip', 1, false), 'clip-compressed.mp4');
  assert.equal(Q.resultName('clip', 2, true), 'clip-compressed-part2.mp4');
});
test('groupsOf splits into Discord-sized batches', () => {
  assert.deepEqual(Q.groupsOf([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(Q.groupsOf(Array.from({ length: 23 })).length, 3);
  assert.deepEqual(Q.groupsOf([]), []);
});
test('hasRoom needs the safety margin, unknown space is fine', () => {
  assert.equal(Q.hasRoom(1e9, 1e9 - 10e6), false);
  assert.equal(Q.hasRoom(1e9, 1e9 - 200e6), true);
  assert.equal(Q.hasRoom(undefined, undefined), true);
  assert.ok(Q.failureMessage({ code: 'nospace' }).includes('storage'));
});
