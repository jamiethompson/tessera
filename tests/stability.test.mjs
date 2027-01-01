import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mosaic } from '../public/mosaic.mjs';

const W = 120,
  H = 80;
const frame = (sample) => {
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) pixels.set([...sample(i % W, Math.floor(i / W)), 255], i * 4);
  return pixels;
};
const scene = frame((x, y) => [(x + y) % 2 ? 224 : 32, 40 + x, 60 + 2 * y]);
const coords = (t) => [t.x, t.y, t.w, t.h, t.sx, t.sy, t.sw, t.sh];

function unchanged(current, first) {
  assert.equal(current.length, first.length);
  current.forEach((tile, i) => assert.deepEqual(tile, first[i]));
}

test('a still keeps every crop indefinitely', () => {
  const m = new Mosaic(W, H);
  m.field.read(scene);
  m.layout(180, false);
  const first = m.match(1, 0, true, 128, 0.8).map(coords);
  for (const ms of [4000, 9500, 60000, 86400000, Number.MAX_SAFE_INTEGER]) {
    unchanged(m.match(1, ms, false, 128, 0.8).map(coords), first);
  }
});

test('camera noise and a larger search budget cannot reshuffle a steady shot', () => {
  const m = new Mosaic(W, H);
  const capture = (pixels, budget, fresh = false) => {
    m.field.read(pixels);
    m.layout(180, true);
    return m.match(1, 0, fresh, budget, 0.8).map(coords);
  };
  const first = capture(scene, 128, true);
  unchanged(capture(scene, 248), first);
  for (let n = 0; n < 4; n++) {
    const noisy = scene.map((v, i) => (i % 4 === 3 ? v : v + (((i * 7 + n * 11) % 13) % 3) - 1));
    unchanged(capture(noisy, n % 2 ? 248 : 128), first);
  }
});

test('a better candidate elsewhere cannot displace an unchanged crop', () => {
  const m = new Mosaic(W, H);
  m.field.read(frame(() => [100, 100, 100]));
  const a = m.layout(200, true)[0];
  const inside = (x, y, u, v, w, h) => x >= u && x < u + w && y >= v && y < v + h;
  const target = (x, y) => inside(x, y, a.x, a.y, a.w, a.h);
  const picture = (extra) =>
    frame((x, y) => (target(x, y) || extra(x, y) ? [112, 112, 112] : [100, 100, 100]));
  const match = (engine, pixels, fresh) => {
    engine.field.read(pixels);
    engine.layout(200, true);
    const t = engine
      .match(1, 0, fresh, 248, 0.8)
      .find((t) => t.x === a.x && t.y === a.y && t.w === a.w && t.h === a.h);
    assert.ok(t);
    return coords(t);
  };
  const initial = match(
    m,
    picture(() => false),
    true,
  );
  const donor = initial.slice(4);
  const next = picture((x, y) => x > W / 2 && !inside(x, y, ...donor));
  assert.notDeepEqual(match(new Mosaic(W, H), next, true), initial, 'fresh search finds the better match');
  assert.deepEqual(match(m, next, false), initial);
});

test('a gradual change can force a bad crop out without disturbing distant tiles', () => {
  const m = new Mosaic(W, H);
  function take(pixels) {
    m.field.read(pixels);
    m.layout(220, true);
    return m.match(1, 0, false, 248, 0.8).map(coords);
  }
  const original = take(frame(() => [84, 84, 84]));
  const [x, y, w, h, sx, sy, sw, sh] = original.find(([x, y, w, h, sx]) => x + w < W / 4 && sx > (3 * W) / 4);
  const patch = (x, y) => x >= sx && y >= sy && x < sx + sw && y < sy + sh;
  const items = new Map(original.map((t) => [t.slice(0, 4).join(), t]));
  const key = [x, y, w, h].join();
  let rendered;
  for (let delta = 1; delta <= 45; delta++) {
    const pixels = frame((x, y) => (patch(x, y) ? Array(3).fill(84 + delta) : [84, 84, 84]));
    rendered = take(pixels);
    const current = rendered.find((t) => t.slice(0, 4).join() === key);
    assert.ok(current, 'target region remains in the layout');
    if (delta <= 8) assert.deepEqual(current, items.get(key));
  }
  const replaced = rendered.find((t) => t.slice(0, 4).join() === key);
  assert.notDeepEqual(replaced, items.get(key));
  const [, , , , u, v, a, b] = replaced;
  assert.ok(u + a <= sx || u >= sx + sw || v + b <= sy || v >= sy + sh);
  let checked = 0;
  for (const t of rendered) {
    const old = items.get(t.slice(0, 4).join());
    if (old && old[0] + old[2] < W / 3 && old[4] + old[6] < W / 3) {
      assert.deepEqual(t, old);
      checked++;
    }
  }
  assert.ok(checked > 2);
});
