import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { createCanvas as make } from '@napi-rs/canvas';
import { Archive, capture, Feedback } from '../public/memory.mjs';
import { Field } from '../public/mosaic.mjs';
import { Renderer } from '../public/render.mjs';
import { Studio } from '../public/studio.mjs';
import { defaults } from '../public/settings.mjs';

// Exercise the browser's canvas path with a native 2D implementation in Node.
const previous = globalThis.document;
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas');
    return make(1, 1);
  },
};
after(() => {
  if (previous) globalThis.document = previous;
  else delete globalThis.document;
});

function fill(image, colour, x = 0, y = 0, w = image.width, h = image.height) {
  const ctx = image.getContext('2d');
  ctx.fillStyle = colour;
  ctx.fillRect(x, y, w, h);
}
const pixels = (image) => image.getContext('2d').getImageData(0, 0, image.width, image.height).data;
const rgb = (image, x = 0, y = 0) => [...image.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3);
const red = [255, 0, 0],
  blue = [0, 0, 255];
const setup = (options) => {
  const studio = new Studio(64, 48),
    source = make(64, 48),
    out = make(64, 48),
    renderer = new Renderer(make);
  const settings = { ...defaults, tileCount: 60, geometryLock: true, lines: 0, ...options };
  function take(colour, now, force = false) {
    fill(source, colour);
    studio.field.read(pixels(source));
    studio.frame(source, settings, 71, true, now, force);
    studio.render(renderer, out.getContext('2d'), source, settings, true);
    return studio.leaves;
  }
  return { studio, settings, out, take };
};

test('archive bounds its sample count, keeps independent pixels and observes expiry and preference', () => {
  const a = new Archive(),
    f = new Field(16, 8),
    image = make(16, 8);
  const s = { ...defaults, memory: true, memoryAge: 60, preference: 100 };
  fill(image, 'red');
  f.read(pixels(image));
  a.advance(f, image, s, 0);
  assert.equal(a.pick(s, 0, 0), null, 'current frame is not history');
  fill(image, 'blue');
  f.rgba.fill(0);
  f.read(pixels(image));
  for (let i = 1; i <= 45; i++) a.advance(f, image, s, i * 700);
  assert.ok(a.frames.length <= 12);
  assert.equal(a.frames[0].time, 0);
  assert.equal(a.frames.at(-1).time, 31500);
  assert.deepEqual(rgb(a.frames[0].image), red);
  assert.deepEqual([...a.frames[0].field.rgba.slice(0, 3)], red);
  const older = a.pick(s, 0.015, 32000);
  const newer = a.pick({ ...s, preference: -100 }, 0.015, 32000);
  assert.ok(older.time < newer.time);
  assert.equal(a.pick(s, 0, 95000), null);
  a.advance(f, image, s, 95000);
  assert.deepEqual(
    a.frames.map((x) => x.time),
    [95000],
  );
  a.advance(f, image, { ...s, memory: false }, 95001);
  assert.equal(a.frames.length, 0);
});

test('capturing an earlier patch detaches image and analysis data and is idempotent', () => {
  const f = new Field(16, 8),
    old = make(16, 8),
    live = make(16, 8);
  fill(old, 'black');
  fill(old, 'red', 5, 2, 6, 4);
  fill(live, 'blue');
  f.read(pixels(old));
  const c = { field: f, image: old, frame: 7, sx: 5, sy: 2, sw: 6, sh: 4 };
  capture(c, live, f);
  assert.equal(c.image, undefined);
  assert.equal(c.field, undefined);
  fill(old, 'blue');
  f.read(pixels(live));
  capture(c, live, f);
  assert.deepEqual(rgb(c.snapshot, 1, 1), red);
  assert.deepEqual([...c.patch.rgba.slice(0, 3)], red);
  assert.deepEqual([...c.patch.rgba.slice(-4, -1)], red);
});

test('frozen pixels retain the old colour, frozen assignments alone keep sampling the live image', () => {
  for (const freezeCrops of [false, true]) {
    const { take, settings, out } = setup({ freezeCrops, freezeAssignments: true, limit: 8 });
    const ids = take('red', 0).map((t) => t.crop.id);
    assert.deepEqual(
      take('blue', 200).map((t) => t.crop.id),
      ids,
    );
    assert.deepEqual(rgb(out), freezeCrops ? red : blue);
    settings.freezeCrops = false;
    take('blue', 500);
    assert.deepEqual(rgb(out), blue);
  }
});

test('a frozen tile can be replaced when its old pixels become a poor match', () => {
  const { take, out } = setup({ freezeCrops: true });
  const first = take('red', 0).map((t) => t.crop.snapshot);
  assert.ok(first.every(Boolean));
  assert.ok(take('rgb(254,0,0)', 100).every((t, i) => t.crop.snapshot === first[i]));
  const changed = take('blue', 250);
  assert.ok(changed.some((t, i) => t.crop.snapshot !== first[i] && t.since === 250));
  assert.ok(pixels(out).some((v, i) => i % 4 === 2 && v > 200));
});

test('history can supply a real crop, which drops out of capped and uncapped assignments at expiry', () => {
  for (const limit of [0, 8]) {
    const { take, out, studio } = setup({ memory: true, memoryAge: 1, preference: 100, limit });
    take('rgb(220,90,20)', 0);
    const tiles = take('rgb(220,90,21)', 650, true);
    const old = tiles.find((t) => t.crop?.frame);
    assert.ok(old && old.crop.time === 0);
    assert.deepEqual(rgb(out, old.x, old.y), [220, 90, 20]);
    assert.ok(take('blue', 1701).every((t) => t.crop && !t.crop.frame));
    assert.deepEqual(rgb(out), blue);
    assert.deepEqual(
      studio.archive.frames.map((f) => f.time),
      [1701],
    );
    studio.reset();
    assert.equal(studio.archive.frames.length, 0);
  }
});

function pair() {
  const f = new Field(32, 16),
    source = make(32, 16),
    out = make(32, 16);
  fill(source, 'red', 0, 0, 16, 16);
  fill(source, 'blue', 16, 0, 16, 16);
  const tiles = [0, 16].map((x) => ({ x, y: 0, w: 16, h: 16, crop: { sx: 16 - x, sy: 0, sw: 16, sh: 16 } }));
  const renderer = new Renderer(make),
    feedback = new Feedback();
  const draw = (extra = {}, live = false) => {
    const s = { ...defaults, lines: 0, self: true, generations: 1, feedback: 100, ...extra };
    feedback.draw(renderer, out.getContext('2d'), source, f, tiles, s, live);
    return rgb(out, 3, 3);
  };
  return { feedback, draw, source, out };
}
test('recursion applies the previous mosaic exactly once per additional generation', () => {
  const { draw, source, out } = pair();
  assert.deepEqual(draw(), blue); // each pass swaps the left and right halves
  assert.deepEqual(draw({ generations: 2 }), red);
  assert.deepEqual(draw({ generations: 3 }), blue);
  const blend = draw({ generations: 2, feedback: 50 });
  assert.ok(Math.abs(blend[0] - 127.5) < 2 && Math.abs(blend[2] - 127.5) < 2);
  assert.deepEqual(draw({ generations: 2, feedback: 50 }), blend);
  for (let x = 0; x < 32; x++) fill(source, x % 2 ? 'white' : 'black', x, 0, 1, 16);
  draw({ generations: 2 });
  const crisp = pixels(out);
  draw({ generations: 2, loss: 90 });
  assert.notDeepEqual(pixels(out), crisp);
});
test('live recursion carries the last output, and disabling feedback clears that state', () => {
  const { draw, feedback } = pair();
  assert.deepEqual(draw({}, true), blue);
  assert.deepEqual(draw({}, true), red);
  assert.deepEqual(draw({ feedback: 0 }, true), blue);
  assert.equal(feedback.previous, null);
  assert.deepEqual(draw({}, true), blue);
  assert.deepEqual(draw({ self: false }, true), blue);
  assert.equal(feedback.previous, null);
});

test('shared frozen sources refresh only after their tiles need it, while retaining the cap', () => {
  const { take, studio } = setup({ freezeCrops: true, limit: 5 });
  const first = take('red', 0).map((t) => t.crop.snapshot);
  assert.equal(new Set(first).size, 5);
  assert.ok(take('red', 100).every((t, i) => t.crop.snapshot === first[i]));
  const next = take('blue', 200);
  assert.ok(next.some((t, i) => t.crop.snapshot !== first[i]));
  assert.ok(studio.crops.size <= 5);
  assert.ok(new Set(next.map((t) => t.crop.snapshot)).size <= 5);
});

test('retaking a changed frozen patch obeys both pinned tiles and the rolling rate limit', () => {
  const { take, studio } = setup({ freezeCrops: true, rate: 2 });
  const first = take('red', 0).map((t) => t.crop.snapshot);
  const tile = studio.leaves[0];
  studio.pin(tile);
  const count = (now) => take('blue', now).filter((t, i) => t.crop.snapshot !== first[i]).length;
  assert.equal(count(100), 2);
  assert.equal(count(900), 2);
  assert.equal(count(1100), 4);
  assert.equal(tile.crop.snapshot, first[0]);
  assert.deepEqual(rgb(tile.crop.snapshot), red);
});

test('large frozen crops use bounded snapshots while retaining source texture and aspect', () => {
  const board = make(360, 240),
    f = new Field(180, 120);
  fill(board, 'red');
  fill(board, 'blue', 180, 0, 180, 240);
  const small = make(180, 120);
  small.getContext('2d').drawImage(board, 0, 0, 180, 120);
  f.read(pixels(small));
  const c = { sx: 10, sy: 20, sw: 160, sh: 80 };
  capture(c, board, f, 4000);
  assert.ok(c.snapshot.width * c.snapshot.height < 1400);
  assert.ok(c.patch.width * c.patch.height < 160);
  assert.ok(Math.abs(c.snapshot.width / c.snapshot.height - 2) < 0.2);
  assert.deepEqual(rgb(c.snapshot), red);
  assert.deepEqual(rgb(c.snapshot, c.snapshot.width - 1, 0), blue);
  assert.deepEqual([...c.patch.rgba.slice(0, 3)], red);
  assert.deepEqual([...c.patch.rgba.slice(-4, -1)], blue);
});
