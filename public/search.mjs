// Coordinates refer to the analysis raster. The same positions serve the
// high-resolution renderer and the memory store, including frozen patches.
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const unit = (n) => (n >>> 0) / 4294967296;
function mix(n) {
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}
const inside = (x, y, w, h, a) => x < a.r && x + w > a.l && y < a.b && y + h > a.t;
function bounds(area, W, H, exclude = false) {
  if (!area) return exclude ? null : { l: 0, t: 0, r: W, b: H };
  // Round inwards for source selections and outwards for exclusions.
  const low = exclude ? Math.floor : Math.ceil,
    high = exclude ? Math.ceil : Math.floor;
  const eps = exclude ? 1e-8 : -1e-8;
  return {
    l: clamp(low(area.x * W + eps), 0, W),
    t: clamp(low(area.y * H + eps), 0, H),
    r: clamp(high((area.x + area.w) * W - eps), 0, W),
    b: clamp(high((area.y + area.h) * H - eps), 0, H),
  };
}

// These four overlapping strips are exactly the spaces in which a rectangular
// crop can avoid a rectangle. Keeping whole strips avoids artificial seams.
function subtract(out, box, block) {
  const { l, t, r, b } = box;
  if (!block || !inside(l, t, r - l, b - t, block)) {
    out.push(box);
    return;
  }
  if (block.l > l) out.push({ l, t, r: block.l, b });
  if (block.r < r) out.push({ l: block.r, t, r, b });
  if (block.t > t) out.push({ l, t, r, b: block.t });
  if (block.b < b) out.push({ l, t: block.b, r, b });
}

function fittingSize(width, height, wantedW, wantedH, minArea, maxArea) {
  if (width <= 0 || height <= 0 || width * height < minArea || maxArea < minArea) return null;
  const s = Math.min(1, width / wantedW, height / wantedH, Math.sqrt(maxArea / (wantedW * wantedH)));
  let w = clamp(Math.round(wantedW * s), 1, width),
    h = clamp(Math.round(wantedH * s), 1, height);
  if (w * h >= minArea && w * h <= maxArea) return [w, h];
  // Close or equal min/max values can leave very few valid integer pairs.
  const ideal = Math.sqrt((clamp(wantedW * wantedH, minArea, maxArea) * wantedW) / wantedH);
  const lo = Math.max(1, Math.ceil(minArea / height)),
    hi = Math.min(width, maxArea);
  const centre = clamp(Math.round(ideal), lo, hi);
  for (let n = 0; n <= 2 * (hi - lo); n++) {
    w = centre + (n & 1 ? (n + 1) / 2 : -n / 2);
    if (w < lo || w > hi) continue;
    const h0 = Math.ceil(minArea / w),
      h1 = Math.min(height, Math.floor(maxArea / w));
    if (h1 >= h0) return [w, clamp(Math.round(wantedH), h0, h1)];
  }
  return null;
}

// When distances are restricted, sample a union of intervals on each row of
// the legal annulus. Even thin rings and tiny valid corners remain reachable.
function ranges(box, sw, sh, tile, minD, maxD) {
  const x0 = box.l,
    x1 = box.r - sw,
    y0 = box.t,
    y1 = box.b - sh;
  const cx = tile.x + (tile.w - sw) / 2,
    cy = tile.y + (tile.h - sh) / 2;
  const rows = [];
  let total = 0;
  function add(y, l, r) {
    if (r < l) return;
    total += r - l + 1;
    rows.push({ y, l, r, total });
  }
  for (let y = y0; y <= y1; y++) {
    const d = (y - cy) ** 2;
    if (d > maxD) continue;
    const radius = Math.sqrt(maxD - d);
    const l = Math.max(x0, Math.ceil(cx - radius)),
      r = Math.min(x1, Math.floor(cx + radius));
    if (d >= minD) add(y, l, r);
    else {
      const hole = Math.sqrt(minD - d);
      add(y, l, Math.min(r, Math.floor(cx - hole)));
      add(y, Math.max(l, Math.ceil(cx + hole)), r);
    }
  }
  return { rows, total };
}

// A 4×4 descriptor also samples the actual outside edges. Opposing samples
// compare gradient orientation, which the mean colour alone cannot capture.
const points = [0.001, 0.3751, 0.6249, 0.999];
const ix = [0, 3, 1, 1, 0, 3, 2, 2, 3, 0, 0, 3, 1, 2, 2, 1];
const iy = [1, 1, 0, 3, 3, 3, 3, 0, 2, 2, 0, 0, 1, 2, 1, 2];
const poster = (v) => Math.round(v / 51) * 51;
const sum = (channel, i, j, w) => channel[j + w] - channel[j] - channel[i + w] + channel[i];

function variants(flags, entries) {
  const result = [0];
  for (const [key, bit] of entries) {
    if (!flags[key]) continue;
    for (let i = result.length - 1; i >= 0; i--) result.push(result[i] | bit);
  }
  return result;
}

// Inverse mapping from a point in the destination to a crop. Rotations are
// clockwise in 90° steps, then flips in the destination axes.
function coordinates(mask) {
  const uv = new Float32Array(32);
  for (let i = 0; i < 16; i++) {
    let x = points[ix[i]],
      y = points[iy[i]];
    if (mask & 128) {
      x = (Math.floor(4 * x) + 0.5) / 4;
      y = (Math.floor(4 * y) + 0.5) / 4;
    }
    if (mask & 256) {
      x = 0.5 + (x - 0.5) / (1 + 0.35 * y);
      y = (1.35 * y) / (1 + 0.35 * y);
    }
    if (mask & 1) x = 1 - x;
    if (mask & 2) y = 1 - y;
    switch ((mask >> 2) & 3) {
      case 1:
        uv[2 * i] = y;
        uv[2 * i + 1] = 1 - x;
        break;
      case 2:
        uv[2 * i] = 1 - x;
        uv[2 * i + 1] = 1 - y;
        break;
      case 3:
        uv[2 * i] = 1 - y;
        uv[2 * i + 1] = x;
        break;
      default:
        uv[2 * i] = x;
        uv[2 * i + 1] = y;
    }
  }
  return uv;
}
const uvMaps = [];
function uvFor(mask) {
  const key = mask & 399;
  return (uvMaps[key] ||= coordinates(key));
}

export class Search {
  constructor(field, settings = {}) {
    const W = field.width,
      H = field.height,
      short = Math.min(W, H);
    this.field = field;
    this.settings = settings;
    this.box = bounds(settings.region, W, H);
    this.excluded = bounds(settings.exclude, W, H, true);
    this.spaces = [];
    subtract(this.spaces, this.box, this.excluded);
    this.minArea = Math.max(1, Math.ceil((((settings.minCrop ?? 0) * short) / 100) ** 2 - 1e-8));
    this.maxArea =
      (settings.maxCrop ?? 100) >= 100
        ? W * H
        : Math.floor((((settings.maxCrop ?? 100) * short) / 100) ** 2 + 1e-8);
    const diag = W * W + H * H;
    this.near = Math.max(0, ((settings.minDistance ?? 0) / 100) ** 2 * diag - 1e-8);
    this.far = ((settings.maxDistance ?? 100) / 100) ** 2 * diag + 1e-8;
    this.distance = this.near > 0 || this.far < diag;
    this.zoom = (settings.zoom ?? 100) / 100;
    this.stretch = !!settings.stretch;
    this.inverse = !!settings.inverse;
    this.chroma = (settings.colour ?? 80) / 80;
    this.luma = (settings.brightness ?? 50) / 50;
    const fit = clamp((settings.fit ?? 80) / 100, 0, 1);
    const strength = fit / (1.55 - 1.16 * fit);
    this.texture = (strength * (settings.texture ?? 50)) / 1000;
    this.edges = (strength * 0.28 * (settings.continuity ?? 50)) / 1000;
    this.contrast = (strength * 0.28 * (settings.contrast ?? 50)) / 50;
    this.targets = new Int32Array(16);
    this.colours = variants(settings, [
      ['negative', 16],
      ['mono', 32],
      ['poster', 64],
    ]);
    const transforms = variants(settings, [
      ['flipX', 1],
      ['flipY', 2],
      ['rotate90', 4],
      ['rotate180', 8],
    ]);
    const distinct = new Set();
    this.turns = settings.rotate90 && !this.stretch ? [0, 4] : [0];
    this.transforms = transforms.filter((mask) => {
      // Remove identical symmetries, e.g. two reflections and a half-turn.
      const signature = uvFor(mask).slice(0, 6).join();
      if (distinct.has(signature)) return false;
      distinct.add(signature);
      return true;
    });
    this.warps = variants(settings, [
      ['pixel', 128],
      ['perspective', 256],
    ]);
    this.maps = [];
  }

  allowed(tile, crop) {
    if (!crop) return false;
    const { sx, sy, sw, sh } = crop,
      box = this.box;
    if (
      !Number.isInteger(sx) ||
      !Number.isInteger(sy) ||
      !Number.isInteger(sw) ||
      !Number.isInteger(sh) ||
      sw < 1 ||
      sh < 1 ||
      sx < box.l ||
      sy < box.t ||
      sx + sw > box.r ||
      sy + sh > box.b
    )
      return false;
    if (sw * sh < this.minArea || sw * sh > this.maxArea) return false;
    if (sx < tile.x + tile.w && sy < tile.y + tile.h && sx + sw > tile.x && sy + sh > tile.y) return false;
    if (this.excluded && inside(sx, sy, sw, sh, this.excluded)) return false;
    if (this.distance) {
      const d = (sx - tile.x + (sw - tile.w) / 2) ** 2 + (sy - tile.y + (sh - tile.h) / 2) ** 2;
      if (d < this.near || d > this.far) return false;
    }
    return true;
  }

  prepare(tile) {
    const block = { l: tile.x, t: tile.y, r: tile.x + tile.w, b: tile.y + tile.h };
    const spaces = [];
    for (const box of this.spaces) subtract(spaces, box, block);
    const seed = mix(tile.seed);
    const scale = (0.74 + 0.58 * unit(mix(seed + 3))) / this.zoom;
    const list = [];
    let total = 0;
    const make = (w, h) => {
      for (const space of spaces) {
        const width = space.r - space.l,
          height = space.b - space.t;
        const size = fittingSize(width, height, w, h, this.minArea, this.maxArea);
        if (!size) continue;
        const [sw, sh] = size,
          nx = width - sw + 1,
          ny = height - sh + 1;
        const region = this.distance ? ranges(space, sw, sh, tile, this.near, this.far) : null;
        const weight = region ? region.total : nx * ny;
        if (weight === 0) continue;
        total += weight;
        list.push({ x: space.l, y: space.t, nx, ny, sw, sh, rows: region?.rows, total, weight });
      }
    };
    make(tile.w * scale, tile.h * scale);
    if (!total && this.distance) make(1, 1);
    this.plan = { tile, seed, mx: mix(seed + 1), my: mix(seed + 2), list, total };
  }

  generate(tile, index) {
    if (this.plan?.tile !== tile) this.prepare(tile);
    const { list, mx, my, total } = this.plan;
    if (!total) return null;
    const pick = unit(mx + Math.imul(index + 1, 3242174889)) * total;
    let p = list[0];
    for (let i = 1; pick >= p.total && i < list.length; i++) p = list[i];
    const k = pick - p.total + p.weight;
    if (p.rows) {
      let l = 0,
        r = p.rows.length - 1;
      while (l < r) {
        const mid = (l + r) >> 1;
        if (p.rows[mid].total <= k) l = mid + 1;
        else r = mid;
      }
      const row = p.rows[l];
      return { sx: row.r + 1 + Math.floor(k - row.total), sy: row.y, sw: p.sw, sh: p.sh };
    }
    return {
      sx: p.x + Math.floor(k / p.ny),
      sy: p.y + Math.floor(unit(my + Math.imul(index + 1, 2447445414)) * p.ny),
      sw: p.sw,
      sh: p.sh,
    };
  }

  meanError(tile, crop) {
    const f = crop.patch || crop.field || this.field;
    const w = crop.patch ? f.width : crop.sw,
      h = crop.patch ? f.height : crop.sh;
    const i = crop.patch ? 0 : f.stride * crop.sy + crop.sx,
      j = i + f.stride * h;
    const a = 1 / (w * h);
    const r = sum(f.red, i, j, w) * a - tile.r;
    const g = sum(f.green, i, j, w) * a - tile.g;
    const b = sum(f.blue, i, j, w) * a - tile.b;
    return 0.27 * r * r + 0.53 * g * g + 0.2 * b * b;
  }

  // Lower is always better. Infinity means ineligible or already beaten.
  score(tile, crop, transform = 0, limit = Infinity) {
    if (!this.allowed(tile, crop)) return Infinity;
    return this.evaluate(tile, crop, transform, limit);
  }

  evaluate(t, c, mask, limit, coarse = false) {
    const f = c.patch || c.field || this.field;
    let sx = c.patch ? 0 : c.sx,
      sy = c.patch ? 0 : c.sy;
    let sw = c.patch ? f.width : c.sw,
      sh = c.patch ? f.height : c.sh;
    if (!this.stretch) {
      // Match the centre crop that actually fills the destination after rotation.
      const ratio = mask & 4 ? t.h / t.w : t.w / t.h;
      if (sw > sh * ratio) {
        const w = Math.max(1, Math.round(sh * ratio));
        sx += (sw - w) >> 1;
        sw = w;
      } else {
        const h = Math.max(1, Math.round(sw / ratio));
        sy += (sh - h) >> 1;
        sh = h;
      }
    }
    const i = sy * f.stride + sx,
      j = i + sh * f.stride,
      sc = 1 / (sw * sh);
    const R = sum(f.red, i, j, sw) * sc,
      G = sum(f.green, i, j, sw) * sc,
      B = sum(f.blue, i, j, sw) * sc;
    let r = R,
      g = G,
      b = B;
    if (mask & 16) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }
    if (mask & 32) r = g = b = 0.27 * r + 0.53 * g + 0.2 * b;
    if (mask & 64) {
      r = poster(r);
      g = poster(g);
      b = poster(b);
    }
    const dr = r - t.r,
      dg = g - t.g,
      db = b - t.b;
    const dy = 0.27 * dr + 0.53 * dg + 0.2 * db;
    const rgb = 0.27 * dr * dr + 0.53 * dg * dg + 0.2 * db * db;
    let d = this.luma * dy * dy + this.chroma * Math.max(0, rgb - dy * dy);
    const cutoff = this.inverse ? Infinity : limit;
    if (d >= cutoff) return Infinity;
    if (this.contrast) {
      const variance = sum(f.power, i, j, sw) * sc - 0.27 * R * R - 0.53 * G * G - 0.2 * B * B;
      const ds = Math.sqrt(Math.max(0, variance)) - t.sigma;
      d += this.contrast * ds * ds;
      if (d >= cutoff) return Infinity;
    }
    if (!coarse && (this.texture || this.edges)) {
      if (this.last !== t) {
        this.last = t;
        const W = this.field.width;
        for (let k = 0; k < 16; k++) {
          this.targets[k] =
            4 * ((t.y + Math.floor(points[iy[k]] * t.h)) * W + t.x + Math.floor(points[ix[k]] * t.w));
        }
      }
      // Candidate dimensions often recur for the whole search. Cache their
      // spatial offsets, independent of the crop origin and colour operation.
      const key = mask & 399;
      let map = this.maps[key];
      if (!map) map = this.maps[key] = { offset: new Int32Array(16) };
      if (map.w !== sw || map.h !== sh || map.stride !== f.width) {
        const uv = uvFor(key);
        for (let k = 0; k < 16; k++)
          map.offset[k] = 4 * (Math.floor(uv[2 * k] * sw) + f.width * Math.floor(uv[2 * k + 1] * sh));
        map.w = sw;
        map.h = sh;
        map.stride = f.width;
      }
      const source = f.rgba,
        target = this.field.rgba,
        base = 4 * (sy * f.width + sx);
      let pr = 0,
        pg = 0,
        pb = 0;
      for (let k = 0; k < 16; k++) {
        const a = this.targets[k],
          b0 = base + map.offset[k];
        let rr = source[b0],
          gg = source[b0 + 1],
          bb = source[b0 + 2];
        if (mask & 16) {
          rr = 255 - rr;
          gg = 255 - gg;
          bb = 255 - bb;
        }
        if (mask & 32) rr = gg = bb = 0.27 * rr + 0.53 * gg + 0.2 * bb;
        if (mask & 64) {
          rr = poster(rr);
          gg = poster(gg);
          bb = poster(bb);
        }
        const cr = rr - target[a] - dr,
          cg = gg - target[a + 1] - dg,
          cb = bb - target[a + 2] - db;
        d += this.texture * (0.27 * cr * cr + 0.53 * cg * cg + 0.2 * cb * cb);
        if (k & 1) {
          // Match opposing boundary gradients, so an edge leaving a tile
          // still points the same way as the original edge at that boundary.
          const er = cr - pr,
            eg = cg - pg,
            eb = cb - pb;
          d += this.edges * (0.27 * er * er + 0.53 * eg * eg + 0.2 * eb * eb);
          if (d >= cutoff) return Infinity;
        } else {
          pr = cr;
          pg = cg;
          pb = cb;
        }
      }
    }
    // A monotone reciprocal keeps inverse scores on a similar scale to
    // normal squared colour error without assuming a maximum error.
    return this.inverse ? 65025 / (1 + d / 4096) : d;
  }

  best(tile, crop, limit = Infinity) {
    if (limit <= 0 || !this.allowed(tile, crop)) return null;
    const { transforms, colours, warps } = this;
    let error = limit,
      transform = -1;
    const n = transforms.length * colours.length * warps.length;
    if (n === 1) {
      error = this.evaluate(tile, crop, 0, limit);
      return error < limit ? { error, transform: 0 } : null;
    }
    // Evaluate all combinations for small sets. For large sets, search
    // colour, orientation and distortion in stages instead of testing up
    // to 256 near-duplicates per candidate on the camera thread.
    if (n <= 16) {
      for (let i = 0; i < colours.length; i++)
        for (let j = 0; j < transforms.length; j++)
          for (let k = 0; k < warps.length; k++) {
            const mask = colours[i] | transforms[j] | warps[k];
            const value = this.evaluate(tile, crop, mask, error);
            if (value < error) {
              error = value;
              transform = mask;
            }
            if (error === 0) return { error, transform };
          }
    } else {
      // Score cheap lower bounds before comparing any pixels. A quarter
      // turn can reveal a different centre strip, so consider both means.
      let colour = 0,
        minimum = Infinity;
      for (const turn of this.turns) {
        for (let k = 0; k < colours.length; k++) {
          const mask = colours[k] | turn;
          const value = this.evaluate(tile, crop, mask, Math.min(error, minimum), true);
          if (value < minimum) {
            minimum = value;
            colour = colours[k];
          }
        }
      }
      if (!this.inverse && minimum >= error) return null;
      let orient = colour;
      for (let k = 0; k < transforms.length; k++) {
        const mask = colour | transforms[k];
        const value = this.evaluate(tile, crop, mask, error);
        if (value < error) {
          error = value;
          transform = orient = mask;
        }
      }
      for (let k = 1; k < warps.length; k++) {
        const mask = orient | warps[k];
        const value = this.evaluate(tile, crop, mask, error);
        if (value < error) {
          error = value;
          transform = mask;
        }
      }
    }
    return transform < 0 ? null : { error, transform };
  }
}
