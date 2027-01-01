import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createCanvas as make } from '@napi-rs/canvas';
import { Renderer } from '../public/render.mjs';
import { Mosaic, paint } from '../public/mosaic.mjs';

const pixel = (canvas, x = 0, y = 0) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
const bytes = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
const fill = (w, h, colour) => {
  const canvas = make(w, h),
    ctx = canvas.getContext('2d');
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, w, h);
  return canvas;
};
const patch = (w, h) => ({
  x: 0,
  y: 0,
  w,
  h,
  transform: 0,
  r: 235,
  g: 130,
  b: 12,
  crop: { id: 1, sx: 0, sy: 0, sw: w, sh: h },
});

test('the unmodified renderer is pixel-identical to the original mosaic', () => {
  const w = 64,
    h = 48;
  const source = fill(w, h, 'navy'),
    a = make(w, h),
    b = make(w, h);
  const ctx = source.getContext('2d');
  ctx.fillStyle = 'orange';
  ctx.fillRect(10, 8, 42, 19);
  const m = new Mosaic(w, h);
  m.field.read(bytes(source));
  m.layout(120, false);
  m.match(1, 0, true, 128, 0.8);
  paint(a.getContext('2d'), source, m, 18);
  new Renderer(make).draw(b.getContext('2d'), source, m.field, m.leaves, { lines: 18 });
  assert.deepEqual(bytes(a), bytes(b));
});

test('all sixteen rotation/reflection combinations use the agreed coordinate order', () => {
  const source = make(4, 4),
    s = source.getContext('2d'),
    dest = make(4, 4);
  const renderer = new Renderer(make),
    t = patch(4, 4);
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      s.fillStyle = 'rgb(' + x * 64 + ',' + y * 64 + ',0)';
      s.fillRect(x, y, 1, 1);
    }
  for (let mask = 0; mask < 16; mask++) {
    t.transform = mask;
    renderer.draw(dest.getContext('2d'), source, source, [t], { lines: 0 });
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) {
        let u = mask & 1 ? 3 - x : x,
          v = mask & 2 ? 3 - y : y;
        for (let r = mask >> 2; r > 0; r--) [u, v] = [v, 3 - u];
        assert.deepEqual(pixel(dest, x, y), [64 * u, 64 * v, 0, 255]);
      }
  }
});

test('snapshot and history have priority over the current frame', () => {
  const a = fill(8, 4, 'black'),
    b = fill(4, 2, 'red'),
    c = fill(3, 6, 'blue');
  const out = make(8, 4),
    r = new Renderer(make),
    t = patch(8, 4);
  t.crop.image = b;
  r.draw(out.getContext('2d'), a, a, [t], { lines: 0 });
  assert.deepEqual(pixel(out), [255, 0, 0, 255]);
  t.crop.snapshot = c;
  r.draw(out.getContext('2d'), a, a, [t], { lines: 0, limit: 2 });
  assert.deepEqual(pixel(out), [0, 0, 255, 255]);
  assert.deepEqual(pixel(out, 7, 3), [0, 0, 255, 255]);
  t.crop = null;
  r.draw(out.getContext('2d'), a, a, [t], { lines: 0 });
  assert.deepEqual(pixel(out), [16, 17, 19, 255]);
});

test('colour, perspective, pixelation and the hard monochrome print transform leave the source intact', () => {
  const a = fill(32, 32, 'rgb(207,123,22)'),
    out = make(32, 32);
  const r = new Renderer(make),
    t = patch(32, 32);
  const draw = (mask, opts = {}) => {
    t.transform = mask;
    r.draw(out.getContext('2d'), a, a, [t], { lines: 0, ...opts });
    return pixel(out);
  };
  assert.deepEqual(draw(16), [48, 132, 233, 255]);
  assert.deepEqual(draw(32), [125, 125, 125, 255]);
  assert.deepEqual(draw(64), [204, 102, 0, 255]);
  assert.deepEqual(draw(16 | 32 | 64), [153, 153, 153, 255]);
  assert.deepEqual(pixel(a), [207, 123, 22, 255]);
  draw(0, { printer: true });
  assert.deepEqual(new Set(bytes(out)), new Set([0, 255]));
  const s = a.getContext('2d');
  for (let i = 0; i < 32; i++) {
    s.fillStyle = 'rgb(' + i * 7 + ',0,0)';
    s.fillRect(i, 0, 1, 32);
  }
  draw(128);
  assert.equal(new Set(bytes(out).filter((v, i) => i % 4 === 0)).size, 4);
  draw(256);
  assert.ok(pixel(out, 0, 30)[0] > pixel(out, 0, 0)[0]);
  assert.deepEqual(draw(0), [0, 0, 0, 255]);
});

test('all inspection modes paint on their own layer and clear on return to art', () => {
  const f = { width: 80, height: 40 },
    a = make(80, 40),
    r = new Renderer(make);
  const t = patch(40, 40),
    u = patch(40, 40);
  u.x = 40;
  t.error = 1000;
  t.since = 0;
  u.error = 1;
  u.since = 990;
  t.crop.sx = u.crop.sx = 40;
  for (const view of ['trace', 'links', 'usage', 'error', 'age']) {
    r.overlay(a.getContext('2d'), f, [t, u], { view }, t, 1000);
    assert.ok(
      bytes(a).some((x) => x),
      view,
    );
  }
  r.overlay(a.getContext('2d'), f, [t, u], { view: 'art' }, t, 1000);
  assert.ok(bytes(a).every((x) => x === 0));
});
