// Geometric transforms run in source-to-destination order. Quarter turns use
// exact integer matrices, avoiding hairline seams at fractional pixel ratios.
const FLIP_X = 1,
  FLIP_Y = 2,
  QUARTER = 4,
  HALF = 8;
const NEGATIVE = 16,
  MONO = 32,
  POSTER = 64,
  PIXEL = 128,
  PERSPECTIVE = 256;
const WARP = PIXEL | PERSPECTIVE,
  EFFECTS = NEGATIVE | MONO | POSTER | WARP;
const COS = [1, 0, -1, 0],
  SIN = [0, 1, 0, -1];
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const ink = '#101113',
  aqua = '#65fff3',
  amber = '#ffdd77';
const sat = (x) => Math.max(0, Math.min(x, 1));
const cropOf = (t) => (t.crop === undefined && t.sx >= 0 ? t : t.crop);

// Nodes in the live image, old frames and frozen snapshots all share crop
// coordinates in the analysis raster. Snapshots contain just the cut-out.
function blit(ctx, source, f, t, x, y, w, h, settings) {
  const c = cropOf(t),
    mask = t.transform | 0;
  if (!c || !c.sw || !c.sh) {
    ctx.fillStyle = settings.printer ? 'black' : ink;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const image = c.snapshot || c.image || source;
  const dx = image.width / (c.field?.width || f.width),
    dy = image.height / (c.field?.height || f.height);
  let sx = c.snapshot ? 0 : c.sx * dx,
    sy = c.snapshot ? 0 : c.sy * dy;
  let sw = c.snapshot ? image.width : c.sw * dx,
    sh = c.snapshot ? image.height : c.sh * dy;
  const turn = (mask & QUARTER ? 1 : 0) + (mask & HALF ? 2 : 0);
  const tw = turn & 1 ? h : w,
    th = turn & 1 ? w : h;
  const scale = Math.min(sw / tw, sh / th);
  const clip = !settings.stretch && settings.limit > 0;
  // Preserve a palette entry as one exact source rectangle across differently
  // shaped tiles. Each destination acts as a window onto the scaled copy.
  if (clip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
  } else if (!settings.stretch) {
    sx += (sw - scale * tw) * 0.5;
    sy += (sh - scale * th) * 0.5;
    sw = scale * tw;
    sh = scale * th;
  }
  if (mask & 15 || clip) {
    const fx = mask & FLIP_X ? -1 : 1,
      fy = mask & FLIP_Y ? -1 : 1;
    ctx.setTransform(
      fx * COS[turn],
      fy * SIN[turn],
      -fx * SIN[turn],
      fy * COS[turn],
      x + w * 0.5,
      y + h * 0.5,
    );
    const dw = clip ? sw / scale : tw,
      dh = clip ? sh / scale : th;
    ctx.drawImage(image, sx, sy, sw, sh, -dw * 0.5, -dh * 0.5, dw, dh);
    if (clip) ctx.restore();
    else ctx.resetTransform();
  } else {
    ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
  }
}

function tint(ctx, t, x, y, w, h, amount) {
  if (!cropOf(t)) return;
  // Retain the donor's surface detail even at maximum correction.
  ctx.globalAlpha = 0.78 * amount;
  ctx.fillStyle = 'rgb(' + Math.round(t.r) + ',' + Math.round(t.g) + ',' + Math.round(t.b) + ')';
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
}

// Colour operations share one read/write of a tightly packed image. For a
// warp read from a preserved copy so no tile can sample its own output.
function processTile(data, original, stride, x, y, w, h, mask, print) {
  const pixel = mask & PIXEL,
    perspective = mask & PERSPECTIVE;
  for (let j = 0; j < h; j++) {
    let v = (j + 0.5) / h;
    if (pixel) v = (Math.floor(v * 4) + 0.5) * 0.25;
    const scale = perspective ? 1 / (1 + 0.35 * v) : 1;
    const row = perspective ? 1.35 * v * scale : v;
    const sy = y + Math.min(h - 1, Math.floor(row * h));
    let p = 4 * ((y + j) * stride + x);
    for (let i = 0; i < w; i++, p += 4) {
      let r, g, b;
      if (pixel || perspective) {
        let u = (i + 0.5) / w;
        if (pixel) u = (Math.floor(u * 4) + 0.5) * 0.25;
        const sx = x + Math.min(w - 1, Math.floor((0.5 + (u - 0.5) * scale) * w));
        const q = 4 * (sy * stride + sx);
        r = original[q];
        g = original[q + 1];
        b = original[q + 2];
      } else {
        r = data[p];
        g = data[p + 1];
        b = data[p + 2];
      }
      if (mask & NEGATIVE) {
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
      }
      if (mask & MONO) r = g = b = 0.27 * r + 0.53 * g + 0.2 * b;
      if (mask & POSTER) {
        r = Math.round(r / 51) * 51;
        g = Math.round(g / 51) * 51;
        b = Math.round(b / 51) * 51;
      }
      if (print) {
        const threshold = 81 + DITHER[((y + j) & 3) * 4 + ((x + i) & 3)] * 5;
        r = g = b = 0.27 * r + 0.53 * g + 0.2 * b >= threshold ? 255 : 0;
      }
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
    }
  }
}

function createLayer(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  return layer;
}

// Smoothly interpolate a short palette and prebuild its CSS strings for the
// tile heatmaps. The same colours are used on the source-coverage map.
const colours = [
  [35, 24, 91],
  [25, 86, 159],
  [0, 182, 166],
  [255, 196, 65],
  [255, 57, 28],
];
const ramp = Array.from({ length: 256 }, (_, i) => {
  const p = (i * (colours.length - 1)) / 255,
    k = Math.min(Math.floor(p), colours.length - 2);
  const rgb = colours[k].map((c, j) => Math.round(c + (colours[k + 1][j] - c) * (p - k)));
  return { rgb, css: 'rgb(' + rgb.join(',') + ')' };
});

export class Renderer {
  constructor(makeLayer = createLayer) {
    this.makeLayer = makeLayer;
    this.reset();
  }
  reset() {
    this.stage = null;
    this.warpCopy = null;
    this.heat = null;
  }
  // Keep the main canvas GPU-friendly. Only special effects need a CPU
  // surface and neither snapshots nor historical inputs are ever changed.
  prepare(width, height) {
    if (!this.stage || this.stage.canvas.width !== width || this.stage.canvas.height !== height) {
      this.stage = this.makeLayer(width, height).getContext('2d', { alpha: false, willReadFrequently: true });
      this.warpCopy = null;
    }
    return this.stage;
  }
  draw(ctx, source, field, tiles, settings) {
    const { width, height } = ctx.canvas;
    if (!width || !height) return;
    const dx = width / field.width,
      dy = height / field.height;
    const inset = ((settings.gap || 0) - (settings.overlap || 0)) * 0.005;
    const lines = settings.lines ?? 18,
      colour = sat((settings.correction || 0) / 100);
    const print = Boolean(settings.printer);
    let flags = 0;
    for (const t of tiles) flags |= t.transform;
    const effects = print || flags & EFFECTS;
    const out = effects ? this.prepare(width, height) : ctx;
    ctx.save();
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    if (inset > 0 || !tiles.length) {
      ctx.fillStyle = print ? 'black' : ink;
      ctx.fillRect(0, 0, width, height);
    }
    // In the usual case each destination is drawn directly. For effects use
    // disjoint rectangles first, then composite any negative space or overlap.
    for (const t of tiles) {
      const x = Math.round(t.x * dx),
        y = Math.round(t.y * dy);
      const w = Math.round((t.x + t.w) * dx) - x,
        h = Math.round((t.y + t.h) * dy) - y;
      if (!w || !h) continue;
      const mx = effects ? 0 : Math.round(w * inset),
        my = effects ? 0 : Math.round(h * inset);
      blit(out, source, field, t, x + mx, y + my, w - 2 * mx, h - 2 * my, settings);
      if (colour && (!effects || print)) tint(out, t, x + mx, y + my, w - 2 * mx, h - 2 * my, colour);
    }
    if (effects) {
      const frame = out.getImageData(0, 0, width, height);
      if (flags & WARP) {
        if (!this.warpCopy) this.warpCopy = new Uint8ClampedArray(frame.data.length);
        this.warpCopy.set(frame.data);
      }
      for (const t of tiles) {
        if (!print && !(t.transform & EFFECTS)) continue;
        const x = Math.round(t.x * dx),
          y = Math.round(t.y * dy);
        const w = Math.round((t.x + t.w) * dx) - x,
          h = Math.round((t.y + t.h) * dy) - y;
        if (!w || !h || !cropOf(t)) continue;
        processTile(frame.data, this.warpCopy, width, x, y, w, h, t.transform | 0, print);
      }
      out.putImageData(frame, 0, 0);
      if (!inset) ctx.drawImage(out.canvas, 0, 0);
      if (inset || (colour && !print)) {
        for (const t of tiles) {
          const x = Math.round(t.x * dx),
            y = Math.round(t.y * dy);
          const w = Math.round((t.x + t.w) * dx) - x,
            h = Math.round((t.y + t.h) * dy) - y;
          if (!w || !h) continue;
          const mx = Math.round(w * inset),
            my = Math.round(h * inset);
          if (inset) ctx.drawImage(out.canvas, x, y, w, h, x + mx, y + my, w - 2 * mx, h - 2 * my);
          if (colour && !print) tint(ctx, t, x + mx, y + my, w - 2 * mx, h - 2 * my, colour);
        }
      }
    }
    if (lines > 0) {
      ctx.beginPath();
      ctx.lineWidth = 1;
      ctx.strokeStyle = print ? 'black' : 'rgba(12,12,14,' + lines * 0.005 + ')';
      for (const t of tiles) {
        const x = Math.round(t.x * dx),
          y = Math.round(t.y * dy);
        const w = Math.round((t.x + t.w) * dx) - x,
          h = Math.round((t.y + t.h) * dy) - y;
        if (!w || !h) continue;
        const mx = Math.round(w * inset),
          my = Math.round(h * inset);
        if (inset) ctx.rect(x + mx + 0.5, y + my + 0.5, w - 2 * mx - 1, h - 2 * my - 1);
        else {
          ctx.moveTo(x + w, y + 0.5);
          ctx.lineTo(x + 0.5, y + 0.5);
          ctx.lineTo(x + 0.5, y + h);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  // Four corner updates per crop accumulate an exact count of the source
  // rectangles that cover every part of the frame. Work at analysis resolution.
  usage(ctx, field, tiles) {
    const { width: w, height: h } = field;
    if (!this.heat || this.heat.layer.width !== w || this.heat.layer.height !== h) {
      const layer = this.makeLayer(w, h),
        g = layer.getContext('2d');
      this.heat = { layer, g, frame: g.createImageData(w, h), counts: new Int32Array((w + 1) * (h + 1)) };
    }
    const { layer, g, frame, counts } = this.heat,
      stride = w + 1;
    counts.fill(0);
    for (const t of tiles) {
      const c = cropOf(t);
      if (!c) continue;
      const sx = w / (c.field?.width || w),
        sy = h / (c.field?.height || h);
      const l = Math.round(c.sx * sx),
        r = Math.round((c.sx + c.sw) * sx);
      const top = Math.round(c.sy * sy) * stride,
        bottom = Math.round((c.sy + c.sh) * sy) * stride;
      counts[top + l]++;
      counts[top + r]--;
      counts[bottom + l]--;
      counts[bottom + r]++;
    }
    let peak = 1;
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let j = y * stride; j < y * stride + w; j++) {
        row += counts[j];
        counts[j] = row + (y ? counts[j - stride] : 0);
        if (counts[j] > peak) peak = counts[j];
      }
    }
    const scale = 255 / Math.log1p(peak),
      data = frame.data;
    for (let y = 0, p = 0; y < h; y++)
      for (let x = 0; x < w; x++, p += 4) {
        const n = counts[y * stride + x];
        const rgb = ramp[Math.round(Math.log1p(n) * scale)].rgb;
        data[p] = rgb[0];
        data[p + 1] = rgb[1];
        data[p + 2] = rgb[2];
        data[p + 3] = n ? 205 : 144;
      }
    g.putImageData(frame, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(layer, 0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  overlay(ctx, field, tiles, settings, selected, nowMs = performance.now()) {
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    const view = settings.view || 'art',
      pins = settings.pinMode || view === 'trace';
    if (!field || !tiles.length || (view === 'art' && !pins)) return;
    const dx = width / field.width,
      dy = height / field.height;
    const px = Math.max(1, width / (ctx.canvas.clientWidth || width));
    ctx.save();
    ctx.resetTransform();
    if (view === 'usage') this.usage(ctx, field, tiles);
    if (view === 'error' || view === 'age') {
      ctx.globalAlpha = 0.72;
      for (const t of tiles) {
        const n =
          view === 'error'
            ? 1 - Math.exp(-Math.sqrt(Math.max(0, t.error || 0)) / 26)
            : Math.log1p(Math.max(0, nowMs - (t.since ?? nowMs)) / 1000) / Math.log(121);
        const x = Math.round(t.x * dx),
          y = Math.round(t.y * dy);
        ctx.fillStyle = cropOf(t) ? ramp[Math.round(sat(n) * 255)].css : '#111';
        ctx.fillRect(x, y, Math.round((t.x + t.w) * dx) - x, Math.round((t.y + t.h) * dy) - y);
      }
      ctx.globalAlpha = 1;
    }
    if (view === 'links') {
      ctx.fillStyle = 'rgba(7,10,21,.58)';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = 'rgba(255,242,198,.24)';
      ctx.lineWidth = 0.65 * px;
      ctx.beginPath();
      for (const t of tiles) {
        const c = cropOf(t);
        if (!c) continue;
        const sx = width / (c.field?.width || field.width),
          sy = height / (c.field?.height || field.height);
        ctx.moveTo((t.x + t.w * 0.5) * dx, (t.y + t.h * 0.5) * dy);
        ctx.lineTo((c.sx + c.sw * 0.5) * sx, (c.sy + c.sh * 0.5) * sy);
      }
      ctx.stroke();
    }
    if (selected && (view === 'trace' || view === 'links')) {
      const donor = cropOf(selected);
      const x = selected.x * dx,
        y = selected.y * dy,
        w = selected.w * dx,
        h = selected.h * dy;
      if (view === 'trace') {
        ctx.fillStyle = 'rgba(6,9,14,.59)';
        ctx.fillRect(0, 0, width, height);
        ctx.strokeStyle = amber;
        ctx.lineWidth = 1.35 * px;
        ctx.beginPath();
        for (const t of tiles) {
          const c = cropOf(t);
          if (t !== selected && (!donor || !c || !(c === donor || (donor.id != null && donor.id === c.id))))
            continue;
          ctx.clearRect(t.x * dx, t.y * dy, t.w * dx, t.h * dy);
          ctx.rect(t.x * dx, t.y * dy, t.w * dx, t.h * dy);
        }
        ctx.stroke();
      }
      if (donor) {
        const sx = width / (donor.field?.width || field.width),
          sy = height / (donor.field?.height || field.height);
        const u = donor.sx * sx,
          v = donor.sy * sy,
          a = donor.sw * sx,
          b = donor.sh * sy;
        ctx.fillStyle = 'rgba(101,255,243,.18)';
        ctx.fillRect(u, v, a, b);
        ctx.beginPath();
        ctx.moveTo(x + w * 0.5, y + h * 0.5);
        ctx.lineTo(u + a * 0.5, v + b * 0.5);
        ctx.strokeStyle = '#101218';
        ctx.lineWidth = 3 * px;
        ctx.stroke();
        ctx.setLineDash([5 * px, 3 * px]);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.4 * px;
        ctx.stroke();
        ctx.setLineDash([]);
        outline(ctx, u, v, a, b, px, aqua);
      }
      outline(ctx, x, y, w, h, px, '#fff');
    }
    if (pins) {
      ctx.beginPath();
      for (const t of tiles) {
        if (!t.pinned) continue;
        const r = Math.min(4 * px, t.w * dx * 0.36, t.h * dy * 0.36);
        const x = t.x * dx + Math.min(8 * px, t.w * dx * 0.5),
          y = t.y * dy + Math.min(8 * px, t.h * dy * 0.5);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = amber;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5 * px;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function outline(ctx, x, y, w, h, px, colour) {
  ctx.lineWidth = 4 * px;
  ctx.strokeStyle = ink;
  ctx.strokeRect(x, y, w, h);
  ctx.lineWidth = 2.25 * px;
  ctx.strokeStyle = colour;
  ctx.strokeRect(x, y, w, h);
}
