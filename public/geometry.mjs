import { Mosaic } from './mosaic.mjs';

const defaults = {
  tileCount: 0,
  variation: 50,
  aspect: 35,
  orientation: 0,
  detail: 50,
  minTile: 2,
  alignment: 0,
};
const controls = Object.keys(defaults);
const limit = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const number = (s, k) => (Number.isFinite(+s[k]) ? +s[k] : defaults[k]);

export function isStandardGeometry(settings = {}) {
  return controls.every((k) => number(settings, k) === defaults[k]);
}

function mix(v) {
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return (v ^ (v >>> 16)) >>> 0;
}
const random = (n) => mix(n) / 4294967296;

function rectangle(x, y, w, h, seed) {
  return {
    x,
    y,
    w,
    h,
    seed,
    r: 0,
    g: 0,
    b: 0,
    sigma: 0,
    sx: -1,
    sy: -1,
    sw: 0,
    sh: 0,
    fit: -1,
    zoom: -1,
    error: 0,
    reference: Infinity,
    children: null,
    splitAt: -1,
    anchor: NaN,
    priority: 0,
  };
}

// Reserve the full subdivision capacity of a region. If both children
// waste a remainder at a cut, a feasible exact count can become impossible.
// Snap one side to the nearest multiple of the minimum in that case.
function cutPosition(length, fraction, min) {
  const k = limit(Math.round(length * fraction), min, length - min);
  if (k % min <= length % min) return k;
  const left = k - (k % min) + (length % min);
  const right = k - (k % min) + min;
  return k - left < right - k ? left : right;
}

function split(tile, s, isRoot) {
  const { x, y, w, h, seed } = tile;
  const { min, aspect, orientation, variation, alignment } = s;
  // A positive bias cuts the width more often, producing vertical strips.
  // As alignment increases, adjacent regions use the same split axis and
  // midpoint more often, ending in a shared hierarchy of straight lines.
  const jitter = (random(seed + 1) * 2 - 1) * (1 - alignment) * (1 - Math.abs(orientation));
  const preferredRatio = Math.exp(jitter * aspect * 3.4 - orientation * (0.65 + 3.6 * aspect));
  const across = h < 2 * min || (w >= 2 * min && w / h > preferredRatio);
  const fraction = 0.5 + (random(seed + 2) * 2 - 1) * variation * (0.23 + 0.18 * aspect) * (1 - alignment);
  const length = across ? w : h;
  let k = cutPosition(length, fraction, min);
  // Even a two-tile composition needs room to borrow from the opposite
  // side. Reserve the one-third donor limit of the stock matcher.
  if (isRoot && Math.min(k, length - k) < Math.round(length * 0.33)) {
    k = cutPosition(length, 0.5, min);
  }
  const a = mix(seed + 3),
    b = mix(seed + 4);
  return across
    ? [rectangle(x, y, k, h, a), rectangle(x + k, y, w - k, h, b)]
    : [rectangle(x, y, w, k, a), rectangle(x, y + k, w, h - k, b)];
}

// The most useful split wins the next free rectangle. A binary heap keeps
// explicit counts practical even at several thousand tiles per live frame.
function push(heap, t) {
  let i = heap.length;
  while (i) {
    const parent = (i - 1) >> 1;
    if (heap[parent].priority >= t.priority) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = t;
}
function pop(heap) {
  const t = heap[0],
    last = heap.pop();
  if (!heap.length) return t;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let j = 2 * i + 1;
    if (j + 1 < heap.length && heap[j + 1].priority > heap[j].priority) j++;
    if (heap[j].priority <= last.priority) break;
    heap[i] = heap[j];
    i = j;
  }
  heap[i] = last;
  return t;
}

export class Geometry {
  constructor() {
    this.reset();
  }
  reset() {
    this.key = '';
    this.tiles = [];
    this.stock = null;
    this.tree = null;
    this.queue = [];
    this.generation = 0;
  }
  layout(field, settings = {}, seed = 731, live = false) {
    const { width, height } = field;
    const count = number(settings, 'tileCount');
    const size = limit(+(settings.size ?? 50), 0, 100);
    // Ignore source controls, lock state and the superseded size slider.
    // Toggling lock alone must never rebuild the image.
    const key = [width, height, seed, count ? 0 : size, ...controls.map((k) => number(settings, k))].join(
      '/',
    );
    if (key !== this.key) {
      this.reset();
      this.key = key;
      if (isStandardGeometry(settings)) {
        this.stock = new Mosaic(width, height, seed);
      } else {
        this.tree = rectangle(0, 0, width, height, mix(seed));
        this.options = {
          min: limit(Math.round(number(settings, 'minTile')), 1, Math.min(20, width, height)),
          variation: limit(number(settings, 'variation') / 100, 0, 1),
          aspect: limit(number(settings, 'aspect') / 100, 0, 1),
          orientation: limit(number(settings, 'orientation') / 100, -1, 1),
          detail: limit(number(settings, 'detail') / 50, 0, 2),
          alignment: limit(number(settings, 'alignment') / 100, 0, 1),
        };
      }
    }
    if (this.stock) this.stock.field = field;
    if (settings.geometryLock && this.tiles.length) {
      for (const t of this.tiles) field.measure(t);
      return this.tiles;
    }
    const nominal = 1180 * Math.exp((50 - size) * 0.034);
    if (this.stock) {
      this.tiles = this.stock.layout(nominal, live);
      return this.tiles;
    }
    const { min } = this.options;
    const capacity = Math.floor(width / min) * Math.floor(height / min);
    const target = Math.min(capacity, count ? limit(Math.round(count), 2, 4000) : 6000);
    const threshold = count ? 0 : (width * height) / nominal;
    this.generation++;
    this.queue.length = 0;
    this.add(field, this.tree, live);
    for (let n = 1; n < target && this.queue.length; n++) {
      if (n >= 2 && this.queue[0].priority < threshold) break;
      const t = pop(this.queue);
      t.splitAt = this.generation;
      t.children ??= split(t, this.options, t === this.tree);
      this.add(field, t.children[0], live);
      this.add(field, t.children[1], live);
    }
    this.tiles.length = 0;
    this.collect(this.tree);
    return this.tiles;
  }
  add(field, t, live) {
    field.measure(t);
    const { min, variation, detail } = this.options;
    if (Math.max(t.w, t.h) < 2 * min) return;
    // Compare to the last accepted contrast, not to the previous frame.
    // Noise is ignored while gradual changes can eventually force a split.
    if (!live || !Number.isFinite(t.anchor) || Math.abs(t.sigma - t.anchor) > 4) t.anchor = t.sigma;
    const contrast = 0.325 + Math.min(3.6, t.anchor * (0.037 + 0.00055 * t.anchor));
    const gain = Math.pow(contrast, detail);
    const uneven = Math.exp(3.2 * variation * (random(t.seed + 5) - 0.5));
    const retain = live && t.splitAt === this.generation - 1 ? 1.25 : 1;
    t.priority = t.w * t.h * gain * uneven * retain;
    push(this.queue, t);
  }
  collect(t) {
    if (t.splitAt === this.generation) {
      this.collect(t.children[0]);
      this.collect(t.children[1]);
    } else this.tiles.push(t);
  }
}
