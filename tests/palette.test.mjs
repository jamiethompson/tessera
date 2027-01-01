import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Studio } from '../public/studio.mjs';
import { Search } from '../public/search.mjs';
import { defaults } from '../public/settings.mjs';

const width = 120,
  height = 80;
const px = new Uint8ClampedArray(width * height * 4);
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++) px.set([2 * x, 3 * y, x + y, 255], (y * width + x) * 4);

function compose(seed, options, full = true) {
  const scene = new Studio(width, height),
    s = { ...defaults, ...options };
  scene.field.read(px);
  const tiles = scene.frame(null, s, seed, false, 0, true);
  const counts = new Map(),
    search = new Search(scene.field, s);
  for (const tile of tiles) {
    const c = tile.crop;
    if (!c) continue;
    assert.ok(search.allowed(tile, c), 'an ineligible crop was painted');
    counts.set(c.id, (counts.get(c.id) || 0) + 1);
  }
  assert.ok(counts.size <= s.limit);
  if (s.maxReuse) for (const n of counts.values()) assert.ok(n <= s.maxReuse);
  if (full)
    assert.equal(
      scene.empty,
      0,
      'seed ' + seed + ', ' + s.limit + ' × ' + s.maxReuse + ', ' + tiles.length + ' tiles',
    );
  return scene;
}

test('the palette covers every tile when every available use is needed', () => {
  for (const [limit, maxReuse] of [
    [2, 32],
    [8, 8],
    [16, 4],
    [64, 1],
  ]) {
    for (let seed = 0; seed < 40; seed++) compose(seed, { limit, maxReuse, tileCount: 64 });
  }
});

test('the first two source windows are usable even in very small compositions', () => {
  for (const tileCount of [2, 3, 4, 5, 11]) {
    for (let seed = 0; seed < 40; seed++) compose(seed, { limit: 2, maxReuse: 0, tileCount });
  }
});

test('tight reuse preserves diversity and keeps hard limits when capacity is insufficient', () => {
  const complete = compose(5, { limit: 8, maxReuse: 8, tileCount: 64 });
  const palette = [...complete.crops.values()];
  for (const channel of ['r', 'g']) {
    const values = palette.map((c) => c[channel]);
    assert.ok(Math.max(...values) - Math.min(...values) > 150);
  }
  const incomplete = compose(10, { limit: 8, maxReuse: 7, tileCount: 64 }, false);
  assert.equal(incomplete.empty, 8);
});

test('a live split or merge cannot strand both donors inside a single destination', () => {
  const frames = [0, 1, 2].map((frame) => {
    const data = new Uint8ClampedArray(px.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let v = 135;
        if (frame === 0 && x < 22 && y < 16) v = x < 9 ? 0 : 255;
        if (frame === 2 && x > 65 && y > 40) v = x % 9 < 3 ? 60 : 220;
        data.set([v, v, v, 255], 4 * (y * width + x));
      }
    return data;
  });
  for (const seed of [2, 6, 11, 12, 18, 24, 27, 33, 36]) {
    const tileCount = 5 + (seed % 30),
      maxReuse = seed % 3 === 0 ? Math.ceil(tileCount / 2) : 0;
    const s = { ...defaults, limit: 2, tileCount, maxReuse, detail: 100, variation: 55 };
    const scene = new Studio(width, height);
    const search = new Search(scene.field, s);
    for (const [index, frame] of frames.entries()) {
      scene.field.read(frame);
      const tiles = scene.frame(null, s, seed, true, index * 100, index === 0);
      assert.equal(scene.empty, 0);
      assert.equal(scene.crops.size, 2);
      for (const t of tiles) assert.ok(search.allowed(t, t.crop));
      if (maxReuse)
        for (const id of scene.crops.keys())
          assert.ok(tiles.filter((t) => t.crop.id === id).length <= maxReuse);
    }
    const ids = scene.leaves.map((t) => t.crop.id);
    scene.frame(null, s, seed, true, 400);
    assert.deepEqual(
      scene.leaves.map((t) => t.crop.id),
      ids,
    );
  }
});
