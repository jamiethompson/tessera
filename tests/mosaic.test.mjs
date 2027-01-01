import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Field, Mosaic, paint } from '../public/mosaic.mjs';

function image(w, h, phase = 0) {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const offset = (y * w + x) * 4;
      pixels[offset] = ((x + phase) * 255) / w;
      pixels[offset + 1] = (y * 255) / h;
      pixels[offset + 2] = (x + phase) % 50 < 25 && y > h / 3 ? 200 : 35;
      pixels[offset + 3] = 255;
    }
  return pixels;
}
const parts = (t) => [t.x, t.y, t.w, t.h, t.sx, t.sy, t.sw, t.sh];

test('summed-area means agree with a direct pixel count, including corners', () => {
  const field = new Field(43, 29),
    pixels = image(43, 29);
  field.read(pixels);
  for (const [x, y, w, h] of [
    [0, 0, 43, 29],
    [4, 7, 19, 13],
    [0, 10, 25, 18],
    [42, 28, 1, 1],
    [36, 12, 7, 17],
  ]) {
    const t = { x, y, w, h };
    field.measure(t);
    const sums = [0, 0, 0];
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) for (let k = 0; k < 3; k++) sums[k] += pixels[(j * 43 + i) * 4 + k];
    [t.r, t.g, t.b].forEach((value, k) => assert.ok(Math.abs(value - sums[k] / (w * h)) < 1e-7));
  }
});
test('rectangular layouts tile the whole frame and always borrow disjoint crops', () => {
  for (const [w, h] of [
    [40, 420],
    [164, 351],
    [240, 240],
    [316, 182],
    [420, 40],
  ]) {
    for (const seed of [731, 145, 60432]) {
      const m = new Mosaic(w, h, seed);
      for (const [n, zoom] of [
        [215, 0.5],
        [1180, 1],
        [6450, 2.5],
      ]) {
        m.field.read(image(w, h, seed % 30));
        m.layout(n, true);
        m.match(zoom, 0, true, 48);
        const hits = new Uint8Array(w * h);
        for (const t of m.leaves) {
          const [x, y, tw, th, sx, sy, sw, sh] = parts(t);
          assert.ok(parts(t).every(Number.isInteger));
          assert.ok(Math.min(tw, th, sw, sh) > 0 && Math.min(x, y, sx, sy) >= 0);
          assert.ok(x + tw <= w && sx + sw <= w && y + th <= h && sy + sh <= h);
          assert.ok(sx + sw <= x || sy + sh <= y || sx >= x + tw || sy >= y + th);
          for (let i = y; i < y + th; i++) for (let j = x; j < x + tw; j++) hits[i * w + j]++;
        }
        assert.ok(hits.every((hit) => hit === 1));
      }
    }
  }
});
test('real output pixel edges meet at awkward screen sizes', () => {
  const m = new Mosaic(163, 354);
  m.field.read(image(163, 354));
  m.layout(1180, false);
  m.match(1, 0, true);
  const width = 411,
    height = 891,
    hits = new Uint8Array(width * height);
  const ctx = {
    canvas: { width, height },
    drawImage(src, x, y, w, h, u, v, a, b) {
      assert.ok(x >= -1e-7 && y >= -1e-7 && x + w <= src.width + 1e-7 && y + h <= src.height + 1e-7);
      assert.ok(Math.abs(w / h - a / b) < 0.00001);
      for (let i = v; i < v + b; i++) for (let j = u; j < u + a; j++) hits[i * width + j]++;
    },
  };
  paint(ctx, ctx.canvas, m, 0);
  assert.ok(hits.every((n) => n === 1));
});
test('increasing candidate search improves mean colour error', () => {
  const m = new Mosaic(237, 225);
  m.field.read(image(237, 225));
  m.layout(1180, false);
  const score = (n) =>
    m.match(1, 0, true, n).reduce((error, t) => error + t.w * t.h * t.error, 0) / (237 * 225);
  const unselected = score(1),
    selected = score(248);
  assert.ok(selected < unselected * 0.1);
});
test('live input reuses good matches and responds to changed colours', () => {
  const m = new Mosaic(180, 225);
  const capture = (phase) => {
    m.field.read(image(180, 225, phase));
    m.layout(1180, true);
    m.match(1);
    return m.leaves.map(parts);
  };
  const first = capture(0),
    second = capture(0),
    third = capture(0),
    moved = capture(20);
  assert.ok(first.length > 100);
  assert.deepEqual(second, third);
  assert.notDeepEqual(third, moved);
});
