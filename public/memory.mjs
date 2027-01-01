import { Field } from './mosaic.mjs';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

// A fixed number of sampled frames keeps the cost bounded even for a long
// memory. The first few seconds fill with fine samples, then spread out.
export class Archive {
  constructor() {
    this.frames = [];
    this.next = 0;
    this.serial = 0;
  }
  clear() {
    this.frames.length = 0;
    this.next = 0;
  }
  advance(field, source, s, now) {
    if (!s.memory) {
      if (this.frames.length) this.clear();
      return;
    }
    const length = s.memoryAge * 1000;
    while (this.frames.length && now - this.frames[0].time > length) this.frames.shift();
    if (!this.frames.length) this.next = 0;
    if (now < this.next) return;
    const ratio = Math.min(1, 480 / Math.max(source.width, source.height));
    const image = canvas(source.width * ratio, source.height * ratio);
    image.getContext('2d').drawImage(source, 0, 0, image.width, image.height);
    const copy = new Field(field.width, field.height);
    copy.read(field.rgba.slice());
    this.frames.push({ field: copy, image, time: now, frame: ++this.serial });
    this.next = now + Math.min(650, Math.max(90, length / 22));
    if (this.frames.length > 12) {
      // Discard the most redundant interior frame. Keep the oldest and newest.
      let ix = 1,
        span = Infinity;
      for (let i = 1; i < this.frames.length - 1; i++) {
        const interval = this.frames[i + 1].time - this.frames[i - 1].time;
        if (interval < span) {
          span = interval;
          ix = i;
        }
      }
      this.frames.splice(ix, 1);
    }
  }
  pick(s, random, now) {
    if (!s.memory || !this.frames.length) return null;
    const chance = 0.49 + s.preference * 0.0046;
    if (random >= chance) return null;
    const u = random / chance;
    const idx = Math.floor(Math.pow(u, Math.pow(6, s.preference / 100)) * this.frames.length);
    const chosen = this.frames[idx];
    return chosen && now - chosen.time <= s.memoryAge * 1000 && now > chosen.time ? chosen : null;
  }
}

// Copy only the winning patch. Never retain a whole camera frame through
// each individual tile after it has fallen out of the archive.
export function capture(crop, source, field, slots = 1) {
  if (crop.snapshot) return;
  const f = crop.field || field,
    image = crop.image || source;
  const { sx, sy, sw, sh } = crop;
  const dx = image.width / f.width,
    dy = image.height / f.height;
  // Share a pixel budget among the active sources. Otherwise thousands
  // of large frozen crops could each allocate a near-full camera frame.
  const ratio = (w, h, area) => Math.min(1, 512 / Math.max(w, h), Math.sqrt(area / (w * h * slots)));
  const scale = ratio(sw * dx, sh * dy, 4500000);
  const snapshot = canvas(sw * dx * scale, sh * dy * scale);
  snapshot
    .getContext('2d')
    .drawImage(image, sx * dx, sy * dy, sw * dx, sh * dy, 0, 0, snapshot.width, snapshot.height);
  const step = ratio(sw, sh, 490000);
  const w = Math.max(1, Math.round(sw * step)),
    h = Math.max(1, Math.round(sh * step));
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = 4 * ((sy + Math.floor(((row + 0.5) * sh) / h)) * f.width + sx);
    if (w === sw) pixels.set(f.rgba.subarray(start, start + 4 * w), row * w * 4);
    else
      for (let x = 0; x < w; x++) {
        const i = start + 4 * Math.floor(((x + 0.5) * sw) / w);
        pixels.set(f.rgba.subarray(i, i + 4), (row * w + x) * 4);
      }
  }
  crop.patch = new Field(w, h);
  crop.patch.read(pixels);
  crop.snapshot = snapshot;
  delete crop.field;
  delete crop.image;
}

export class Feedback {
  reset() {
    this.buffer = null;
    this.mix = null;
    this.small = null;
    this.previous = null;
  }
  draw(renderer, ctx, source, field, tiles, s, live) {
    if (!s.self || !s.feedback) {
      if (this.mix) this.reset();
      renderer.draw(ctx, source, field, tiles, s);
      return;
    }
    const { width: w, height: h } = source;
    if (!this.mix || this.mix.width !== w || this.mix.height !== h) {
      this.reset();
      this.mix = canvas(w, h);
      this.buffer = canvas(w, h);
    }
    const base = this.mix.getContext('2d'),
      level = s.feedback / 100;
    const scale = Math.max(0.04, 1 - s.loss * 0.0096);
    const lw = Math.round(w * scale),
      lh = Math.round(h * scale);
    if (s.loss && (!this.small || this.small.width !== lw || this.small.height !== lh))
      this.small = canvas(lw, lh);
    let older = live ? this.previous : null;
    for (let i = 0; i < s.generations; i++) {
      let input = source;
      if (older) {
        base.drawImage(source, 0, 0);
        base.globalAlpha = level;
        if (s.loss) {
          this.small.getContext('2d').drawImage(older, 0, 0, lw, lh);
          base.imageSmoothingEnabled = false;
          base.drawImage(this.small, 0, 0, w, h);
        } else base.drawImage(older, 0, 0);
        base.globalAlpha = 1;
        input = this.mix;
      }
      const target = i === s.generations - 1 ? ctx : this.buffer.getContext('2d');
      renderer.draw(target, input, field, tiles, s);
      older = target.canvas;
    }
    if (live) this.previous = ctx.canvas;
  }
}
