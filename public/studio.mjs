import { Field, paint } from './mosaic.mjs';
import { Geometry } from './geometry.mjs';
import { Search } from './search.mjs';
import { defaults, matchingKeys, transformKeys } from './settings.mjs';
import { Archive, capture, Feedback } from './memory.mjs';

function fraction(seed) {
  seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
  seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
}
const key = (c) => ((c.sx * 512 + c.sy) * 512 + c.sw) * 512 + c.sh;
const regionKey = (t) => ((t.x * 512 + t.y) * 512 + t.w) * 512 + t.h;
const centre = (t, W) => Math.floor(t.y + t.h / 2) * W + Math.floor(t.x + t.w / 2);
const sq = (x) => x * x;
const sampleDiff = (a, b) =>
  0.27 * sq(a.r - b.r) + 0.53 * sq(a.g - b.g) + 0.2 * sq(a.b - b.b) + 0.28 * sq(a.sigma - b.sigma);

// A cap refers to actual source windows. A rotation, tint or second use
// of the same window does not buy another source slot.
function identify(c) {
  if (c.id === undefined) c.id = c.frame ? c.frame + '@' + key(c) : key(c);
  return c;
}
function representative(c, field) {
  const f = c.patch || c.field || field;
  const r = c.patch ? { x: 0, y: 0, w: f.width, h: f.height } : { x: c.sx, y: c.sy, w: c.sw, h: c.sh };
  f.measure(r);
  c.r = r.r;
  c.g = r.g;
  c.b = r.b;
  c.sigma = r.sigma;
  c.yValue = 0.27 * r.r + 0.53 * r.g + 0.2 * r.b;
  return c;
}
function setTile(t, c, transform, error, now) {
  if (t.crop?.id !== c?.id || t.transform !== transform || t.since == null) t.since = now;
  t.crop = c;
  t.transform = transform;
  t.error = error;
  t.base = Math.sqrt(error);
  t.lastR = t.r;
  t.lastG = t.g;
  t.lastB = t.b;
  t.lastS = t.sigma;
}
function writeOwners(tiles, grid, W) {
  grid.fill(null);
  for (const t of tiles) {
    for (let y = t.y; y < t.y + t.h; y++) grid.fill(t, y * W + t.x, y * W + t.x + t.w);
  }
}
function neighbours(t, grid, W, H) {
  const x = t.x + (t.w >> 1),
    y = t.y + (t.h >> 1);
  return [
    t.x ? grid[y * W + t.x - 1] : null,
    t.x + t.w < W ? grid[y * W + t.x + t.w] : null,
    t.y ? grid[(t.y - 1) * W + x] : null,
    t.y + t.h < H ? grid[(t.y + t.h) * W + x] : null,
  ];
}

function unrestricted(s) {
  return (
    !s.region && !s.exclude && !s.minCrop && s.maxCrop === 100 && !s.minDistance && s.maxDistance === 100
  );
}

// One source window per host rectangle means each destination rules out
// at most one member of the palette, even when there are only two tiles.
function hostedCrop(t, index, s, make) {
  const c = s.memory ? make(t, index) : {};
  if (!c) return null;
  const scale = Math.min(1, ((0.6 + 0.4 * fraction(t.seed + 9)) * 100) / s.zoom);
  c.sw = Math.max(1, Math.round(t.w * scale));
  c.sh = Math.max(1, Math.round(t.h * scale));
  c.sx = t.x + Math.floor((t.w - c.sw + 1) * fraction(t.seed + 10));
  c.sy = t.y + Math.floor((t.h - c.sh + 1) * fraction(t.seed + 11));
  c.host = regionKey(t);
  delete c.id;
  return identify(c);
}

// Pick a diverse, reproducible palette. The first pair is spread spatially
// so a tile covering one source can still borrow from the other.
function palette(search, tiles, s, start, make) {
  const result = new Map(start);
  const limit = Math.min(s.limit, tiles.length),
    list = [],
    seen = new Set(result.keys());
  const hosts = unrestricted(s);
  const reserved = new Set([...result.values()].map((c) => c.host));
  const n = Math.min(hosts ? tiles.length : Infinity, Math.max(220, Math.min(9000, limit * 5)));
  if (result.size >= limit) return [...result.values()];
  for (let i = 0; i < n; i++) {
    const u = fraction(i + 219);
    const t = tiles[Math.floor((hosts ? (i + u) / n : u) * tiles.length)];
    if (hosts && reserved.has(regionKey(t))) continue;
    const c = hosts ? hostedCrop(t, i + 2, s, make) : make(t, i + 2);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    c.nearest = Infinity;
    list.push(representative(c, search.field));
  }
  if (!list.length) return [...result.values()];
  const update = (c) => {
    if (c.r == null) representative(c, search.field);
    for (const candidate of list) candidate.nearest = Math.min(candidate.nearest, sampleDiff(c, candidate));
  };
  for (const c of result.values()) update(c);
  if (!result.size) {
    const dark = list.reduce((a, b) => (a.yValue < b.yValue ? a : b));
    result.set(dark.id, dark);
    update(dark);
  }
  const { width: W, height: H } = search.field;
  const first = result.values().next().value;
  const blocked = tiles.filter((t) => !search.allowed(t, first));
  // Farthest-point sampling for the core colours. Sample the long tail
  // uniformly to keep large banks inexpensive.
  while (result.size < Math.min(limit, 64) && result.size < seen.size) {
    let best = null,
      high = -Infinity;
    for (const c of list) {
      if (result.has(c.id)) continue;
      let score = c.nearest;
      if (result.size === 1) {
        score += 2200 * (sq((c.sx - first.sx) / W) + sq((c.sy - first.sy) / H));
        if (blocked.some((t) => !search.allowed(t, c))) score -= 1e6;
      }
      if (score > high) {
        high = score;
        best = c;
      }
    }
    if (!best) break;
    result.set(best.id, best);
    update(best);
  }
  for (const c of list) {
    if (result.size >= limit) break;
    result.set(c.id, c);
  }
  return [...result.values()];
}

export class Studio {
  constructor(width, height) {
    this.field = new Field(width, height);
    this.geometry = new Geometry();
    this.archive = new Archive();
    this.feedback = new Feedback();
    this.owners = new Array(width * height);
    this.reset();
  }
  reset() {
    this.geometry.reset();
    this.archive.clear();
    this.feedback.reset();
    this.leaves = [];
    this.bank = [];
    this.pins = new Set();
    this.crops = new Map();
    this.captured = [];
    this.changes = [];
    this.generation = 0;
    this.advanced = false;
    this.owners.fill(null);
  }
  pin(tile) {
    if (!tile?.crop) return;
    tile.pinned = !tile.pinned;
    if (tile.pinned) this.pins.add(tile);
    else this.pins.delete(tile);
  }
  unpinAll() {
    for (const t of this.pins) t.pinned = false;
    this.pins.clear();
  }
  at(x, y) {
    const f = this.field;
    return (
      this.owners[
        Math.min(f.height - 1, Math.floor(y * f.height)) * f.width +
          Math.min(f.width - 1, Math.floor(x * f.width))
      ] || null
    );
  }
  render(renderer, ctx, source, s, live) {
    if (this.quick && !s.self && !s.gap && !s.overlap && !s.correction && !s.printer)
      paint(ctx, source, { field: this.field, leaves: this.leaves }, s.lines);
    else this.feedback.draw(renderer, ctx, source, this.field, this.leaves, s, live);
  }
  frame(source, s, seed, live, now, force = false, budget = 248, camera = live) {
    const f = this.field,
      W = f.width,
      H = f.height;
    const shape = this.pins.size || s.freezeAssignments || s.rate ? { ...s, geometryLock: true } : s;
    const tiles = this.geometry.layout(f, shape, seed, camera);
    if (this.pins.size) for (const pin of this.pins) if (!tiles.includes(pin)) this.pins.delete(pin);
    this.generation++;
    if (!s.memory) this.archive.clear();
    if (force) {
      this.bank = [];
      this.feedback.reset();
      this.changes.length = 0;
    }
    const canUseStock =
      this.geometry.stock && !this.pins.size && matchingKeys.every((k) => s[k] === defaults[k]);
    this.quick = !!canUseStock && (!this.advanced || force);
    if (this.quick) {
      this.geometry.stock.match(s.zoom / 100, 0, force, budget, s.fit / 100);
      const crops = new Map();
      for (const t of tiles) {
        const id = key(t);
        let c = crops.get(id);
        if (!c) {
          c = { id, sx: t.sx, sy: t.sy, sw: t.sw, sh: t.sh };
          crops.set(id, c);
        }
        setTile(t, c, 0, t.error, now);
        t.generation = this.generation;
      }
      this.crops = crops;
      this.advanced = false;
    } else {
      this.assign(tiles, source, s, live, now, force, budget);
      this.advanced = true;
    }
    // Geometry keeps both halves of a split for possible reuse. Only
    // visible tiles may retain historical or frozen image data.
    for (const t of this.captured)
      if (t.generation !== this.generation) {
        t.crop = null;
        t.inherit = null;
      }
    this.captured.length = 0;
    if (s.memory || s.freezeCrops)
      for (const t of tiles) {
        if (t.crop?.snapshot) this.captured.push(t);
      }
    this.leaves = tiles;
    writeOwners(tiles, this.owners, W);
    this.empty = 0;
    for (const t of tiles) if (!t.crop) this.empty++;
    if (live && s.memory) this.archive.advance(f, source, s, now);
    return tiles;
  }
  assign(tiles, source, s, live, now, force, budget) {
    const f = this.field,
      W = f.width,
      H = f.height,
      search = new Search(f, s);
    const used = new Map(),
      pending = [],
      due = [];
    const spacing = s.spacing * Math.sqrt((W * H) / tiles.length);
    const spacingSq = spacing * spacing;
    const users = new Map();
    const recent = this.changes;
    while (recent.length && now - recent[0] >= 1000) recent.shift();
    const transformed = transformKeys.some((k) => k !== 'stretch' && s[k]);
    const probes = s.depth || (live ? Math.max(48, Math.round(budget * 0.55)) : 240);
    const maxTests = transformed && !s.depth ? Math.min(probes, live ? 28 : 64) : probes;
    const expire = (c) => c.frame && (!s.memory || now - c.time > s.memoryAge * 1000);
    const legal = (t, c) => {
      if (!search.allowed(t, c)) return false;
      const others = users.get(c.id);
      if (!others) return true;
      if (s.maxReuse && others.length >= s.maxReuse) return false;
      if (spacing) {
        const x = t.x + t.w / 2,
          y = t.y + t.h / 2;
        for (const a of others) if (sq(x - a.x - a.w / 2) + sq(y - a.y - a.h / 2) < spacingSq) return false;
      }
      return true;
    };
    const claim = (t, c) => {
      if (!users.has(c.id)) {
        users.set(c.id, []);
        used.set(c.id, c);
        if ((s.freezeCrops || c.frame) && source && !c.snapshot)
          capture(c, source, f, Math.min(tiles.length, s.limit || Infinity));
        if (!s.freezeCrops && !c.frame && c.snapshot) {
          delete c.snapshot;
          delete c.patch;
        }
      }
      users.get(c.id).push(t);
      t.crop = used.get(c.id);
      t.generation = this.generation;
    };
    const release = (t) => {
      const c = t.crop,
        list = users.get(c.id);
      list.splice(list.indexOf(t), 1);
      if (!list.length) {
        users.delete(c.id);
        used.delete(c.id);
      }
    };
    const make = (t, i) => {
      const c = search.generate(t, i);
      if (!c) return null;
      if (s.memory) {
        const old = this.archive.pick(s, fraction(t.seed + Math.imul(101, i + 11)), now);
        if (old) Object.assign(c, old);
      }
      return identify(c);
    };
    // Pins are allocated first, so an early unpinned tile cannot take their
    // last allowed use. Explicit constraints always outrank a conflicting pin.
    const ordered = this.pins.size
      ? [...tiles].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
      : tiles;
    for (const t of ordered) {
      const c = t.crop,
        prior = t.generation === this.generation - 1;
      if (!prior && s.inheritance) {
        const parent = this.owners[centre(t, W)];
        t.inherit = parent && parent !== t && parent.w >= t.w && parent.h >= t.h ? parent.crop : null;
      } else t.inherit = null;
      if (
        !c ||
        !prior ||
        (force && !t.pinned) ||
        expire(c) ||
        !legal(t, c) ||
        (s.limit && used.size >= s.limit && !used.has(c.id))
      ) {
        if (t.pinned) {
          this.pins.delete(t);
          t.pinned = false;
        }
        t.crop = null;
        pending.push(t);
        continue;
      }
      claim(t, c);
      if (!live) continue;
      const error = search.score(t, t.crop, t.transform || 0);
      if (t.pinned || s.freezeAssignments) {
        t.error = error;
        continue;
      }
      const rms = Math.sqrt(error);
      const movement = Math.sqrt(
        0.27 * sq(t.r - t.lastR) +
          0.53 * sq(t.g - t.lastG) +
          0.2 * sq(t.b - t.lastB) +
          0.25 * sq(t.sigma - t.lastS),
      );
      t.error = error;
      t.base = Math.min(t.base, rms);
      const change = rms - t.base;
      const tolerance = Math.max(s.threshold, 0.15 * t.base) * (1.5 - s.sensitivity / 100);
      if (change > tolerance + 0.0001) {
        t.motion = Math.max(change, movement);
        due.push(t);
      }
    }
    if (s.limit) {
      this.bank = this.bank.filter((c) => used.has(c.id) || (!expire(c) && !c.snapshot));
      if (
        !this.bank.length ||
        (this.bank.length < Math.min(s.limit, tiles.length) && (force || pending.length || due.length))
      ) {
        const fixed = new Map(used);
        for (const c of this.bank) if (fixed.size < s.limit) fixed.set(c.id, c);
        this.bank = palette(search, tiles, s, fixed, make);
      }
    } else this.bank = [];
    const favourites = [];
    if (s.favourites && !s.limit) {
      for (const c of used.values()) {
        favourites.push(c);
        if (favourites.length === 8) break;
      }
    }
    const accents = s.favourites / 100,
      spread = s.contagion / 100;
    const radius = 1.8 * Math.sqrt((W * H) / tiles.length);
    const occupied = spread ? new Map() : null;
    const remember = (t) => {
      if (!spread) return;
      const x = Math.floor((t.x + t.w / 2) / radius),
        y = Math.floor((t.y + t.h / 2) / radius);
      occupied.set(x + y * 1024, t.crop);
    };
    const sample = (t, previous) => {
      let pick = null,
        err = Infinity,
        transform = 0,
        best = Infinity;
      const deliberate = s.mistakes && fraction(t.seed + 237) < s.mistakes / 100;
      const nearby = [];
      if (spread) {
        for (const a of neighbours(t, this.owners, W, H)) if (a?.crop && a !== t) nearby.push(a.crop);
        const cell = Math.floor((t.x + t.w / 2) / radius) + Math.floor((t.y + t.h / 2) / radius) * 1024;
        for (const k of [cell, cell - 1, cell - 1024, cell + 1, cell + 1024])
          if (occupied.has(k)) nearby.push(occupied.get(k));
      }
      const test = (candidate, bonus = 0) => {
        if (!candidate) return;
        const c = used.get(candidate.id) || candidate;
        if (!legal(t, c)) return;
        if (s.limit && !used.has(c.id) && used.size >= s.limit) return;
        const count = users.get(c.id)?.length || 0;
        const history = s.memory ? (c.frame ? (now - c.time) / (s.memoryAge * 1000) : 0) : 0;
        const fav = accents ? accents * Math.min(1, Math.log2(1 + count) / 5) : 0;
        const weight = Math.min(0.97, bonus + fav);
        const timeBias = (s.preference / 100) * history;
        const multiplier = (1 - weight * 0.9) * (1 - 0.65 * timeBias);
        const offset = weight * 1700 + timeBias * 950;
        const bound = deliberate ? Infinity : (best + offset) / multiplier;
        if (bound <= 0) return;
        const r = search.best(t, c, bound);
        if (!r) return;
        const value = deliberate ? -r.error : r.error * multiplier - offset;
        if (value < best) {
          best = value;
          pick = c;
          err = r.error;
          transform = r.transform;
        }
      };
      const available = (c) => !s.limit || this.bank.some((b) => b.id === c.id);
      if (t.inherit && available(t.inherit) && !expire(t.inherit)) test(t.inherit, 0.94);
      for (const c of nearby) if (available(c) && !expire(c)) test(c, spread);
      for (const c of favourites) test(c);
      if (s.limit) {
        const n = this.bank.length;
        // Rotate the starting crop when the palette is very large.
        const start = n > maxTests ? Math.floor(fraction(t.seed + 999) * n) : 0;
        for (let k = 0; k < n && (k < maxTests || !pick); k++) test(this.bank[(start + k) % n]);
        // A legal representative may still be missing when a very narrow
        // selection covers the first few windows. Fill a free slot only.
        if (!pick && used.size < s.limit) {
          for (let k = 0; k < 16 && !pick; k++) test(make(t, k));
          if (pick && !this.bank.some((c) => c.id === pick.id)) {
            const index = this.bank.findIndex((c) => !used.has(c.id));
            if (index >= 0) this.bank[index] = pick;
            else if (this.bank.length < s.limit) this.bank.push(pick);
          }
        }
      } else {
        for (let k = 0; k < maxTests; k++) {
          const c = make(t, k);
          if (!c) break;
          test(c);
          if (best < 0.02 && !deliberate && !s.preference && !accents) break;
        }
      }
      if (previous) {
        const tolerance = Math.max(
          0,
          Math.sqrt(t.error) * (1 - s.persistence * 0.0016) - s.persistence * 0.08,
        );
        const recaptured = pick && previous.snapshot && !pick.snapshot && previous.id === pick.id;
        if (
          !pick ||
          (!deliberate && err >= tolerance * tolerance) ||
          (!recaptured && previous.id === pick.id && transform === t.transform)
        ) {
          t.base = Math.sqrt(t.error);
          claim(t, previous);
          return false;
        }
        if (recaptured) t.since = now;
      }
      if (!pick) {
        t.crop = null;
        t.error = Infinity;
        t.generation = this.generation;
        return false;
      }
      setTile(t, pick, transform, err, now);
      claim(t, pick);
      remember(t);
      if (accents && !s.limit && favourites.length < 8 && !favourites.includes(t.crop))
        favourites.push(t.crop);
      return true;
    };
    const place = (waiting) => {
      if (s.limit && s.maxReuse && waiting.length) {
        // Place the restricted hosts before flexible tiles can use up their
        // alternatives. A stable sort retains the layout order within groups.
        const hosts = new Set(this.bank.map((c) => c.host));
        waiting.sort((a, b) => Number(hosts.has(regionKey(b))) - Number(hosts.has(regionKey(a))));
      }
      for (const t of waiting) {
        if (sample(t, null) || !s.limit || !s.maxReuse || s.spacing || !unrestricted(s)) continue;
        // A final host can be left with only its own crop free. Move one
        // flexible assignment into that slot, keeping pins and hard rules.
        const spare = this.bank.filter((c) => (users.get(c.id)?.length || 0) < s.maxReuse);
        if (!spare.length) continue;
        let swap = null,
          penalty = Infinity;
        for (const [id, others] of users) {
          const old = used.get(id);
          const fit = search.best(t, old);
          if (!fit) continue;
          for (const other of others) {
            if (other.pinned || other === t) continue;
            for (const c of spare) {
              if ((used.size >= s.limit && !used.has(c.id)) || !legal(other, c)) continue;
              const alt = search.best(other, c);
              const loss = alt && fit.error + alt.error - other.error;
              if (alt && loss < penalty) {
                penalty = loss;
                swap = { other, old, c, alt, fit };
              }
            }
          }
        }
        if (!swap) continue;
        const { other, old, c, alt, fit } = swap;
        release(other);
        setTile(other, c, alt.transform, alt.error, now);
        claim(other, c);
        setTile(t, old, fit.transform, fit.error, now);
        claim(t, old);
      }
    };
    place(pending);
    // A live split or merge can put both donors inside one destination,
    // or leave a large donor covering more tiles than the others can serve.
    // Rebuild only if an actual hole remains, retaining unaffected hosts.
    if (
      s.limit >= 2 &&
      !s.spacing &&
      unrestricted(s) &&
      !this.pins.size &&
      (!s.maxReuse || s.limit * s.maxReuse >= tiles.length) &&
      pending.some((t) => !t.crop)
    ) {
      const hosts = new Set(tiles.map(regionKey)),
        keep = new Map(),
        waiting = [];
      for (const c of used.values()) if (hosts.delete(c.host)) keep.set(c.id, c);
      this.bank = palette(search, tiles, s, keep, make);
      for (const t of tiles) {
        if (t.crop && keep.has(t.crop.id)) continue;
        if (t.crop) release(t);
        waiting.push(t);
      }
      place(waiting);
    }
    if (due.length) {
      // Replacing a frozen image at the same coordinates still counts as a
      // replacement. For a shared patch we can only refresh it in place if
      // every user needs a change, improves, and fits the rolling budget.
      if (s.freezeCrops && source) {
        const needs = new Set(due);
        const seen = new Set();
        for (const t of due) {
          const c = t.crop;
          if (!c?.snapshot || c.frame || seen.has(c)) continue;
          seen.add(c);
          const group = users.get(c.id);
          if (s.rate && recent.length + group.length > s.rate) continue;
          const fresh = { sx: c.sx, sy: c.sy, sw: c.sw, sh: c.sh };
          if (
            !group.every(
              (a) =>
                needs.has(a) &&
                search.score(a, fresh, a.transform) <
                  sq(Math.max(0, Math.sqrt(a.error) * (1 - s.persistence * 0.0016) - s.persistence * 0.08)),
            )
          )
            continue;
          delete c.snapshot;
          delete c.patch;
          capture(c, source, f, Math.min(tiles.length, s.limit || Infinity));
          for (const a of group) {
            setTile(a, c, a.transform, search.score(a, c, a.transform), now);
            a.since = now;
            needs.delete(a);
            if (s.rate) recent.push(now);
          }
        }
        due.length = 0;
        for (const t of needs) due.push(t);
      }
      if (s.rate)
        due.sort((a, b) =>
          s.order === 'largest'
            ? b.w * b.h - a.w * a.h
            : s.order === 'motion'
              ? b.motion - a.motion
              : b.error - a.error,
        );
      for (const t of due) {
        if (s.rate && recent.length >= s.rate) break;
        const old = t.crop;
        release(t);
        if (sample(t, old) && s.rate) recent.push(now);
      }
    }
    for (const t of tiles) t.inherit = null;
    this.crops = used;
  }
}
