// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Writes dist.zip from the contents of dist/ (the files at the archive root,
// as the deployment instructions expect), with Node's own zlib: no
// dependencies. Entries are sorted and carry the files' own times, so an
// unchanged build gives the same archive.
//
// Usage: node build-scripts/zip-dist.mjs [sourceDir] [zipFile]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SRC = path.resolve(process.argv[2] ?? 'dist');
const OUT = path.resolve(process.argv[3] ?? 'dist.zip');

if (!fs.existsSync(SRC) || !fs.statSync(SRC).isDirectory()) {
  console.error(`zip-dist: ${SRC} is not a directory; run the build first.`);
  process.exit(1);
}

// Every directory and file under SRC, as forward-slash paths relative to it.
const entries = [];
const walk = (dir) => {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(SRC, full).split(path.sep).join('/');
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      entries.push({ name: `${rel}/`, dir: true, mtime: stat.mtime });
      walk(full);
    } else if (stat.isFile()) {
      entries.push({ name: rel, dir: false, mtime: stat.mtime, full });
    }
  }
};
walk(SRC);

// MS-DOS date and time, as zip headers store them (local time, 2 s steps).
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xffff;
const dosDate = (d) => (((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;

const UTF8 = 0x0800; // general purpose flag: names are UTF-8
const parts = [];
const central = [];
let offset = 0;

for (const e of entries) {
  const nameBuf = Buffer.from(e.name, 'utf8');
  const data = e.dir ? Buffer.alloc(0) : fs.readFileSync(e.full);
  const deflated = e.dir ? data : zlib.deflateRawSync(data, { level: 9 });
  // Store a file whose deflated form is not smaller.
  const method = e.dir || deflated.length >= data.length ? 0 : 8;
  const body = method === 8 ? deflated : data;
  const crc = e.dir ? 0 : zlib.crc32(data) >>> 0;
  const time = dosTime(e.mtime), date = dosDate(e.mtime);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed to extract: 2.0
  local.writeUInt16LE(UTF8, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  parts.push(local, nameBuf, body);

  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(20, 4); // version made by: 2.0, MS-DOS attributes
  cen.writeUInt16LE(20, 6);
  cen.writeUInt16LE(UTF8, 8);
  cen.writeUInt16LE(method, 10);
  cen.writeUInt16LE(time, 12);
  cen.writeUInt16LE(date, 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(body.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28);
  cen.writeUInt16LE(0, 30); // extra field length
  cen.writeUInt16LE(0, 32); // comment length
  cen.writeUInt16LE(0, 34); // disk number
  cen.writeUInt16LE(0, 36); // internal attributes
  cen.writeUInt32LE(e.dir ? 0x10 : 0, 38); // external attributes: MS-DOS directory flag
  cen.writeUInt32LE(offset, 42);
  central.push(cen, nameBuf);

  offset += local.length + nameBuf.length + body.length;
}

const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

if (entries.length > 0xffff || offset > 0xffffffff) {
  console.error('zip-dist: too large for a plain zip (no ZIP64 support).');
  process.exit(1);
}

fs.rmSync(OUT, { force: true });
fs.writeFileSync(OUT, Buffer.concat([...parts, centralBuf, end]));
console.log(`zip-dist: ${path.relative(process.cwd(), OUT)}: ${entries.length} entries, ${(fs.statSync(OUT).size / 1024).toFixed(0)} kB`);
