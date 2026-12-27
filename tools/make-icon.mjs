// 앱 아이콘 PNG 만들기 (의존성 없음): 초록 둥근 사각형 + 흰 연필 줄 + 체크 표시
// node tools/make-icon.mjs → server/public/icon-192.png, icon-512.png, desktop/build/icon.png, android 아이콘
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.join(import.meta.dirname, '..');
function png(size, { round = true, padding = 0 } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const S = size;
  const r = round ? S * 0.22 : 0;
  const seg = (x, y, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    let t = ((x - ax) * dx + (y - ay) * dy) / l; t = Math.max(0, Math.min(1, t));
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
  };
  const p = padding * S;
  const inner = S - 2 * p;
  const k = (v) => p + v * inner;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let a = 0, cr = 0, cg = 0, cb = 0;
    // 배경 (모서리 둥글게, 4x 샘플)
    let cover = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const fx = x + (sx + 0.5) / 4, fy = y + (sy + 0.5) / 4;
      const qx = Math.max(r - fx, 0, fx - (S - r)), qy = Math.max(r - fy, 0, fy - (S - r));
      if (!round || Math.hypot(qx, qy) <= r) cover++;
    }
    if (cover) {
      const g = y / S;
      cr = 16 + 20 * g; cg = 185 - 40 * g; cb = 129 - 20 * g; a = cover / 16;
      // 공책 줄
      for (const ly of [0.36, 0.52, 0.68]) if (Math.abs(y - k(ly)) < inner * 0.012 && x > k(0.2) && x < k(0.8)) { cr = cr * 0.7 + 255 * 0.3; cg = cg * 0.7 + 255 * 0.3; cb = cb * 0.7 + 255 * 0.3; }
      // 체크 표시
      const d = Math.min(seg(x, y, k(0.27), k(0.52), k(0.44), k(0.70)), seg(x, y, k(0.44), k(0.70), k(0.76), k(0.30)));
      const w = inner * 0.075;
      if (d < w) { const m = Math.min(1, w - d); cr = cr * (1 - m) + 255 * m; cg = cg * (1 - m) + 255 * m; cb = cb * (1 - m) + 255 * m; }
    }
    const i = (y * S + x) * 4;
    px[i] = cr; px[i + 1] = cg; px[i + 2] = cb; px[i + 3] = Math.round(a * 255);
  }
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4); }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const out = (rel, buf) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); console.log(rel); };
out('server/public/icon-192.png', png(192));
out('server/public/icon-512.png', png(512));
out('server/public/icon-maskable-512.png', png(512, { round: false, padding: 0.1 }));
out('desktop/build/icon.png', png(512));
for (const [d, s] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) out(`android/app/src/main/res/mipmap-${d}/ic_launcher.png`, png(s));
