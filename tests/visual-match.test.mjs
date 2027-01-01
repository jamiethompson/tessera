import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mosaic, paint } from '../public/mosaic.mjs';

// Each band has the same two greys in equal proportions. Orientation and
// polarity distinguish a good fit from a different crop of the same mean.
const width = 192,
  height = 144;
const pixels = new Uint8ClampedArray(width * height * 4);
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++) {
    const axis = x < 64 ? x : x < 128 ? y : x + y;
    const shade = axis % 16 < 8 ? 60 : 196;
    pixels.set([shade, shade, shade, 255], (y * width + x) * 4);
  }

// Score the displayed result independently of the matcher's internal cost.
// Sample the actual source coordinates that paint() would pass to drawImage.
function pixelError(m) {
  let sum = 0,
    count = 0;
  const ctx = {
    canvas: { width, height },
    drawImage(src, sx, sy, sw, sh, x, y, w, h) {
      for (let v = 0; v < h; v++)
        for (let u = 0; u < w; u++) {
          const i = Math.floor(sx + ((u + 0.5) * sw) / w),
            j = Math.floor(sy + ((v + 0.5) * sh) / h);
          const delta = pixels[4 * ((y + v) * width + x + u)] - pixels[4 * (j * width + i)];
          sum += delta * delta;
          count++;
        }
    },
  };
  paint(ctx, ctx.canvas, m, 0);
  assert.equal(count, width * height);
  return sum / count;
}

test('visual fitting aligns repeated edges better than average colour alone', (t) => {
  const m = new Mosaic(width, height);
  m.field.read(pixels);
  m.layout(95, false);
  const run = (fit) => m.match(1, 0, true, 256, fit).map((tile) => [tile.sx, tile.sy, tile.sw, tile.sh]);
  const original = run(0),
    colourError = pixelError(m);
  run(1);
  const visualError = pixelError(m);
  t.diagnostic('Pixel MSE: colour ' + colourError.toFixed(1) + ', visual ' + visualError.toFixed(1));
  assert.ok(visualError < colourError * 0.8);
  assert.deepEqual(run(0), original, 'returning to colour-only restores the same crops');
});

test('visual fitting keeps the layout and only samples disjoint in-frame areas', () => {
  const m = new Mosaic(width, height, 97);
  m.field.read(pixels);
  const rectangles = () => m.leaves.map((t) => [t.x, t.y, t.w, t.h]);
  m.layout(250, true);
  const before = rectangles();
  for (const zoom of [0.5, 1, 2.5])
    for (const fit of [1, 0.5]) {
      for (const { x, y, w, h, sx, sy, sw, sh } of m.match(zoom, 0, false, 128, fit)) {
        assert.ok(sx >= 0 && sy >= 0 && sw > 0 && sh > 0 && sx + sw <= width && sy + sh <= height);
        assert.ok(sx + sw <= x || sy + sh <= y || sx >= x + w || sy >= y + h);
      }
      assert.deepEqual(rectangles(), before);
    }
});

test('a paused frame updates when only the visual fit changes', () => {
  const m = new Mosaic(width, height);
  m.field.read(pixels);
  m.layout(180, false);
  const run = (fit) => m.match(1, 0, false, 248, fit).map((t) => [t.sx, t.sy]);
  const before = run(0);
  const fitted = run(0.8);
  assert.notDeepEqual(fitted, before);
  assert.deepEqual(run(0.8), fitted);
  assert.deepEqual(run(0), before);
});

test('live matching stabilises on a fixed scene and follows a moving edge', () => {
  const m = new Mosaic(width, height);
  const take = (rgba) => {
    m.field.read(rgba);
    m.layout(800, true);
    return m.match(1, 0, false, 248, 0.8).map((t) => [t.x, t.y, t.sx, t.sy]);
  };
  for (let i = 0; i < 8; i++) take(pixels);
  const steady = take(pixels);
  assert.deepEqual(take(pixels), steady);
  const shift = 4 * 5;
  const moved = new Uint8ClampedArray(pixels.length);
  moved.set(pixels.subarray(shift));
  moved.set(pixels.subarray(0, shift), pixels.length - shift);
  assert.notDeepEqual(take(moved), steady);
});
