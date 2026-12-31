#!/usr/bin/env node
// Writes the PWA icons with no dependencies (raw PNG via zlib).
//   node scripts/generate-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'icons');
mkdirSync(outDir, { recursive: true });

// cerulian-blue-600 from the Pi tokens: oklch(48.15% 0.075 231.49) → sRGB #1f6b8a-ish.
const BG = [31, 107, 141];
const FG = [250, 252, 253];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** The mark: a white M inside a rounded square (full bleed when maskable). */
function render(size, { maskable }) {
  const pixels = Buffer.alloc(size * size * 4);
  const pad = maskable ? size * 0.2 : size * 0.06;
  const radius = maskable ? 0 : size * 0.22;
  const scale = (size - pad * 2) / 512;
  const ox = pad;
  const oy = pad;
  const stroke = 58 * scale;
  const segments = [
    [118, 380, 118, 132],
    [118, 132, 256, 286],
    [256, 286, 394, 132],
    [394, 132, 394, 380],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      let inside = true;
      if (!maskable) {
        const rx = Math.max(radius - cx, 0, cx - (size - radius));
        const ry = Math.max(radius - cy, 0, cy - (size - radius));
        inside = rx * rx + ry * ry <= radius * radius;
      }
      if (!inside) continue;
      const mx = (cx - ox) / scale;
      const my = (cy - oy) / scale;
      let hit = false;
      for (const [ax, ay, bx, by] of segments) {
        if (distToSegment(mx, my, ax, ay, bx, by) <= stroke / 2 / scale) {
          hit = true;
          break;
        }
      }
      const [r, g, b] = hit ? FG : BG;
      const i = (y * size + x) * 4;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 255;
    }
  }
  return encodePng(size, pixels);
}

const outputs = [
  ['icon-192.png', 192, { maskable: false }],
  ['icon-512.png', 512, { maskable: false }],
  ['maskable-512.png', 512, { maskable: true }],
];
for (const [name, size, options] of outputs) {
  writeFileSync(path.join(outDir, name), render(size, options));
  console.log(`wrote public/icons/${name} (${size}×${size})`);
}
writeFileSync(path.join(root, 'public', 'apple-touch-icon.png'), render(180, { maskable: true }));
console.log('wrote public/apple-touch-icon.png (180×180)');
