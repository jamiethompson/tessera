// Zero is the automatic or unrestricted value for count controls.
export const defaults = Object.freeze({
  limit: 0,
  size: 50,
  fit: 80,
  zoom: 100,
  lines: 18,
  maxReuse: 0,
  favourites: 0,
  minDistance: 0,
  maxDistance: 100,
  region: null,
  exclude: null,
  minCrop: 0,
  maxCrop: 100,
  spacing: 0,
  tileCount: 0,
  variation: 50,
  aspect: 35,
  orientation: 0,
  detail: 50,
  minTile: 2,
  alignment: 0,
  gap: 0,
  overlap: 0,
  geometryLock: false,
  colour: 80,
  brightness: 50,
  texture: 50,
  continuity: 50,
  contrast: 50,
  depth: 0,
  mistakes: 0,
  inverse: false,
  correction: 0,
  flipX: false,
  flipY: false,
  rotate90: false,
  rotate180: false,
  stretch: false,
  perspective: false,
  negative: false,
  mono: false,
  poster: false,
  pixel: false,
  printer: false,
  threshold: 10,
  rate: 0,
  memory: false,
  memoryAge: 30,
  freezeCrops: false,
  freezeAssignments: false,
  sensitivity: 50,
  preference: 0,
  persistence: 50,
  order: 'worst',
  self: false,
  generations: 2,
  loss: 0,
  feedback: 65,
  inheritance: false,
  contagion: 0,
  view: 'art',
  pinMode: false,
});
export const presets = [
  ['Original', 'Adaptive tiles, natural colours.', {}],
  ['Eight Pieces', 'Just eight crops for the whole image.', { limit: 8, stretch: true, fit: 65, lines: 30 }],
  [
    'Venetian Blinds',
    'Long horizontal strips.',
    {
      tileCount: 410,
      alignment: 95,
      variation: 20,
      aspect: 98,
      orientation: -100,
      detail: 15,
      minTile: 1,
      lines: 45,
      gap: 3,
    },
  ],
  [
    'Photocopier',
    'A two-tone halftone print.',
    { limit: 48, printer: true, brightness: 100, colour: 28, contrast: 92, zoom: 75, lines: 0 },
  ],
  [
    'Dementia',
    'Older frames take over as you move.',
    { memory: true, memoryAge: 120, preference: 100, threshold: 6, persistence: 30, fit: 40, size: 64 },
  ],
  [
    'Ship of Theseus',
    'At most one replacement a second.',
    { rate: 1, order: 'worst', threshold: 5, persistence: 30, geometryLock: true, size: 77 },
  ],
  [
    'The Persistence of Me',
    'Still fragments survive until displaced.',
    { freezeCrops: true, threshold: 32, persistence: 90, rate: 25, geometryLock: true, size: 68, lines: 32 },
  ],
  [
    'Inbreeding',
    'Mosaics made of earlier mosaics.',
    {
      self: true,
      generations: 3,
      feedback: 77,
      loss: 39,
      inheritance: true,
      contagion: 46,
      zoom: 78,
      fit: 55,
    },
  ],
  ['One Eye', 'Draw a box around an eye to sample it.', { size: 65, zoom: 165, fit: 40, stretch: true }],
  [
    'Malicious Compliance',
    'Use the worst available matches.',
    { inverse: true, size: 61, lines: 8, fit: 72 },
  ],
];
export const geometryKeys = [
  'size',
  'tileCount',
  'variation',
  'aspect',
  'orientation',
  'detail',
  'minTile',
  'alignment',
];
export const ruleKeys = [
  'limit',
  'maxReuse',
  'spacing',
  'minCrop',
  'maxCrop',
  'minDistance',
  'maxDistance',
  'region',
  'exclude',
];
export const transformKeys = [
  'flipX',
  'flipY',
  'rotate90',
  'rotate180',
  'stretch',
  'perspective',
  'negative',
  'mono',
  'poster',
  'pixel',
];
export const scoringKeys = [
  'zoom',
  'fit',
  'favourites',
  'colour',
  'brightness',
  'texture',
  'continuity',
  'contrast',
  'depth',
  'mistakes',
  'inverse',
  'contagion',
  ...transformKeys,
];
export const timeKeys = [
  'threshold',
  'rate',
  'memory',
  'freezeCrops',
  'freezeAssignments',
  'sensitivity',
  'persistence',
  'order',
  'inheritance',
];
export const matchingKeys = [...ruleKeys, ...scoringKeys, ...timeKeys].filter(
  (k) => k !== 'fit' && k !== 'zoom',
);
export function normalise(obj) {
  const out = { ...defaults };
  for (const k in defaults) {
    const value = obj?.[k];
    if (value == null) continue;
    if (k === 'region' || k === 'exclude') {
      const { x, y, w, h } = value;
      if (
        [x, y, w, h].every(Number.isFinite) &&
        x >= 0 &&
        y >= 0 &&
        w > 0 &&
        h > 0 &&
        x + w <= 1.0001 &&
        y + h <= 1.0001
      )
        out[k] = { x, y, w, h };
    } else if (typeof value === typeof defaults[k]) out[k] = value;
  }
  out.pinMode = false;
  out.view = 'art';
  return out;
}
