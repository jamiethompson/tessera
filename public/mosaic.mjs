/*
 * All coordinates used by the matcher live in the analysis raster. The output
 * renderer maps the resulting rectangles back to the full-resolution frame.
 */
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

function mix(a) {
  a = Math.imul(a ^ (a >>> 16), 0x7feb352d);
  a = Math.imul(a ^ (a >>> 15), 0x846ca68b);
  return (a ^ (a >>> 16)) >>> 0;
}
const unit = (n) => mix(n) / 4294967296;

// A summed-area table for each colour, plus weighted second moments.
// Both patch mean and local contrast are constant-time queries.
export class Field {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.stride = width + 1;
    const len = (width + 1) * (height + 1);
    this.red = new Int32Array(len);
    this.green = new Int32Array(len);
    this.blue = new Int32Array(len);
    this.power = new Float64Array(len);
    this.target = new Int32Array(16);
    this.donor = new Int32Array(16);
  }
  read(rgba) {
    this.rgba = rgba;
    const { width, height, stride, red, green, blue, power } = this;
    for (let y = 0, p = 0; y < height; y++) {
      let rr = 0,
        gg = 0,
        bb = 0,
        qq = 0,
        k = y * stride + 1;
      for (let x = 0; x < width; x++, p += 4, k++) {
        const r = rgba[p],
          g = rgba[p + 1],
          b = rgba[p + 2];
        rr += r;
        gg += g;
        bb += b;
        qq += 0.27 * r * r + 0.53 * g * g + 0.2 * b * b;
        red[k + stride] = red[k] + rr;
        green[k + stride] = green[k] + gg;
        blue[k + stride] = blue[k] + bb;
        power[k + stride] = power[k] + qq;
      }
    }
  }
  measure(t) {
    const l = t.y * this.stride + t.x;
    const h = l + t.h * this.stride;
    const a = 1 / (t.w * t.h);
    const { red, green, blue, power } = this;
    const r = (red[h + t.w] - red[h] - red[l + t.w] + red[l]) * a;
    const g = (green[h + t.w] - green[h] - green[l + t.w] + green[l]) * a;
    const b = (blue[h + t.w] - blue[h] - blue[l + t.w] + blue[l]) * a;
    const e = (power[h + t.w] - power[h] - power[l + t.w] + power[l]) * a;
    t.r = r;
    t.g = g;
    t.b = b;
    t.sigma = Math.sqrt(Math.max(0, e - 0.27 * r * r - 0.53 * g * g - 0.2 * b * b));
  }
}

function tile(x, y, w, h, seed) {
  return {
    x,
    y,
    w,
    h,
    seed,
    children: null,
    open: false,
    r: 0,
    g: 0,
    b: 0,
    sigma: 0,
    threshold: 0.67 + unit(seed + 2) * 0.86,
    sx: -1,
    sy: -1,
    sw: 0,
    sh: 0,
    fit: -1,
    zoom: -1,
    error: 0,
    reference: Infinity,
    layoutVersion: -1,
    splitContrast: 0,
  };
}

// Mix pinwheel subdivisions with unequal binary cuts. All cuts use shared
// integer edges. Every pixel is covered exactly once, even after resizing.
function cut(t) {
  const { x, y, w, h, seed } = t;
  const out = [];
  const append = (x, y, w, h) => out.push(tile(x, y, w, h, mix(seed + 17 + out.length)));
  const u = unit(seed + 7),
    v = unit(seed + 8);
  if (Math.min(w, h) >= 17 && w / h < 2.1 && h / w < 2.1 && unit(seed + 9) < 0.35) {
    const a = Math.round(w * (0.22 + 0.18 * u)),
      b = Math.round(w * (0.6 + 0.18 * v));
    const c = Math.round(h * (0.22 + 0.18 * unit(seed + 10)));
    const d = Math.round(h * (0.6 + 0.18 * unit(seed + 11)));
    if (seed & 1) {
      append(x, y, b, c);
      append(x + b, y, w - b, d);
      append(x + a, y + d, w - a, h - d);
      append(x, y + c, a, h - c);
    } else {
      append(x + a, y, w - a, c);
      append(x + b, y + c, w - b, h - c);
      append(x, y + d, b, h - d);
      append(x, y, a, d);
    }
    append(x + a, y + c, b - a, d - c);
  } else {
    const vertical = h < 4 || (w >= 4 && w / h > Math.exp((u - 0.5) * 2.14));
    const n = vertical ? w : h;
    const k = clamp(Math.round(n * (0.22 + v * 0.56)), 2, n - 2);
    if (vertical) {
      append(x, y, k, h);
      append(x + k, y, w - k, h);
    } else {
      append(x, y, w, k);
      append(x, y + k, w, h - k);
    }
  }
  return out;
}

export class Mosaic {
  constructor(width, height, seed = 731) {
    this.field = new Field(width, height);
    this.leaves = [];
    this.layoutVersion = 0;
    this.reset(seed);
  }
  reset(seed) {
    this.root = tile(0, 0, this.field.width, this.field.height, mix(seed));
    this.leaves.length = 0;
  }
  layout(nominalCount, live) {
    this.leaves.length = 0;
    if (nominalCount !== this.nominalCount || live !== this.live) this.layoutVersion++;
    this.nominalCount = nominalCount;
    this.cellArea = (this.field.width * this.field.height) / nominalCount;
    this.live = live;
    this.visit(this.root);
    return this.leaves;
  }
  visit(t) {
    const f = this.field;
    f.measure(t);
    const area = t.w * t.h;
    // Hysteresis keeps a small change in light from repeatedly splitting
    // and rejoining the same region. Flat walls retain much larger tiles.
    const gain = 0.27 + Math.min(5.4, t.sigma * (0.034 + 0.00062 * t.sigma));
    const known = t.layoutVersion === this.layoutVersion;
    const threshold = this.cellArea * t.threshold * (this.live ? (known && t.open ? 0.78 : 1.17) : 1);
    const large = t.w > f.width * 0.3 || t.h > f.height * 0.3;
    const canSplit = Math.max(t.w, t.h) >= 4;
    const split = canSplit && (large || area * gain > threshold);
    // Anchor the decision to the contrast when this region last changed.
    // Small sensor fluctuations near a boundary cannot change its geometry.
    if (!known || !this.live || (split !== t.open && Math.abs(t.sigma - t.splitContrast) > 4)) {
      if (t.open !== split) t.sx = -1;
      t.open = split;
      t.layoutVersion = this.layoutVersion;
      t.splitContrast = t.sigma;
    }
    if (t.open) {
      if (!t.children) t.children = cut(t);
      for (const child of t.children) this.visit(child);
    } else {
      this.leaves.push(t);
    }
  }
  // Time is deliberately ignored. Older callers still supply it in slot 2.
  match(zoom, _time = 0, fresh = false, budget = 256, fit = 0) {
    fit = clamp(fit, 0, 1);
    const f = this.field,
      leaves = this.leaves;
    for (let i = 0; i < leaves.length; i++) {
      const t = leaves[i];
      const assigned = !fresh && t.sx >= 0 && t.fit === fit && t.zoom === zoom;
      if (assigned && !this.live) continue;
      findCrop(f, t, zoom, budget, assigned, fit);
      t.fit = fit;
      t.zoom = zoom;
    }
    return leaves;
  }
}

// Samples come in opposing pairs. Horizontal, vertical and diagonal
// differences describe the orientation and polarity of an edge. Reuse the
// same offset tables for all candidate positions of a given tile.
const columns = [0, 3, 1, 1, 0, 3, 2, 2, 3, 0, 0, 3, 1, 2, 2, 1];
const rows = [1, 1, 0, 3, 3, 3, 3, 0, 2, 2, 0, 0, 1, 2, 1, 2];

function prepareSamples(f, t, sw, sh) {
  const { w, h, x, y } = t;
  // Match the centred, aspect-preserving trim in paint().
  const scale = Math.min(sw / w, sh / h);
  const u = (sw - scale * w) * 0.5,
    v = (sh - scale * h) * 0.5;
  for (let k = 0; k < 16; k++) {
    const tx = ((columns[k] + 0.5) * w) / 4,
      ty = ((rows[k] + 0.5) * h) / 4;
    f.target[k] = 4 * ((y + Math.floor(ty)) * f.width + x + Math.floor(tx));
    f.donor[k] = 4 * (Math.floor(v + ty * scale) * f.width + Math.floor(u + tx * scale));
  }
}

// Subtract the mean shift before comparing the small colour patterns.
// This keeps a second copy of the colour score out of the structural cost.
// All terms are non-negative, so a losing crop can be abandoned early.
function patternError(f, base, dr, dg, db, limit) {
  const { rgba, target, donor } = f;
  let sum = 0,
    pr = 0,
    pg = 0,
    pb = 0;
  for (let k = 0; k < 16; k++) {
    const p = target[k],
      q = base + donor[k];
    const r = rgba[q] - rgba[p] - dr,
      g = rgba[q + 1] - rgba[p + 1] - dg,
      b = rgba[q + 2] - rgba[p + 2] - db;
    sum += 0.27 * r * r + 0.53 * g * g + 0.2 * b * b;
    if (k & 1) {
      const gr = r - pr,
        gg = g - pg,
        gb = b - pb;
      sum += 0.28 * (0.27 * gr * gr + 0.53 * gg * gg + 0.2 * gb * gb);
      if (sum >= limit) break;
    } else {
      pr = r;
      pg = g;
      pb = b;
    }
  }
  return sum;
}

const neighboursX = [-1, 1, 0, 0, -1, 1, -1, 1];
const neighboursY = [0, 0, -1, 1, -1, -1, 1, 1];

// Search stratified positions across the same frame, including the previous
// donor. A donor may touch the target but may never share any of its area.
function findCrop(f, t, zoom, budget, keep, fit) {
  const { width, height, stride, red, green, blue } = f;
  const { x, y, w, h, r, g, b } = t;
  const seed = mix(t.seed);
  const scale = Math.min((0.74 + 0.58 * unit(seed + 3)) / zoom, (width * 0.33) / w, (height * 0.33) / h);
  const sw = Math.max(1, Math.round(w * scale)),
    sh = Math.max(1, Math.round(h * scale));
  const nx = width - sw + 1,
    ny = height - sh + 1,
    sc = 1 / (sw * sh);
  const shape = fit / (1.55 - 1.16 * fit);
  const detailWeight = shape / 20;
  if (fit) prepareSamples(f, t, sw, sh);
  let anchorX = 0,
    anchorY = 0;
  let best = Infinity,
    bestX = -1,
    bestY = -1,
    chosenError = Infinity;
  const carry = keep && t.sx >= 0 && sw === t.sw && sh === t.sh;
  let u = mix(seed + 1),
    v = mix(seed + 2);
  const end = budget + (fit ? 16 : 0);
  for (let i = carry ? -1 : 0; i <= end; i++) {
    let sx, sy;
    if (i === -1) {
      sx = t.sx;
      sy = t.sy;
    } else if (i < budget) {
      // Two incommensurate steps give even image coverage with few samples.
      u = (u + 3242174889) >>> 0;
      v = (v + 2447445414) >>> 0;
      sx = Math.floor((u * nx) / 4294967296);
      sy = Math.floor((v * ny) / 4294967296);
    } else if (i === budget) {
      if (bestX !== -1) continue;
      sx = x < width / 2 ? width - sw : 0;
      sy = y < height / 2 ? height - sh : 0;
    } else {
      // Refine the closest coarse match locally. This helps align outlines
      // without an exhaustive comparison of every position in the frame.
      const j = (i - budget - 1) & 7;
      if (!j) {
        anchorX = bestX;
        anchorY = bestY;
      }
      const step = i <= budget + 8 ? 2 : 1;
      sx = anchorX + neighboursX[j] * step;
      sy = anchorY + neighboursY[j] * step;
      if (sx < 0 || sx >= nx || sy < 0 || sy >= ny) continue;
    }
    if (sx < x + w && sx + sw > x && sy < y + h && sy + sh > y) continue;
    const a = sy * stride + sx,
      c = a + sh * stride;
    const dg = (green[c + sw] - green[c] - green[a + sw] + green[a]) * sc - g;
    let d = 0.53 * dg * dg;
    if (d > best) continue;
    const dr = (red[c + sw] - red[c] - red[a + sw] + red[a]) * sc - r;
    d += 0.27 * dr * dr;
    if (d > best) continue;
    const db = (blue[c + sw] - blue[c] - blue[a + sw] + blue[a]) * sc - b;
    d += 0.2 * db * db;
    if (fit && d < best) {
      const m = f.power;
      const energy = (m[c + sw] - m[c] - m[a + sw] + m[a]) * sc;
      const rr = r + dr,
        gg = g + dg,
        bb = b + db;
      const contrast = Math.sqrt(Math.max(0, energy - 0.27 * rr * rr - 0.53 * gg * gg - 0.2 * bb * bb));
      const ds = contrast - t.sigma;
      d += shape * 0.28 * ds * ds;
      if (d >= best) continue;
      d += detailWeight * patternError(f, 4 * (sy * width + sx), dr, dg, db, (best - d) / detailWeight);
    }
    if (i === -1) {
      // Only a loss of fit in this target/donor pair can start a search.
      // Use an anchored RMS score so gradual changes accumulate, while
      // lighting shifts common to both areas leave their pairing intact.
      const rms = Math.sqrt(d);
      if (rms <= t.reference + Math.max(10, 0.15 * t.reference)) {
        t.reference = Math.min(t.reference, rms);
        t.error = d;
        return;
      }
      // The incumbent wins ties and marginal improvements. Even a failed
      // search establishes a new baseline, so a static frame stays static.
      best = Math.max(0, rms * 0.92 - 4) ** 2;
      chosenError = d;
      bestX = sx;
      bestY = sy;
    } else if (d < best) {
      chosenError = best = d;
      bestX = sx;
      bestY = sy;
      if (best < 0.09) break;
    }
  }
  t.sx = bestX;
  t.sy = bestY;
  t.sw = sw;
  t.sh = sh;
  t.error = chosenError;
  t.reference = Math.sqrt(chosenError);
}

export function paint(ctx, source, mosaic, seam) {
  const { width, height } = ctx.canvas;
  const f = mosaic.field,
    tiles = mosaic.leaves;
  const dx = width / f.width,
    dy = height / f.height;
  const sx = source.width / f.width,
    sy = source.height / f.height;
  if (seam > 0) {
    ctx.beginPath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(12,12,14,' + seam * 0.005 + ')';
  }
  for (const t of tiles) {
    const x = Math.round(t.x * dx),
      y = Math.round(t.y * dy);
    const w = Math.round((t.x + t.w) * dx) - x,
      h = Math.round((t.y + t.h) * dy) - y;
    if (!w || !h) continue;
    // Trim subpixel rounding to retain the donor's natural aspect ratio.
    const scale = Math.min((t.sw * sx) / w, (t.sh * sy) / h);
    const u = (t.sx + t.sw * 0.5) * sx - scale * w * 0.5;
    const v = (t.sy + t.sh * 0.5) * sy - scale * h * 0.5;
    ctx.drawImage(source, u, v, scale * w, scale * h, x, y, w, h);
    if (seam > 0) {
      ctx.moveTo(x + w, y + 0.5);
      ctx.lineTo(x + 0.5, y + 0.5);
      ctx.lineTo(x + 0.5, y + h);
    }
  }
  if (seam > 0) ctx.stroke();
}
