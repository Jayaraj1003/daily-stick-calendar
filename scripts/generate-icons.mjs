// Generates crisp RGBA PNG app icons for DayStick PWA & Android using only Node built-ins.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "..", "icons");
fs.mkdirSync(outDir, { recursive: true });

// CRC32 lookup table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function encodePNG(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sdRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendOver(dst, idx, r, g, b, a) {
  if (a <= 0) return;
  const sa = Math.min(1, Math.max(0, a));
  const da = dst[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  dst[idx] = Math.round((r * sa + dst[idx] * da * (1 - sa)) / outA);
  dst[idx + 1] = Math.round((g * sa + dst[idx + 1] * da * (1 - sa)) / outA);
  dst[idx + 2] = Math.round((b * sa + dst[idx + 2] * da * (1 - sa)) / outA);
  dst[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size, maskable = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = maskable ? 0.72 : 1.0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Normalized coords in [0, 1]
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;

      // Background gradient (bright teal #14b8a6 -> deep emerald #0f766e)
      const t = Math.min(1, Math.max(0, u * 0.5 + v * 0.65));
      const bgR = Math.round(lerp(20, 11, t));
      const bgG = Math.round(lerp(184, 102, t));
      const bgB = Math.round(lerp(166, 95, t));

      if (maskable) {
        blendOver(rgba, idx, bgR, bgG, bgB, 1);
      } else {
        const bgDist = sdRoundedRect(u, v, 0.5, 0.5, 0.48, 0.48, 0.22);
        const bgAlpha = Math.max(0, Math.min(1, 0.5 - bgDist * size));
        blendOver(rgba, idx, bgR, bgG, bgB, bgAlpha);
      }

      // Soft glossy highlight at top-left
      const shine = Math.max(0, 1 - Math.hypot(u - 0.28, v - 0.22) * 1.45) * 0.22;
      if (rgba[idx + 3] > 0) {
        blendOver(rgba, idx, 255, 255, 255, shine);
      }

      // Map into glyph space centered at (0.5, 0.5)
      const gu = 0.5 + (u - 0.5) / scale;
      const gv = 0.5 + (v - 0.5) / scale;

      // White calendar card inside
      const cardDist = sdRoundedRect(gu, gv, 0.5, 0.53, 0.29, 0.26, 0.08);
      const cardAlpha = Math.max(0, Math.min(1, 0.5 - cardDist * size * scale));

      // Subtle card shadow
      const shDist = sdRoundedRect(gu, gv, 0.5, 0.555, 0.29, 0.26, 0.08);
      const shAlpha = Math.max(0, Math.min(1, (0.04 - shDist) * 8)) * 0.2;
      if (cardAlpha < 1 && rgba[idx + 3] > 0) {
        blendOver(rgba, idx, 5, 45, 42, shAlpha);
      }

      if (cardAlpha > 0) {
        // Cream-white paper face
        blendOver(rgba, idx, 252, 250, 246, cardAlpha);

        // Top amber header bar inside card
        if (gv < 0.405) {
          blendOver(rgba, idx, 15, 118, 110, cardAlpha * 0.14);
        }
        // Horizontal divider line
        const divDist = sdSegment(gu, gv, 0.21, 0.405, 0.79, 0.405) - 0.018;
        const divAlpha = Math.max(0, Math.min(1, 0.5 - divDist * size * scale));
        blendOver(rgba, idx, 15, 118, 110, divAlpha * cardAlpha * 0.35);

        // Bold checkmark stamp
        const d1 = sdSegment(gu, gv, 0.36, 0.56, 0.46, 0.66) - 0.042;
        const d2 = sdSegment(gu, gv, 0.46, 0.66, 0.65, 0.47) - 0.042;
        const chkDist = Math.min(d1, d2);
        const chkAlpha = Math.max(0, Math.min(1, 0.5 - chkDist * size * scale));
        blendOver(rgba, idx, 15, 118, 110, chkAlpha * cardAlpha);
      }

      // Two binding rings at top of calendar
      for (const rx of [0.37, 0.63]) {
        const ringDist = sdRoundedRect(gu, gv, rx, 0.26, 0.032, 0.068, 0.03);
        const ringAlpha = Math.max(0, Math.min(1, 0.5 - ringDist * size * scale));
        blendOver(rgba, idx, 255, 255, 255, ringAlpha);
      }
    }
  }

  return encodePNG(size, rgba);
}

const specs = [
  { name: "icon-192.png", size: 192, maskable: false },
  { name: "icon-512.png", size: 512, maskable: false },
  { name: "icon-maskable-512.png", size: 512, maskable: true },
  { name: "apple-touch-icon.png", size: 180, maskable: true },
];

for (const s of specs) {
  const buf = renderIcon(s.size, s.maskable);
  const file = path.join(outDir, s.name);
  fs.writeFileSync(file, buf);
  console.log(`Generated ${s.name} (${buf.length} bytes)`);
}

// Also populate native Android mipmap launcher icons if android/ exists
const androidResDir = path.resolve(__dirname, "..", "android", "app", "src", "main", "res");
if (fs.existsSync(androidResDir)) {
  const densities = [
    { dir: "mipmap-mdpi", launcher: 48, foreground: 108 },
    { dir: "mipmap-hdpi", launcher: 72, foreground: 162 },
    { dir: "mipmap-xhdpi", launcher: 96, foreground: 216 },
    { dir: "mipmap-xxhdpi", launcher: 144, foreground: 324 },
    { dir: "mipmap-xxxhdpi", launcher: 192, foreground: 432 },
  ];

  for (const d of densities) {
    const targetDir = path.join(androidResDir, d.dir);
    fs.mkdirSync(targetDir, { recursive: true });
    const iconBuf = renderIcon(d.launcher, false);
    const roundBuf = renderIcon(d.launcher, true);
    const fgBuf = renderIcon(d.foreground, true);
    fs.writeFileSync(path.join(targetDir, "ic_launcher.png"), iconBuf);
    fs.writeFileSync(path.join(targetDir, "ic_launcher_round.png"), roundBuf);
    fs.writeFileSync(path.join(targetDir, "ic_launcher_foreground.png"), fgBuf);
  }
  console.log("Updated Android mipmap launcher icons (mdpi -> xxxhdpi)");
}
