// The root page is the several-videos page (queue-next/index.html) in "single" mode, so both always look and behave the same.
// Run `node tools/make-single.mjs` after editing queue-next/index.html; a unit test fails if index.html is out of date.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeSingle(source) {
  const swaps = [
    ['<body data-mode="several" data-root="../">', '<body data-mode="single" data-root="./">'],
    ['<title>Shrink videos for Discord (queue)</title>', '<title>Shrink a video for Discord</title>'],
    ['"mediabunny":"../vendor/', '"mediabunny":"./vendor/'],
    ["from '../plan.mjs'", "from './plan.mjs'"],
    ["from './queue.mjs'", "from './queue-next/queue.mjs'"],
    ["import('../vendor/", "import('./vendor/"],
  ];
  let out = source;
  for (const [a, b] of swaps) {
    if (out.split(a).length !== 2) throw new Error(`expected exactly one: ${a}`);
    out = out.replace(a, b);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = fs.readFileSync(path.join(root, 'queue-next/index.html'), 'utf8');
  fs.writeFileSync(path.join(root, 'index.html'), makeSingle(src));
  console.log('index.html written');
}
