import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

const out = 'extension/dist';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: ['extension/src/background.ts', 'extension/src/content.ts', 'extension/src/popup.ts', 'extension/src/welcome.ts'],
  outdir: out, bundle: true, format: 'iife', target: 'chrome116', logLevel: 'warning',
});
await cp('extension/manifest.json', `${out}/manifest.json`);
for (const f of ['popup.html', 'welcome.html', 'ui.css']) await cp(`extension/src/${f}`, `${out}/${f}`);
await cp('node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2', `${out}/geist.woff2`);

// Icon: a dot inside a loop.
function png(size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const b = Buffer.alloc(body.length + 8);
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc32(body), body.length + 4);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let a = 0;
    for (let k = 0; k < 16; k++) {
      const dx = x + ((k % 4) + 0.5) / 4 - size / 2, dy = y + ((k >> 2) + 0.5) / 4 - size / 2;
      const r = Math.hypot(dx, dy) / (size / 2);
      if (r < 0.42 || (r > 0.74 && r < 0.96)) a += 255 / 16;
    }
    const dot = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2) < 0.6;
    rows.set([...(dot ? [0xff, 0x5a, 0x1f] : [0x0a, 0x0a, 0x0a]), Math.round(a)], y * (size * 4 + 1) + 1 + x * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of [16, 32, 48, 128]) await writeFile(`${out}/icon${s}.png`, png(s));

// The same files as zips: one in a folder for the website, one flat for the Chrome Web Store.
async function zip(to, folder) {
const locals = [], central = [];
let offset = 0;
for (const f of (await readdir(out)).sort()) {
  const data = await readFile(`${out}/${f}`), packed = deflateRawSync(data), name = Buffer.from(`${folder}${f}`);
  const info = Buffer.alloc(26);
  info.writeUInt16LE(20, 0); info.writeUInt16LE(8, 4); info.writeUInt16LE(0x21, 8); // fixed date, 1 Jan 1980
  info.writeUInt32LE(crc32(data), 10); info.writeUInt32LE(packed.length, 14); info.writeUInt32LE(data.length, 18); info.writeUInt16LE(name.length, 22);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); info.copy(entry, 6); entry.writeUInt32LE(offset, 42);
  const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), info, name, packed]);
  locals.push(local); central.push(entry, name); offset += local.length;
}
const dir = Buffer.concat(central), tail = Buffer.alloc(22);
tail.writeUInt32LE(0x06054b50, 0); tail.writeUInt16LE(locals.length, 8); tail.writeUInt16LE(locals.length, 10); tail.writeUInt32LE(dir.length, 12); tail.writeUInt32LE(offset, 16);
await writeFile(to, Buffer.concat([...locals, dir, tail]));
}
await zip('public/workflow-recorder-extension.zip', 'workflow-recorder-extension/');
await zip('extension/chrome-web-store.zip', '');
console.log(`Extension built in ${out}`);
