#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(__dirname, '../web/public');

const EMERALD = [5, 150, 105, 255]; // Tailwind emerald-600 (#059669)
const WHITE = [255, 255, 255, 255];
const MINT = [209, 250, 229, 255]; // Tailwind emerald-100 (#d1fae5)
const TRANSPARENT = [0, 0, 0, 0];

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBytes = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
    return Buffer.concat([len, typeBytes, data, crc]);
}

function encodePng(width, height, rgba) {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0; // deflate
    ihdr[11] = 0; // adaptive filter
    ihdr[12] = 0; // no interlace

    const stride = width * 4;
    const raw = Buffer.alloc(height * (1 + stride));
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * (1 + stride);
        raw[rowStart] = 0;
        rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
    }

    return Buffer.concat([
        signature,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw, { level: 9 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
    const qx = Math.abs(px - cx) - (halfW - r);
    const qy = Math.abs(py - cy) - (halfH - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sampleIcon(nx, ny, { fullBleed, glyphScale }) {
    if (!fullBleed) {
        const bgDist = sdRoundedBox(nx, ny, 50, 50, 48, 48, 22);
        if (bgDist > 0) {
            return TRANSPARENT;
        }
    }

    // Transform point into normalized 0..100 glyph space around center (50, 50).
    const gx = (nx - 50) / glyphScale + 50;
    const gy = (ny - 50) / glyphScale + 50;

    // Left half (white) & right offset half (soft mint) representing a split bill.
    const leftDist = sdRoundedBox(gx, gy, 35, 45, 11, 25, 7);
    if (leftDist <= 0) {
        return WHITE;
    }

    const rightDist = sdRoundedBox(gx, gy, 65, 55, 11, 25, 7);
    if (rightDist <= 0) {
        return MINT;
    }

    return EMERALD;
}

function renderIconPng(size, opts) {
    const rgba = Buffer.alloc(size * size * 4);
    const samples = 4;
    const invTotal = 1 / (samples * samples);

    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            let rSum = 0;
            let gSum = 0;
            let bSum = 0;
            let aSum = 0;

            for (let sy = 0; sy < samples; sy += 1) {
                const ny = ((y + (sy + 0.5) / samples) / size) * 100;
                for (let sx = 0; sx < samples; sx += 1) {
                    const nx = ((x + (sx + 0.5) / samples) / size) * 100;
                    const [r, g, b, a] = sampleIcon(nx, ny, opts);
                    const alpha = a / 255;
                    rSum += r * alpha;
                    gSum += g * alpha;
                    bSum += b * alpha;
                    aSum += a;
                }
            }

            const avgA = aSum * invTotal;
            const offset = (y * size + x) * 4;
            if (avgA > 0) {
                const invAlpha = 255 / aSum;
                rgba[offset] = Math.round(rSum * invAlpha);
                rgba[offset + 1] = Math.round(gSum * invAlpha);
                rgba[offset + 2] = Math.round(bSum * invAlpha);
                rgba[offset + 3] = Math.round(avgA);
            }
        }
    }

    return encodePng(size, size, rgba);
}

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect x="2" y="2" width="96" height="96" rx="22" fill="#059669" />
  <rect x="24" y="20" width="22" height="50" rx="7" fill="#ffffff" />
  <rect x="54" y="30" width="22" height="50" rx="7" fill="#d1fae5" />
</svg>
`;

mkdirSync(publicDir, { recursive: true });
writeFileSync(resolve(publicDir, 'favicon.svg'), faviconSvg);
writeFileSync(
    resolve(publicDir, 'pwa-192x192.png'),
    renderIconPng(192, { fullBleed: false, glyphScale: 1.0 }),
);
writeFileSync(
    resolve(publicDir, 'pwa-512x512.png'),
    renderIconPng(512, { fullBleed: false, glyphScale: 1.0 }),
);
writeFileSync(
    resolve(publicDir, 'pwa-maskable-512x512.png'),
    renderIconPng(512, { fullBleed: true, glyphScale: 0.74 }),
);
writeFileSync(
    resolve(publicDir, 'apple-touch-icon.png'),
    renderIconPng(180, { fullBleed: true, glyphScale: 0.88 }),
);

console.log(`Generated PWA icons in ${publicDir}`);