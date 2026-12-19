// End-to-end test for the multi-video page (queue/). Serves the repo, drives a phone-sized Chromium and checks:
//   mixed batch (good, duplicate names, unreadable file, already-small H.264), memory pause + Share, multi-part videos,
//   Stop keeps finished parts and Retry finishes the rest, the 10-video limit, and a hung private-storage write.
//
//   node tests/e2e-queue.mjs        (needs ffmpeg on PATH and `playwright` with a Chromium browser)
//
// Headless Chromium cannot encode H.264, so fixtures are VP8 + Opus and the page falls back to VP9-in-MP4 here.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-queue-'));

async function loadPlaywright() {
  try { return await import('playwright'); } catch {}
  return createRequire(process.env.PLAYWRIGHT_NODE_PATH || '/opt/node22/lib/node_modules/')('playwright');
}
const pw = await loadPlaywright();
const chromium = pw.chromium || pw.default.chromium;

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}/${process.env.QUEUE_DIR || 'queue-next'}/`;

// ---------------------------------------------------------------- fixtures
function ffmpeg(...a) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + r.stderr.slice(-800));
}
const src = (name, size, secs, kind = 'testsrc2') => ['-t', String(secs), '-f', 'lavfi', '-i', `${kind}=size=${size}:rate=30`, '-t', String(secs), '-f', 'lavfi', '-i', 'sine=frequency=440'];
const vp8 = ['-c:v', 'libvpx', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus', '-shortest'];
const f = (...n) => path.join(work, ...n);
fs.mkdirSync(f('a')); fs.mkdirSync(f('b'));
ffmpeg(...src('a', '320x240', 4), ...vp8, f('a', 'clip.webm'));
ffmpeg(...src('b', '320x240', 4, 'testsrc'), ...vp8, f('b', 'clip.webm'));
ffmpeg(...src('c', '320x240', 3, 'mandelbrot'), ...vp8, f('c.webm'));
ffmpeg(...src('m', '640x360', 60), ...vp8, f('multi.webm'));
ffmpeg(...src('l', '640x360', 150), ...vp8, f('long.webm'));
ffmpeg(...src('p', '320x240', 8), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f('pass.mp4'));
fs.writeFileSync(f('bad.mp4'), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251)));
for (let i = 1; i <= 11; i++) fs.copyFileSync(f('c.webm'), f(`t${i}.webm`));

// ---------------------------------------------------------------- helpers
const browser = await chromium.launch();
const results = [];
async function scenario(name, fn) {
  const t = Date.now();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await fn(page);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join(' | '));
    results.push(`PASS ${name} (${((Date.now() - t) / 1000).toFixed(0)}s)`);
  } catch (e) {
    results.push(`FAIL ${name}: ${e.message}`);
    await page.screenshot({ path: f(`fail-${results.length}.png`) }).catch(() => {});
    console.log(await page.evaluate(() => (window.__drLog || []).join('\n')).catch(() => ''));
  } finally { await ctx.close(); }
}
const open = async (page, query = '') => { await page.goto(base + query); };
const pick = (page, files) => page.setInputFiles('#file', files);
const waitIdle = (page, ms = 300000) => page.waitForFunction(() => !document.querySelector('#stopBtn') || document.querySelector('#stopBtn').hidden, null, { timeout: ms });
const cards = (page) => page.$$eval('.item', (els) => els.map((e) => ({
  name: e.querySelector('h3').textContent, state: e.dataset.state, err: e.querySelector('.err').textContent,
  parts: [...e.querySelectorAll('.partrow')].map((r) => ({ text: r.querySelector('.mute').textContent, buttons: !r.querySelector('.row').hidden })),
})));
const title = (page) => page.textContent('#qTitle');
/** Clicks Save on a part that is still held, whenever the queue is waiting for the user. */
function autoSave(page) {
  let stop = false;
  (async () => {
    while (!stop) {
      try {
        await page.waitForTimeout(250);
        if (!(await page.isHidden('#pause'))) {
          const b = page.locator('.partrow:not(:has(.row[hidden])) button:has-text("Save to phone")').first();
          if (await b.count()) await b.click({ timeout: 2000 });
        }
      } catch { if (page.isClosed()) return; }
    }
  })();
  return () => { stop = true; };
}

const opfsNames = (page) => page.evaluate(async () => { const out = []; for await (const [n] of (await navigator.storage.getDirectory()).entries()) out.push(n); return out; });
const mockShare = (page) => page.addInitScript(() => {
  navigator.canShare = () => true;
  navigator.share = async (d) => { (window.__shared ||= []).push(d.files.map((x) => `${x.name}:${x.size}`)); };
});

// ---------------------------------------------------------------- scenarios
await scenario('mixed batch: good, same names, unreadable, already-small H.264; retry keeps working', async (page) => {
  await open(page);
  await pick(page, [f('a', 'clip.webm'), f('b', 'clip.webm'), f('bad.mp4'), f('pass.mp4')]);
  await waitIdle(page);
  const c = await cards(page);
  assert.deepEqual(c.map((x) => x.state), ['done', 'done', 'failed', 'done']);
  assert.match(c[0].parts[0].text, /MB|KB/);
  assert.ok(c[2].err.length > 10, 'failed video says why');
  assert.equal(c[2].parts.length, 0);
  assert.match(await title(page), /3 of 4 done/);
  // Output names must differ for the two "clip.webm" inputs: check by saving both and reading the download names.
  const saved = [];
  page.on('download', (d) => saved.push(d.suggestedFilename()));
  const saves = page.locator('.partrow button:has-text("Save to phone")');
  for (let i = 0; i < (await saves.count()); i++) await saves.nth(i).click();
  await page.waitForTimeout(800);
  assert.deepEqual(saved.sort(), ['clip-2-compressed.mp4', 'clip-compressed.mp4', 'pass.mp4']);
  assert.equal(await page.isVisible('#retryBtn'), true);
  assert.match(await page.textContent('#retryBtn'), /Try the 1 unfinished one again/);
  await page.click('#retryBtn');
  await waitIdle(page);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done', 'done', 'failed', 'done']);
  assert.match(await title(page), /3 of 4 done/);
});

await scenario('memory cap: waits for Share, then carries on; shared parts are named and non-empty', async (page) => {
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => { (window.__shared ||= []).push(d.files.map((x) => `${x.name}:${x.size}`)); };
  });
  await open(page, '?maxheld=2&results=memory');
  await pick(page, [f('a', 'clip.webm'), f('b', 'clip.webm'), f('c.webm')]);
  await page.waitForSelector('#pause:not([hidden])', { timeout: 120000 });
  let c = await cards(page);
  assert.deepEqual(c.slice(0, 2).map((x) => x.state), ['done', 'done']);
  assert.ok(['working', 'waiting'].includes(c[2].state), 'third video has not been encoded yet');
  assert.equal(c[2].parts.length, 0);
  await page.locator('.partrow button:has-text("Share to Discord")').first().click();
  await waitIdle(page);
  c = await cards(page);
  assert.deepEqual(c.map((x) => x.state), ['done', 'done', 'done']);
  assert.equal(c[0].parts[0].buttons, false, 'the shared part was released to make room');
  assert.match(c[0].parts[0].text, /done ✓/);
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.match(shared[0][0], /^clip-compressed\.mp4:[1-9]\d+$/);
  assert.match(await title(page), /All done/);
});

await scenario('multi-part video: parts numbered; Stop keeps finished parts; Retry finishes everything', async (page) => {
  await open(page, '?aim=1500000');
  await pick(page, [f('multi.webm'), f('c.webm')]);
  await page.waitForSelector('.item:nth-child(1) .partrow', { state: 'attached', timeout: 180000 });
  await page.click('#stopBtn');
  await waitIdle(page, 60000);
  let c = await cards(page);
  assert.equal(c[0].state, 'stopped');
  assert.equal(c[1].state, 'stopped');
  assert.ok(c[0].parts.length >= 1 && c[0].parts.every((p) => p.buttons), 'finished parts are kept after Stop');
  assert.match(c[0].parts[0].text, /^Part 1 · /);
  assert.match(await title(page), /Stopped/);
  assert.match(await page.textContent('#retryBtn'), /Try the 2 unfinished ones again/);
  await page.click('#retryBtn');
  await waitIdle(page);
  c = await cards(page);
  assert.deepEqual(c.map((x) => x.state), ['done', 'done']);
  assert.ok(c[0].parts.length >= 2, 'long video was split into parts');
  assert.match(c[0].parts.at(-1).text, new RegExp(`^Part ${c[0].parts.length} `));
  assert.match(await title(page), /All done/);
});

await scenario('limit: only the first 10 of 11 videos are done, and the page says so', async (page) => {
  await open(page, '?maxheld=3&results=memory');
  const stop = autoSave(page);
  await pick(page, Array.from({ length: 11 }, (_, i) => f(`t${i + 1}.webm`)));
  await waitIdle(page, 400000);
  stop();
  const c = await cards(page);
  assert.equal(c.length, 10);
  assert.ok(c.every((x) => x.state === 'done'), JSON.stringify(c.map((x) => x.state)));
  assert.match(await page.textContent('#limitNote'), /11 videos.*first 10/);
});

await scenario('a hung write to private storage is skipped and the video still finishes', async (page) => {
  await page.addInitScript(() => {
    const w = FileSystemWritableFileStream.prototype.write;
    let n = 0;
    FileSystemWritableFileStream.prototype.write = function (...a) { return ++n > 0 ? new Promise(() => {}) : w.apply(this, a); };
  });
  await open(page);
  const t = Date.now();
  await pick(page, [f('a', 'clip.webm'), f('c.webm')]);
  await waitIdle(page, 120000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done', 'done']);
  assert.ok(Date.now() - t > 20000, 'it really waited for the stall before skipping');
  assert.match((await page.evaluate(() => window.__drLog)).join('\n'), /copy stalled for 25s/);
});

await scenario('too long: skipped with a reason, not offered for retry, the rest still finishes', async (page) => {
  await open(page, '?aim=500000'); // a tiny size target turns the 150 s clip into 20+ parts
  await pick(page, [f('long.webm'), f('a', 'clip.webm')]);
  await waitIdle(page, 120000);
  const c = await cards(page);
  assert.deepEqual(c.map((x) => x.state), ['failed', 'done']);
  assert.match(c[0].err, /Too long: this would need \d+ parts \(the limit is 12/);
  assert.equal(await page.isHidden('#retryBtn'), true, 'retrying a too-long video would fail the same way');
  assert.match(await title(page), /1 of 2 done/);
  assert.equal(await page.evaluate(() => document.querySelector('#againBtn').classList.contains('primary')), false, 'the result is the main thing to tap, not Choose more');
});

// The first encoder that sees a frame is mediabunny's capability probe, so "the real encoder" is the first one fed 4+ frames.
await scenario('an encoder that silently stops producing frames is caught and the part is redone', async (page) => {
  await page.addInitScript(() => {
    const Orig = window.VideoEncoder;
    const seen = new Map();
    window.VideoEncoder = class extends Orig {
      encode(...a) {
        const n = (seen.get(this) || 0) + 1; seen.set(this, n);
        if (n >= 4) window.__bad ||= this;
        return window.__bad === this ? undefined : super.encode(...a); // first 3 frames go through, the rest vanish
      }
    };
  });
  await open(page);
  await pick(page, [f('a', 'clip.webm'), f('c.webm')]);
  await waitIdle(page, 120000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done', 'done']);
  assert.ok(await page.evaluate(() => !!window.__bad), 'the broken encoder really was used first');
  const log = (await page.evaluate(() => window.__drLog)).join('\n');
  assert.match(log, /pass 1 failed: (the result is too short|the encoder produced no video)/, 'the cut-off result was detected, not kept');
});

await scenario('an encoder that hangs is restarted by the watchdog and the queue carries on', async (page) => {
  await page.addInitScript(() => {
    const Orig = window.VideoEncoder;
    const seen = new Map();
    window.VideoEncoder = class extends Orig {
      encode(...a) {
        const n = (seen.get(this) || 0) + 1; seen.set(this, n);
        if (n >= 4) window.__bad ||= this;
        return super.encode(...a);
      }
      flush() { return window.__bad === this ? new Promise(() => {}) : super.flush(); } // never answers
    };
  });
  await open(page);
  const t = Date.now();
  await pick(page, [f('a', 'clip.webm'), f('c.webm')]);
  await waitIdle(page, 200000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done', 'done']);
  assert.ok(Date.now() - t > 40000, 'it really waited for the stall before restarting');
  assert.match((await page.evaluate(() => window.__drLog)).join('\n'), /encoder stalled for 45s, restarting/);
});

await scenario('no private storage (older iPhones): the original file is used', async (page) => {
  await page.addInitScript(() => { delete FileSystemFileHandle.prototype.createWritable; });
  await open(page);
  await pick(page, [f('a', 'clip.webm'), f('c.webm')]);
  await waitIdle(page, 120000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done', 'done']);
});

await scenario('flaky reads from the phone (NotReadableError) are retried and recovered', async (page) => {
  await page.addInitScript(() => {
    const orig = Blob.prototype.arrayBuffer;
    let fails = 3;
    Blob.prototype.arrayBuffer = function () {
      if (this.size > 20000 && fails > 0) { fails--; return Promise.reject(new DOMException('simulated', 'NotReadableError')); }
      return orig.call(this);
    };
    window.__failsLeft = () => fails;
  });
  await open(page);
  await pick(page, [f('a', 'clip.webm')]);
  await waitIdle(page, 120000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done']);
  assert.equal(await page.evaluate(() => window.__failsLeft()), 0, 'the simulated failures really happened');
  assert.match((await page.evaluate(() => window.__drLog)).join('\n'), /copy read failed/);
});

await scenario('Stop while waiting for the user ends cleanly and keeps what is finished', async (page) => {
  await open(page, '?maxheld=2&results=memory');
  await pick(page, [f('a', 'clip.webm'), f('b', 'clip.webm'), f('c.webm')]);
  await page.waitForSelector('#pause:not([hidden])', { timeout: 120000 });
  await page.click('#stopBtn');
  await waitIdle(page, 30000);
  const c = await cards(page);
  assert.deepEqual(c.map((x) => x.state), ['done', 'done', 'stopped']);
  assert.ok(c[0].parts[0].buttons && c[1].parts[0].buttons);
  assert.equal(await page.isHidden('#pause'), true);
});

await scenario('"Choose more videos" asks before discarding unsaved parts, then starts a fresh batch', async (page) => {
  await open(page);
  await pick(page, [f('a', 'clip.webm'), f('b', 'clip.webm'), f('c.webm')]);
  await waitIdle(page);
  await page.click('#againBtn');
  assert.match(await page.textContent('#againBtn'), /Tap again to discard 3 unsaved parts/);
  assert.equal((await cards(page)).length, 3, 'nothing is discarded by the first tap');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#againBtn')]);
  await chooser.setFiles([f('t1.webm')]);
  await waitIdle(page);
  const c = await cards(page);
  assert.deepEqual(c.map((x) => `${x.name}:${x.state}`), ['t1.webm:done']);
});

await scenario('results appear only when everything is done; files are named "-compressed" and cleaned up', async (page) => {
  await mockShare(page);
  await open(page, '?aim=1500000');
  await pick(page, [f('multi.webm'), f('c.webm')]);
  await page.waitForSelector('.item:nth-child(1) .partrow', { state: 'attached', timeout: 180000 });
  assert.equal(await page.locator('.partrow').first().isVisible(), false, 'no result row while the queue runs');
  assert.equal(await page.isHidden('#allBox'), true);
  assert.match(await page.textContent('#qNote'), /when all of them are done/);
  assert.ok((await opfsNames(page)).some((n) => n.startsWith('result-')), 'finished parts are kept as files on disk');
  await waitIdle(page);
  assert.equal(await page.locator('.partrow').first().isVisible(), true, 'rows appear at the end');
  assert.equal(await page.isVisible('#allBox'), true);
  const c = await cards(page);
  const total = c.reduce((n, x) => n + x.parts.length, 0);
  assert.ok(total >= 3);
  assert.equal((await opfsNames(page)).filter((n) => n.startsWith('result-')).length, total, 'one file on disk per part');
  assert.match(await page.textContent('#allTitle'), new RegExp(`^${total} files ready`));
  await page.click('#saveAllBtn');
  await page.waitForTimeout(500 * total + 1500);
  assert.equal(await page.$$eval('.partrow', (r) => r.filter((x) => /done ✓/.test(x.textContent)).length), total, 'all marked as saved');
  // Choose more: results leave the disk.
  await page.click('#againBtn'); // armed? everything saved, so goes straight to the chooser
  await page.waitForTimeout(800);
  assert.equal((await opfsNames(page)).filter((n) => n.startsWith('result-')).length, 0, 'disk is cleaned when starting over');
});

await scenario('Save all downloads every file with its -compressed name', async (page) => {
  await open(page);
  const saved = [];
  page.on('download', (d) => saved.push(d.suggestedFilename()));
  await pick(page, [f('a', 'clip.webm'), f('c.webm')]);
  await waitIdle(page);
  await page.click('#saveAllBtn');
  await page.waitForTimeout(2500);
  assert.deepEqual(saved.sort(), ['c-compressed.mp4', 'clip-compressed.mp4']);
});

await scenario('almost no storage left: the video fails with a clear reason and can be retried', async (page) => {
  await page.addInitScript(() => { const e = navigator.storage.estimate.bind(navigator.storage); navigator.storage.estimate = async () => ({ quota: 1e9, usage: 1e9 - 1e6 }); });
  await open(page);
  await pick(page, [f('c.webm')]);
  await waitIdle(page, 60000);
  const c = await cards(page);
  assert.equal(c[0].state, 'failed');
  assert.match(c[0].err, /out of storage/);
  assert.equal(await page.isVisible('#retryBtn'), true);
});

await scenario('files left by closed tabs are removed, files of open tabs are not', async (page) => {
  await open(page);
  await page.evaluate(async () => {
    navigator.locks.request('dr-tab-live1', () => new Promise(() => {}));
    const dir = await navigator.storage.getDirectory();
    for (const n of [`result-tdead1-${Date.now()}-1`, `picked-video-tdead1-${Date.now()}-2`, `result-tlive1-${Date.now()}-3`, `picked-video-${Date.now() - 7 * 3600e3}-4`]) {
      const w = await (await dir.getFileHandle(n, { create: true })).createWritable(); await w.write(new Uint8Array(10)); await w.close();
    }
  });
  const p2 = await page.context().newPage();
  await p2.goto(base);
  await p2.waitForTimeout(1500);
  const names = (await opfsNames(p2)).filter((n) => !n.startsWith('picked-video-t' + 'x'));
  assert.deepEqual(names.filter((n) => /tdead1|tlive1|picked-video-\d/.test(n)).map((n) => n.replace(/-\d{10,}.*/, '')), ['result-tlive1']);
});

await scenario('Share: if the phone refuses the stored file, one more tap shares an in-memory copy', async (page) => {
  await page.addInitScript(() => {
    navigator.canShare = () => true; let n = 0;
    navigator.share = async (d) => {
      if (n++ === 0) throw new DOMException('no', 'NotAllowedError'); // the phone refuses the first try
      if (d.files.some((x) => !x.name)) throw new DOMException('bad', 'TypeError');
      (window.__shared ||= []).push(d.files.map((x) => x.name + ':' + x.size));
    };
  });
  await open(page, '?aim=1500000'); await pick(page, [f('multi.webm'), f('c.webm')]); await waitIdle(page);
  const btn = page.locator('.partrow button').first();
  await btn.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.partrow button')].some((b) => /Tap again/.test(b.textContent)), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__shared), undefined, 'nothing shared yet');
  await btn.click();
  const sh = await page.evaluate(() => window.__shared);
  assert.ok(sh && sh.length === 1 && sh[0].length === 1 && /-compressed-part1\.mp4:[1-9]\d+$/.test(sh[0][0]), JSON.stringify(sh));
  assert.equal(await page.$$eval('.partrow', (r) => r.filter((x) => /done ✓/.test(x.textContent)).length), 1);
  assert.equal((await btn.textContent()).trim(), 'Shared ✓', 'the button says Shared after sharing');
});

const rootBase = base.replace(/queue-next\/$/, '');
await scenario('every page has the same footer, linking to the other page', async (page) => {
  await open(page);
  assert.equal((await page.textContent('#foot')).trim(), 'Single video · Several videos · v2.3.0');
  assert.deepEqual(await page.$$eval('#foot a', (a) => a.map((x) => x.getAttribute('href'))), ['../']);
  await page.goto(rootBase);
  assert.equal((await page.textContent('#foot')).trim(), 'Single video · Several videos · v2.3.0');
  assert.deepEqual(await page.$$eval('#foot a', (a) => a.map((x) => x.getAttribute('href'))), ['./queue-next/']);
});

await scenario('root page = the same page for one video: same look, same flow, one file at a time', async (page) => {
  await page.goto(rootBase + '?aim=1500000');
  assert.equal(await page.getAttribute('#file', 'multiple'), null, 'one video at a time');
  assert.equal(await page.textContent('#filesBtn'), 'Choose a video');
  assert.match(await page.textContent('#pickTitle'), /Shrink a video for Discord/);
  assert.equal(await page.title(), 'Shrink a video for Discord');
  await pick(page, [f('multi.webm')]);
  await page.waitForSelector('.partrow', { state: 'attached', timeout: 180000 });
  assert.equal(await page.locator('.partrow').first().isVisible(), false, 'parts are held back until the video is done');
  await waitIdle(page);
  assert.equal(await page.locator('.partrow').first().isVisible(), true);
  assert.match(await title(page), /^Done$/);
  const saved = [];
  page.on('download', (d) => saved.push(d.suggestedFilename()));
  await page.click('#saveAllBtn');
  await page.waitForTimeout(500 * 5 + 1500);
  assert.ok(saved.length >= 3 && saved.every((n, i) => /^multi-compressed-part\d+\.mp4$/.test(n)), saved.join(','));
  assert.equal(await page.textContent('#againBtn'), 'Choose another video');
});

await scenario('root page: a video already under 20 MB is passed through, a bad file says why and offers Try again', async (page) => {
  await page.goto(rootBase);
  await pick(page, [f('pass.mp4')]);
  await waitIdle(page, 60000);
  assert.deepEqual((await cards(page)).map((x) => x.state), ['done']);
  await page.click('#againBtn');
  await page.click('#againBtn').catch(() => {});
  await page.goto(rootBase);
  await pick(page, [f('bad.mp4')]);
  await waitIdle(page, 60000);
  const c = await cards(page);
  assert.equal(c[0].state, 'failed');
  assert.ok(c[0].err.length > 10);
});

await browser.close();
server.close();
console.log('\n' + results.join('\n'));
fs.rmSync(work, { recursive: true, force: true });
process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
