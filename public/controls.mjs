import { defaults, presets, normalise } from './settings.mjs';

const $ = (id) => document.getElementById(id);
const pct = (n) => n + '%';
const auto = (n) => n || 'Auto';
const relative = (n) => (n === 0 ? 'Balanced' : Math.abs(n) + '% ' + (n > 0 ? 'old' : 'new'));
const angle = (n) => (n === 0 ? 'Mixed' : Math.abs(n) + '% ' + (n > 0 ? 'vertical' : 'horizontal'));
const input = (key, label, min = 0, max = 100, step = 1, format = pct) => ({
  key,
  label,
  min,
  max,
  step,
  format,
});
const toggle = (key, label) => ({ key, label, toggle: true });
const count = (key, label, min, max, placeholder) => ({ key, label, min, max, count: true, placeholder });
const note = (text) => ({ text });
const groups = [
  [
    '',
    [
      count('limit', 'Maximum distinct crops', 2, 4096, 'No limit'),
      input('size', 'Tile size', 0, 100, 1, (n) =>
        n === 50 ? 'Medium' : n < 50 ? 'Finer · ' + n : 'Larger · ' + n,
      ),
      input('fit', 'Visual fit', 0, 100, 1, (n) => (n ? pct(n) : 'Colour only')),
      input('zoom', 'Crop zoom', 50, 250, 5, (n) => (n / 100).toFixed(2) + '×'),
      input('lines', 'Borders'),
    ],
  ],
  [
    'Source selection',
    [
      note(
        'Two crops is the minimum. A tile can never borrow from itself. Clear a count to remove its limit.',
      ),
      count('maxReuse', 'Maximum uses per crop', 1, 4096, 'No limit'),
      input('favourites', 'Favourite crops'),
      input('spacing', 'Repetition spacing', 0, 8, 0.25, (n) => (n ? n + ' tile widths' : 'Off')),
      input('minDistance', 'Minimum separation'),
      input('maxDistance', 'Maximum separation'),
      note('Separation is measured between centres as a percentage of the frame diagonal.'),
      input('minCrop', 'Minimum crop size', 0, 100, 1, (n) => (n ? pct(n) : 'Any')),
      input('maxCrop', 'Maximum crop size', 1, 100, 1, (n) => (n === 100 ? 'Any' : pct(n))),
      note('Crop size uses the side of an equal-area square relative to the short side of the frame.'),
      { area: 'region', label: 'Source region' },
      { area: 'exclude', label: 'Exclusion region' },
    ],
  ],
  [
    'Geometry',
    [
      count('tileCount', 'Rectangle count', 2, 4000, 'Auto'),
      note('A fixed count overrides tile size. Clear it for automatic sizing.'),
      input('variation', 'Size variation'),
      input('aspect', 'Elongation'),
      input('orientation', 'Orientation', -100, 100, 1, angle),
      input('detail', 'Detail sensitivity'),
      input('minTile', 'Minimum tile side', 1, 20, 1, (n) => n + ' px'),
      input('alignment', 'Alignment'),
      input('gap', 'Negative space', 0, 40),
      input('overlap', 'Overlap', 0, 40),
      toggle('geometryLock', 'Lock geometry'),
      note(
        'Minimum side is in analysis pixels. Pins, fixed replacement rates and locked assignments also hold the layout. Changing geometry clears pins.',
      ),
    ],
  ],
  [
    'Matching',
    [
      note('Visual fit controls the strength of texture, edges and contrast.'),
      input('colour', 'Colour accuracy'),
      input('brightness', 'Brightness accuracy'),
      input('texture', 'Texture accuracy'),
      input('continuity', 'Edge continuity'),
      input('contrast', 'Contrast accuracy'),
      input('depth', 'Search depth', 0, 512, 8, auto),
      input('mistakes', 'Deliberate error'),
      toggle('inverse', 'Inverse matching'),
      input('correction', 'Colour correction'),
      note('Search depth sets the number of candidate crops. Deeper searches take longer.'),
    ],
  ],
  [
    'Transformations',
    [
      note('Allow Tessera to try these alternatives when looking for a match. It keeps the best version.'),
      toggle('flipX', 'Horizontal reflection'),
      toggle('flipY', 'Vertical reflection'),
      toggle('rotate90', 'Rotate 90°'),
      toggle('rotate180', 'Rotate 180°'),
      toggle('perspective', 'Perspective distortion'),
      toggle('negative', 'Negative colours'),
      toggle('mono', 'Monochrome'),
      toggle('poster', 'Posterise'),
      toggle('pixel', 'Pixelate'),
      note('These two settings apply to the whole mosaic.'),
      toggle('stretch', 'Stretch crops to fit'),
      toggle('printer', 'Black and white halftone'),
    ],
  ],
  [
    'Time and memory',
    [
      note('These controls respond to the live camera. Still images stay fixed.'),
      input('threshold', 'Replacement threshold', 0, 80, 1, (n) => n + ' levels'),
      count('rate', 'Replacements per second', 1, 1500, 'No limit'),
      {
        key: 'order',
        label: 'Replacement order',
        options: { worst: 'Worst fit first', largest: 'Largest first', motion: 'Most movement first' },
      },
      input('sensitivity', 'Motion sensitivity'),
      input('persistence', 'Persistence'),
      toggle('freezeAssignments', 'Freeze assignments'),
      toggle('freezeCrops', 'Freeze crops'),
      note(
        'Freeze assignments fixes the source coordinates. Freeze crops holds the actual pixels from the moment each crop was chosen.',
      ),
      toggle('memory', 'Crop memory'),
      input('memoryAge', 'Maximum memory age', 1, 180, 1, (n) =>
        n < 60 ? n + ' s' : Math.floor(n / 60) + ' min ' + (n % 60 ? (n % 60) + ' s' : ''),
      ),
      input('preference', 'Historical preference', -100, 100, 1, relative),
      note(
        'A rolling sample of up to 12 past frames stays on this device. Turn memory off to clear the history.',
      ),
      { action: 'flush', label: 'Clear memory' },
    ],
  ],
  [
    'Recursion',
    [
      toggle('self', 'Self-sampling'),
      input('generations', 'Recursion depth', 2, 6, 1, (n) => n + ' passes'),
      input('feedback', 'Feedback strength'),
      input('loss', 'Generational loss'),
      note(
        'Feed the rendered mosaic back through the same crop map. Extra passes and colour effects can slow a live feed.',
      ),
      toggle('inheritance', 'Inherit parent crops'),
      input('contagion', 'Contagion'),
      note(
        'Inheritance favours a parent’s crop after a split. Contagion favours crops already used next door.',
      ),
    ],
  ],
];
const keyName = 'tessera.recipes.v1';
const panel = $('panel');
const slots = new Map();
const icon = (name) => '<svg aria-hidden="true"><use href="#' + name + '"/></svg>';
const node = (tag, cls, txt) => {
  const el = document.createElement(tag);
  el.className = cls || '';
  if (txt !== undefined) el.textContent = txt;
  return el;
};
function button(cls, label, action) {
  const el = node('button', cls, label);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}
function readSaved() {
  try {
    const value = JSON.parse(localStorage.getItem(keyName) || '[]');
    if (Array.isArray(value))
      return value.filter((r) => typeof r?.name === 'string' && r.options && typeof r.options === 'object');
  } catch {}
  return [];
}

export class Controls {
  constructor(s, events) {
    this.s = s;
    this.events = events;
    this.saved = readSaved();
    this.page = 'controls';
    this.sections = [];
    for (const [title, fields] of groups) {
      const host = node(title ? 'details' : 'div', title ? 'category' : 'quick');
      if (title) {
        const summary = node('summary', '', title);
        const marker = node('span', 'badge');
        summary.append(marker);
        host.append(summary);
        this.sections.push({ keys: fields.map((c) => c.key || c.area).filter(Boolean), marker });
        host.addEventListener('toggle', () => {
          if (host.open) {
            for (const d of $('controls').querySelectorAll('details')) if (d !== host) d.open = false;
            requestAnimationFrame(() => {
              $('controls').scrollTop = host.offsetTop - 2;
            });
          }
        });
      }
      const content = node('div', 'fields');
      for (const def of fields) this.control(def, content);
      host.append(content);
      $('controls').append(host);
    }
    for (const tab of document.querySelectorAll('[data-page]'))
      tab.addEventListener('click', () => this.open(tab.dataset.page));
    $('closePanel').onclick = () => events.close();
    $('reset').onclick = () => this.load(defaults, 731, 'Original', false);
    $('presets').onclick = () => {
      if (!panel.hidden && this.page === 'looks') events.close();
      else this.open('looks');
    };
    $('storeForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('presetName').value.trim();
      if (!name) return;
      if (this.saved.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
        events.notice('Choose a different name');
        return;
      }
      const next = [{ name, seed: events.seed(), options: normalise(s) }, ...this.saved];
      if (this.store(next)) {
        $('presetName').value = '';
        events.notice('Saved on this device');
      }
    });
    this.gallery();
    this.savedList();
    for (const [key, name, desc] of [
      ['art', 'Artwork', 'Clean mosaic'],
      ['trace', 'Trace a tile', 'Tap to reveal its source and copies'],
      ['links', 'Connections', 'Lines from source to destination'],
      ['usage', 'Source use', 'Where the crops come from'],
      ['error', 'Match error', 'Where the match is weakest'],
      ['age', 'Tile age', 'How long each crop has stayed'],
    ]) {
      const el = button('viewChoice', '', () => {
        this.set('view', key);
        events.close();
      });
      el.dataset.view = key;
      el.append(node('strong', '', name), node('span', '', desc));
      $('viewChoices').append(el);
    }
    $('pinTiles').onclick = () => {
      this.set('pinMode', !s.pinMode);
      events.close();
    };
    $('release').onclick = () => events.unpin();
    $('exitView').onclick = () => {
      this.set('pinMode', false);
      this.set('view', 'art');
    };
    this.sync();
  }
  store(next) {
    try {
      localStorage.setItem(keyName, JSON.stringify(next));
      this.saved = next;
      this.savedList();
      return true;
    } catch {
      this.events.notice('This browser could not save the preset.');
      return false;
    }
  }
  savedList() {
    const list = $('library');
    list.replaceChildren();
    for (const row of this.saved) {
      const entry = node('div', 'localLook');
      const load = button('', row.name, () => this.load(row.options, row.seed, row.name));
      const del = button('delete', 'Delete', () => {
        if (del.textContent === 'Confirm') this.store(this.saved.filter((r) => r !== row));
        else {
          del.textContent = 'Confirm';
          setTimeout(() => (del.textContent = 'Delete'), 3000);
        }
      });
      del.setAttribute('aria-label', 'Delete ' + row.name);
      entry.append(load, del);
      list.append(entry);
    }
  }
  gallery() {
    presets.forEach(([name, hint, options], i) => {
      const el = button('look', '', () => {
        this.load(options, 731, name);
        if (name === 'One Eye') this.events.draw('region');
        else if (i >= 4 && i <= 6 && !this.events.camera())
          this.events.notice('Start the camera to see this preset in motion');
      });
      const image = node('img');
      image.src = 'looks/' + i + '.webp';
      image.alt = '';
      image.loading = 'lazy';
      el.append(image, node('strong', '', name), node('span', '', hint));
      $('gallery').append(el);
    });
  }
  load(options, seed, name, close = true) {
    Object.assign(this.s, normalise(options));
    this.sync();
    if (close) this.events.close();
    this.events.load(seed, name);
  }
  open(page = 'controls') {
    this.page = page;
    for (const tab of document.querySelectorAll('[data-page]')) {
      const selected = page === tab.dataset.page;
      tab.setAttribute('aria-pressed', String(selected));
      $(tab.dataset.page).hidden = !selected;
    }
    this.events.open();
    this.sync();
  }
  set(k, v) {
    const s = this.s;
    if (s[k] === v) return;
    s[k] = v;
    if (k === 'gap' && v) s.overlap = 0;
    if (k === 'overlap' && v) s.gap = 0;
    if (k === 'minCrop' && v > s.maxCrop) s.maxCrop = v;
    if (k === 'maxCrop' && v < s.minCrop) s.minCrop = v;
    if (k === 'minDistance' && v > s.maxDistance) s.maxDistance = v;
    if (k === 'maxDistance' && v < s.minDistance) s.minDistance = v;
    this.sync();
    this.events.change(k);
  }
  control(d, container) {
    if (d.text) {
      container.append(node('p', 'hint', d.text));
      return;
    }
    if (d.action) {
      container.append(button('secondary', d.label, () => this.events[d.action]()));
      return;
    }
    if (d.area) {
      const row = node('div', 'areaRow');
      const draw = button('secondary', d.label, () => this.events.draw(d.area));
      const clear = button('text', 'Clear', () => this.set(d.area, null));
      row.append(draw, clear);
      container.append(row);
      slots.set(d.area, () => {
        draw.textContent = (this.s[d.area] ? 'Redraw ' : 'Draw ') + d.label.toLowerCase();
        clear.hidden = !this.s[d.area];
      });
      return;
    }
    const k = d.key,
      field = node('div', 'field');
    const lab = node('label', '', d.label);
    lab.htmlFor = k;
    const control = node(d.options ? 'select' : 'input');
    control.id = k;
    if (d.toggle) {
      field.classList.add('switch');
      control.type = 'checkbox';
      control.setAttribute('role', 'switch');
      control.onchange = () => this.set(k, control.checked);
      lab.append(control);
      field.append(lab);
      slots.set(k, () => {
        control.checked = this.s[k];
      });
    } else if (d.options) {
      for (const [v, l] of Object.entries(d.options)) control.add(new Option(l, v));
      control.onchange = () => this.set(k, control.value);
      field.append(lab, control);
      slots.set(k, () => (control.value = this.s[k]));
    } else {
      control.type = 'range';
      const top = node('div', 'row');
      top.append(lab);
      const num = node(d.count ? 'input' : 'output', 'number');
      if (d.count) {
        num.type = 'number';
        num.min = d.min;
        num.max = d.max;
        num.inputMode = 'numeric';
        num.placeholder = d.placeholder;
        num.setAttribute('aria-label', d.label + ' exact value');
        num.onfocus = () => num.select();
        num.onchange = () => {
          const v = num.valueAsNumber;
          this.set(k, v > 0 ? Math.max(d.min, Math.min(d.max, Math.round(v))) : 0);
          num.value = this.s[k] || '';
        };
        num.onkeydown = (e) => {
          if (e.key === 'Enter') num.blur();
        };
        control.min = 0;
        control.max = 1000;
        control.step = 1;
      } else {
        num.setAttribute('for', k);
        control.min = d.min;
        control.max = d.max;
        control.step = d.step;
      }
      control.oninput = () => {
        const v = control.valueAsNumber;
        this.set(k, d.count ? (v < 1000 ? Math.round(d.min * Math.pow(d.max / d.min, v / 999)) : 0) : v);
      };
      top.append(num);
      field.append(top, control);
      slots.set(k, () => {
        const n = this.s[k];
        const str = d.count ? String(n || d.placeholder) : String(d.format(n));
        if (d.count) {
          control.value = n ? Math.round((999 * Math.log(n / d.min)) / Math.log(d.max / d.min)) : 1000;
          if (document.activeElement !== num) num.value = n || '';
        } else {
          num.textContent = str;
          control.value = n;
        }
        control.setAttribute('aria-valuetext', str);
        const span = Number(control.max) - Number(control.min);
        control.style.setProperty(
          '--pct',
          (100 * (control.valueAsNumber - Number(control.min))) / span + '%',
        );
        const disabled =
          (k === 'size' && !!this.s.tileCount) ||
          (['memoryAge', 'preference'].includes(k) && !this.s.memory) ||
          (['generations', 'feedback', 'loss'].includes(k) && !this.s.self);
        control.disabled = disabled;
        field.classList.toggle('inactive', disabled);
      });
    }
    container.append(field);
  }
  sync() {
    for (const update of slots.values()) update();
    for (const { keys, marker } of this.sections) {
      const n = keys.filter((k) => this.s[k] !== defaults[k]).length;
      marker.textContent = n ? String(n) : '';
      marker.hidden = !n;
    }
    for (const el of document.querySelectorAll('[data-view]'))
      el.setAttribute('aria-pressed', String(el.dataset.view === this.s.view));
    $('pinTiles').textContent = this.s.pinMode ? 'Finish pinning' : 'Pin individual tiles';
    $('exitView').hidden = this.s.view === 'art' && !this.s.pinMode;
  }
  stats(engine) {
    const n = engine.leaves.length,
      c = engine.crops?.size || 0;
    const fmt = (num) => num.toLocaleString('en-GB');
    $('counts').textContent = fmt(n) + ' tiles · ' + fmt(c) + (c === 1 ? ' crop' : ' crops');
    const notes = [];
    if (engine.empty) notes.push(fmt(engine.empty) + ' unfilled. Loosen the source limits.');
    if (this.s.tileCount && n !== this.s.tileCount) notes.push('Count limited by minimum tile size.');
    $('warning').hidden = !notes.length;
    $('warning').textContent = notes.join(' ');
    $('release').disabled = !engine.pins.size;
    $('release').textContent = 'Unpin all (' + engine.pins.size + ')';
    $('historyCount').textContent = engine.archive.frames.length + ' frames in memory';
  }
}
