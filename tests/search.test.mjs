import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Field } from '../public/mosaic.mjs';
import { Search } from '../public/search.mjs';

function raster(W = 120, H = 80, pixel = (x, y) => [x, y, 150]) {
  const f = new Field(W, H),
    data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([...pixel(x, y), 255], 4 * (y * W + x));
  f.read(data);
  return f;
}
function tile(f, x = 0, y = 0, w = 8, h = 8, seed = 100) {
  const t = { x, y, w, h, seed };
  f.measure(t);
  return t;
}

test('seeded search respects crop regions, exclusions, disjointness, area and distance', () => {
  const f = raster();
  const settings = {
    region: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    exclude: { x: 0.4, y: 0.3, w: 0.3, h: 0.2 },
    minCrop: 10,
    maxCrop: 20,
    minDistance: 10,
    maxDistance: 40,
  };
  const s = new Search(f, settings),
    a = new Search(f, settings);
  for (let n = 0; n < 40; n++) {
    const t = tile(f, 28 + n, 16, 18, (n % 9) + 3, n * 37);
    const found = new Set();
    for (let k = 0; k < 100; k++) {
      const c = s.generate(t, k);
      assert.ok(c);
      assert.deepEqual(c, a.generate(t, k));
      assert.ok(s.allowed(t, c));
      const { sx, sy, sw, sh } = c;
      assert.ok(sx >= 12 && sy >= 8 && sx + sw <= 108 && sy + sh <= 72);
      assert.ok(sx >= 84 || sx + sw <= 48 || sy >= 40 || sy + sh <= 24);
      assert.ok(sx >= t.x + t.w || sx + sw <= t.x || sy >= t.y + t.h || sy + sh <= t.y);
      assert.ok(sw * sh >= 64 && sw * sh <= 256);
      const distance =
        (100 * Math.hypot(sx + sw / 2 - t.x - t.w / 2, sy + sh / 2 - t.y - t.h / 2)) / Math.hypot(120, 80);
      assert.ok(distance >= 10 - 1e-8 && distance <= 40 + 1e-8);
      found.add(sx + sy * 120);
    }
    assert.ok(found.size > 10);
  }
});

test('a fully blocked source returns null instead of substituting illegal pixels', () => {
  const f = raster(),
    t = tile(f, 12, 16, 24, 16);
  const c = { sx: 12, sy: 16, sw: 10, sh: 10 };
  for (const settings of [
    { region: { x: 0.1, y: 0.2, w: 0.2, h: 0.2 } },
    { exclude: { x: 0, y: 0, w: 1, h: 1 } },
    { minCrop: 75, maxCrop: 5 },
    { minDistance: 90, maxDistance: 95 },
    { maxDistance: 0 },
  ]) {
    const s = new Search(f, settings);
    assert.equal(s.generate(t, 0), null);
    assert.equal(s.allowed(t, c), false);
    assert.equal(s.best(t, c), null);
    assert.equal(s.score(t, c), Infinity);
  }
});

test('narrow source strips and smaller zoom factors still produce legal crops', () => {
  const f = raster(),
    t = tile(f, 0, 0, 10, 14);
  const narrow = new Search(f, { region: { x: 0.95, y: 0.05, w: 0.05, h: 0.9 }, zoom: 50 });
  for (let i = 0; i < 80; i++) {
    const c = narrow.generate(t, i);
    assert.ok(c && c.sw <= 6 && narrow.allowed(t, c));
  }
  const far = new Search(f, { zoom: 50 }),
    near = new Search(f, { zoom: 250 });
  assert.ok(far.generate(t, 2).sw > near.generate(t, 2).sw);
});

test('live, historical, and cropped snapshots use the correct raster and origin', () => {
  const f = raster(100, 80, (x) => (x < 40 ? [10, 60, 220] : [130, 140, 150]));
  const t = tile(f);
  const c = { sx: 56, sy: 37, sw: 8, sh: 8 };
  const hist = { ...c, field: raster(100, 80, () => [10, 60, 220]) };
  const frozen = { ...c, patch: raster(8, 8, () => [10, 60, 220]) };
  const s = new Search(f);
  assert.ok(s.score(t, c) > 1000);
  for (const donor of [hist, frozen]) {
    assert.equal(s.meanError(t, donor), 0);
    assert.equal(s.score(t, donor), 0);
    assert.deepEqual(s.best(t, donor), { error: 0, transform: 0 });
  }
  const inverse = new Search(f, { inverse: true });
  assert.ok(inverse.score(t, c) < inverse.score(t, hist));
  assert.ok(inverse.score(t, c) >= 0);
});

test('the selected transform repairs inverted, rotated and reflected patches', () => {
  const tex = (x, y) => [30 + x * 18, 40 + y * 13, 5 + x * y];
  const cases = [
    ['flipX', 1, (x, y) => tex(7 - x, y)],
    ['flipY', 2, (x, y) => tex(x, 7 - y)],
    ['rotate90', 4, (x, y) => tex(7 - y, x)],
    ['rotate180', 8, (x, y) => tex(7 - x, 7 - y)],
    ['negative', 16, (x, y) => tex(x, y).map((v) => 255 - v)],
  ];
  for (const [flag, mask, fn] of cases) {
    const f = raster(16, 8, (x, y) => (x < 8 ? tex(x, y) : fn(x - 8, y)));
    const t = tile(f),
      c = { sx: 8, sy: 0, sw: 8, sh: 8 };
    const s = new Search(f, { [flag]: true });
    const result = s.best(t, c);
    assert.equal(result.transform, mask, flag);
    assert.ok(result.error < 1e-6, flag + ' error ' + result.error);
    assert.equal(s.best(t, c, 0), null);
  }
});

test('stretch, brightness, colour and continuity independently affect the match', () => {
  const f = raster(24, 8, (x, y) =>
    x < 8
      ? y < 4
        ? [20, 20, 20]
        : [80, 80, 80]
      : x < 12 || x >= 20
        ? [220, 70, 60]
        : y >= 4
          ? [20, 20, 20]
          : [80, 80, 80],
  );
  const t = tile(f),
    c = { sx: 8, sy: 0, sw: 16, sh: 8 };
  const score = (opts) => new Search(f, opts).score(t, c);
  assert.equal(score({ fit: 0 }), 0);
  assert.ok(score({ fit: 0, stretch: true }) > 0);
  assert.ok(score({ continuity: 80 }) > score({ continuity: 0 }));
  assert.ok(score({ stretch: true, colour: 100 }) > score({ stretch: true, colour: 0 }));
  assert.ok(score({ stretch: true, brightness: 100 }) > score({ stretch: true, brightness: 0 }));
});
