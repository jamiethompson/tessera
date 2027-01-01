import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Studio } from '../public/studio.mjs';
import { defaults, normalise, presets } from '../public/settings.mjs';

const W = 120,
  H = 80;
function frame(fn) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...fn(i % W, Math.floor(i / W)), 255], 4 * i);
  return data;
}
const scene = frame((x, y) => [2 * x, 3 * y, x + y]);
const changed = frame((x, y) => [(x * 13) % 256, (y * 17) % 256, ((x + y) * 7) % 256]);
const uniform = frame(() => [123, 123, 123]);
const source = (c) => c && [c.sx, c.sy, c.sw, c.sh].join(',');
const placement = (t) => [t.x, t.y, t.w, t.h, source(t.crop), t.transform].join('/');
const different = (a, b) => a.filter((v, i) => v !== b[i]).length;

function setup(options = {}, seed = 731) {
  const engine = new Studio(W, H),
    settings = { ...defaults, tileCount: 96, depth: 24, ...options };
  function take(data = scene, now = 0, live = true) {
    engine.field.read(data);
    return engine.frame(null, settings, seed, live, now).map(placement);
  }
  // Check the source rectangles themselves, independently of assigned IDs.
  function audit() {
    const uses = new Map();
    let empty = 0;
    for (const t of engine.leaves) {
      const c = t.crop;
      if (!c) {
        empty++;
        continue;
      }
      assert.ok(Number.isFinite(t.error));
      assert.ok(c.sx >= 0 && c.sy >= 0 && c.sw > 0 && c.sh > 0 && c.sx + c.sw <= W && c.sy + c.sh <= H);
      assert.ok(c.sx + c.sw <= t.x || c.sy + c.sh <= t.y || t.x + t.w <= c.sx || t.y + t.h <= c.sy);
      const id = source(c),
        list = uses.get(id) || [];
      if (settings.spacing) {
        const min = settings.spacing * Math.sqrt((W * H) / engine.leaves.length);
        for (const a of list)
          assert.ok(Math.hypot(t.x - a.x + (t.w - a.w) / 2, t.y - a.y + (t.h - a.h) / 2) >= min - 1e-8);
      }
      list.push(t);
      uses.set(id, list);
      if (settings.maxReuse) assert.ok(list.length <= settings.maxReuse);
    }
    assert.equal(empty, engine.empty);
    assert.equal(uses.size, engine.crops.size);
    if (settings.limit) assert.ok(uses.size <= settings.limit);
    return uses.size;
  }
  return { engine, settings, take, audit };
}

test('two, eight or sixteen actual crops cover the picture, even with transforms', () => {
  for (const limit of [2, 8, 16]) {
    const { take, engine, audit } = setup({
      limit,
      stretch: true,
      flipX: true,
      rotate180: true,
      negative: true,
    });
    for (const [pixels, now] of [
      [scene, 0],
      [changed, 200],
      [scene, 500],
    ]) {
      take(pixels, now);
      assert.ok(audit() >= 2);
      assert.equal(engine.empty, 0);
    }
  }
});

test('reuse and spacing are enforced even if the constraints leave holes', () => {
  for (const options of [
    { maxReuse: 1 },
    { limit: 8, maxReuse: 18 },
    { limit: 16, spacing: 1.5 },
    { limit: 8, maxReuse: 3 },
    { limit: 2, spacing: 3 },
  ]) {
    const { engine, take, audit } = setup(options);
    for (const [pixels, time] of [
      [scene, 0],
      [changed, 200],
    ]) {
      take(pixels, time);
      audit();
      if (options.maxReuse === 3) assert.equal(engine.empty, 96 - 8 * 3);
      else if (options.spacing === 3) assert.ok(engine.empty > 0);
      else assert.equal(engine.empty, 0);
    }
  }
});

test('source selections and exclusions constrain real assignments', () => {
  const region = { x: 0.1, y: 0.1, w: 0.7, h: 0.7 },
    exclude = { x: 0.35, y: 0.35, w: 0.2, h: 0.2 };
  const { take, audit, engine } = setup({ region, exclude, limit: 16 });
  take();
  audit();
  assert.equal(engine.empty, 0);
  for (const { crop: c } of engine.leaves) {
    assert.ok(c.sx >= 12 && c.sy >= 8 && c.sx + c.sw <= 96 && c.sy + c.sh <= 64);
    assert.ok(c.sx + c.sw <= 42 || c.sy + c.sh <= 28 || c.sx >= 66 || c.sy >= 44);
  }
  const impossible = setup({ region, exclude: region });
  impossible.take();
  assert.equal(impossible.audit(), 0);
  assert.equal(impossible.engine.empty, 96);
});

test('a photograph and noisy steady feed do not reshuffle', () => {
  const { take } = setup({ limit: 8, flipX: true });
  const first = take();
  for (let n = 1; n <= 5; n++) {
    const noisy = scene.map((v, i) => (i % 4 === 3 ? v : v + ((i * 3 + n * 7) % 5) - 2));
    assert.deepEqual(take(noisy, n * 60), first);
  }
  const still = setup({ limit: 2 });
  assert.deepEqual(still.take(scene, 0, false), still.take(scene, 600000, false));
});

test('frozen assignments still measure new frames; pins hold individual crops', () => {
  const frozen = setup({ freezeAssignments: true, limit: 8 });
  const first = frozen.take(),
    red = frozen.engine.leaves.map((t) => t.r);
  assert.deepEqual(frozen.take(changed, 200), first);
  assert.notDeepEqual(
    frozen.engine.leaves.map((t) => t.r),
    red,
  );
  const { engine, take, audit } = setup({ limit: 8 });
  const before = take(),
    tile = engine.at(0.32, 0.22),
    old = placement(tile);
  engine.pin(tile);
  assert.ok(different(before, take(changed, 300)) > 0);
  assert.equal(placement(engine.at(0.32, 0.22)), old);
  assert.equal(engine.pins.size, 1);
  engine.unpinAll();
  assert.equal(engine.pins.size, 0);
  assert.ok(!tile.pinned);
  audit();
});

test('the replacement rate is a rolling one-second ceiling', () => {
  for (const order of ['worst', 'largest', 'motion']) {
    const { take, audit } = setup({ rate: 2, order, limit: 8, tileCount: 100 });
    const original = take(),
      early = take(changed, 100);
    assert.equal(different(original, early), 2);
    assert.deepEqual(take(changed, 500), early);
    assert.deepEqual(take(changed, 1099), early);
    const later = take(changed, 1100);
    assert.equal(different(early, later), 2);
    audit();
  }
});

test('contagion favours reusing nearby crops on equal-colour areas', () => {
  const count = (contagion) => {
    const { take, audit, engine } = setup({ contagion });
    take(uniform);
    assert.equal(engine.empty, 0);
    return audit();
  };
  assert.ok(count(100) < count(0) / 2);
});

test('the preset catalogue produces working stills; saved settings exclude tool state', () => {
  for (const [name, , patch] of presets) {
    const config = normalise({ ...patch, view: 'age', pinMode: true, other: 314 });
    assert.equal(config.view, 'art');
    assert.equal(config.pinMode, false);
    assert.ok(!('other' in config));
    const { engine, take, audit } = setup(config);
    take(scene, 0, false);
    assert.ok(audit() > 0, name);
    assert.equal(engine.empty, 0, name);
    if (name === 'Eight Pieces') assert.equal(config.limit, 8);
  }
});

test('newly split rectangles can inherit a parent crop when detail arrives', () => {
  const texture = frame((x, y) => {
    const v = x < W / 2 ? ((x + y) % 2 ? 24 : 240) : 123;
    return [v, v, v];
  });
  const inherited = (inheritance) => {
    const { engine, take, audit } = setup({ tileCount: 160, inheritance });
    take(uniform);
    const before = engine.leaves.map((t) => ({ ...t }));
    take(texture, 300);
    audit();
    let n = 0;
    for (const t of engine.leaves) {
      const parent = before.find(
        (p) =>
          p.x <= t.x &&
          p.y <= t.y &&
          t.x + t.w <= p.x + p.w &&
          t.y + t.h <= p.y + p.h &&
          t.w * t.h < p.w * p.h,
      );
      if (parent && source(parent.crop) === source(t.crop)) n++;
    }
    return n;
  };
  assert.ok(inherited(true) > inherited(false) + 10);
});
