import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Field, Mosaic } from '../public/mosaic.mjs';
import { Geometry, isStandardGeometry } from '../public/geometry.mjs';

const coords = (t) => [t.x, t.y, t.w, t.h, t.seed];
const frame = (w, h, grey = (x, y) => (x < w / 2 ? ((x + y) % 2) * 230 + 10 : 90)) => {
  const f = new Field(w, h),
    pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = grey(i % w, Math.floor(i / w));
    pixels.set([v, v, v, 255], i * 4);
  }
  f.read(pixels);
  return f;
};

test('stock geometry, size and crop assignments survive lock toggles', () => {
  const f = frame(151, 263),
    g = new Geometry(),
    seed = 356;
  const src = new Mosaic(f.width, f.height, seed);
  src.field = f;
  const s = {
    size: 61,
    tileCount: 0,
    variation: 50,
    aspect: 35,
    orientation: 0,
    detail: 50,
    minTile: 2,
    alignment: 0,
  };
  assert.ok(isStandardGeometry({ ...s, geometryLock: true }));
  assert.ok(!isStandardGeometry({ ...s, orientation: 20 }));
  const a = [...g.layout(f, s, seed, true)];
  assert.equal(g.stock.field, f);
  assert.deepEqual(a.map(coords), src.layout(1180 * Math.exp((50 - 61) * 0.034), true).map(coords));
  g.stock.match(1, 0, true, 64, 0.8);
  const assigned = a.map((t) => [t.sx, t.sy]);
  for (const geometryLock of [true, false]) {
    const b = g.layout(f, { ...s, geometryLock }, seed, true);
    assert.equal(b.length, a.length);
    b.forEach((t, i) => assert.equal(t, a[i]));
    assert.deepEqual(
      b.map((t) => [t.sx, t.sy]),
      assigned,
    );
  }
});

test('explicit counts partition the frame exactly and respect the minimum edge', () => {
  const g = new Geometry();
  for (const [w, h] of [
    [40, 420],
    [151, 289],
    [320, 180],
    [187, 187],
  ]) {
    const f = frame(w, h);
    for (const [minTile, tileCount] of [
      [1, 2],
      [2, 113],
      [2, 4000],
      [3, 1999],
      [7, 3954],
      [20, 1200],
    ]) {
      const settings = { tileCount, minTile, variation: 100, aspect: 100, orientation: w > h ? 100 : -100 };
      const a = g.layout(f, settings, 987, true);
      assert.equal(a.length, Math.min(tileCount, Math.floor(w / minTile) * Math.floor(h / minTile)));
      const hits = new Uint8Array(w * h);
      for (const t of a) {
        assert.ok(coords(t).every(Number.isInteger));
        assert.ok(t.w >= minTile && t.h >= minTile);
        assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= w && t.y + t.h <= h);
        for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) hits[y * w + x]++;
      }
      assert.ok(hits.every((n) => n === 1));
    }
  }
});

test('locking holds custom cuts but measures the present frame and accepts structural edits', () => {
  const f = frame(320, 180),
    g = new Geometry();
  const s = { tileCount: 300, detail: 85 },
    locked = { ...s, geometryLock: true };
  const a = [...g.layout(f, s, 731, true)];
  const flat = frame(320, 180, () => 131);
  const b = g.layout(flat, locked, 731, true);
  assert.equal(a.length, b.length);
  b.forEach((t, i) => {
    assert.equal(t, a[i]);
    assert.ok(Math.abs(t.r - 131) < 1e-5);
  });
  const c = g.layout(flat, s, 731, true);
  assert.notDeepEqual(c.map(coords), a.map(coords));
  assert.equal(g.layout(flat, { ...locked, tileCount: 123 }, 731, true).length, 123);
  g.reset();
  assert.equal(g.layout(f, locked, 731, true).length, 300);
});

test('custom live cuts stay put under sensor noise without a lock', () => {
  const g = new Geometry(),
    s = { tileCount: 760, alignment: 25 };
  const f = frame(271, 154);
  const a = [...g.layout(f, s, 88, true)];
  const noisy = frame(271, 154, (x, y) => f.rgba[(y * 271 + x) * 4] + ((x * 3 + y * 2) % 5) - 2);
  for (const field of [f, noisy, f, noisy]) {
    const b = g.layout(field, s, 88, true);
    assert.equal(a.length, b.length);
    b.forEach((t, i) => assert.equal(t, a[i]));
  }
});

test('shape, direction, regularity, alignment, size and detail have distinct effects', () => {
  const f = frame(320, 180),
    g = new Geometry();
  const tiles = (s) => g.layout(f, { tileCount: 300, detail: 0, ...s }, 415, false);
  const mean = (ts, fn) => ts.reduce((n, t) => n + fn(t), 0) / ts.length;
  const slant = (t) => Math.log(t.w / t.h);
  const elongation = (aspect) => mean(tiles({ aspect }), (t) => Math.abs(slant(t)));
  assert.ok(elongation(100) > elongation(0) * 1.5);
  assert.ok(mean(tiles({ aspect: 100, orientation: 100 }), slant) < -1);
  assert.ok(mean(tiles({ aspect: 100, orientation: -100 }), slant) > 1);
  const variance = (variation) => mean(tiles({ variation }), (t) => (t.w * t.h - 192) ** 2);
  assert.ok(variance(100) > variance(0) * 2);
  const edges = (alignment) => new Set(tiles({ alignment }).map((t) => t.x)).size;
  assert.ok(edges(100) < edges(0));
  const left = (detail) => tiles({ detail }).filter((t) => t.x < 160).length;
  assert.ok(left(100) > left(0) + 50);
  const count = (size) => tiles({ tileCount: 0, size, aspect: 82 }).length;
  assert.ok(count(10) > count(80));
});

test('even a two-tile layout leaves space for a disjoint crop', () => {
  const g = new Geometry(),
    f = frame(163, 301);
  for (let seed = 0; seed < 60; seed++) {
    const settings = { tileCount: 2, minTile: 1 + (seed % 20), variation: 100, aspect: 100 };
    for (const t of g.layout(f, settings, seed, true)) {
      assert.ok(
        Math.max(t.x, f.width - t.x - t.w) >= Math.round(0.33 * f.width) ||
          Math.max(t.y, f.height - t.y - t.h) >= Math.round(0.33 * f.height),
      );
    }
  }
});
