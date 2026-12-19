import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeSingle } from '../tools/make-single.mjs';

test('the root page is exactly the several-videos page in single mode (run: node tools/make-single.mjs)', () => {
  const src = fs.readFileSync(new URL('../queue-next/index.html', import.meta.url), 'utf8');
  const root = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(root, makeSingle(src));
});
