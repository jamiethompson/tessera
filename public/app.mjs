import { Studio } from './studio.mjs';
import { Renderer } from './render.mjs';
import { Controls } from './controls.mjs';
import { defaults, ruleKeys, scoringKeys, geometryKeys } from './settings.mjs';

const $ = (id) => document.getElementById(id);
const stage = $('stage'),
  output = $('piece'),
  original = $('original'),
  feed = $('feed');
const preview = document.createElement('canvas');
const sourceCtx = original.getContext('2d', { alpha: false });
const raster = preview.getContext('2d', { alpha: false, willReadFrequently: true });
const dest = output.getContext('2d', { alpha: false });
const panel = $('panel'),
  map = $('map'),
  overlay = map.getContext('2d');
const settings = { ...defaults },
  renderer = new Renderer();
let controls,
  again = true,
  selected = null,
  area = null,
  dragStart = null,
  areaRect = null;
let wasMapped = false;

const samples = new Map();
let photo = null,
  demo = null,
  stream = null,
  frozen = null;
let facing = 'user',
  devices = [],
  requestID = 0,
  busy = false,
  paused = false;
let mirror = false,
  mosaic,
  seed = 731,
  lastVideo = 0;
let pending = 0,
  fresh = true,
  lastLabel = 0,
  frameInterval = 33,
  cost = 12;
let noticeTimer,
  pressTimer,
  pointer = null,
  comparing = false,
  clean = false;
const useIcon = (el, icon) => el.querySelector('use').setAttribute('href', '#' + icon);
const setAction = (id, icon, text) => {
  const btn = $(id);
  useIcon(btn, icon);
  btn.setAttribute('aria-label', text);
  btn.dataset.tip = text;
};

function notice(text) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => {
    $('notice').hidden = true;
  }, 2700);
}
function syncUI() {
  $('mode').textContent = busy ? 'Starting' : paused ? 'Paused' : stream ? 'Live' : photo ? 'Photo' : 'Demo';
  $('status').className = paused || (!stream && photo) ? 'still' : stream ? 'live' : '';
  if (stream) setAction('motion', paused ? 'play' : 'pause', paused ? 'Resume' : 'Pause');
  else setAction('motion', 'remix', 'New layout');
  $('reshuffle').hidden = !stream;
  const mayFlip = stream && devices.length > 1;
  setAction('source', mayFlip ? 'flip' : 'image', mayFlip ? 'Switch camera' : 'Open photo');
  $('source').disabled = busy;
  $('motion').disabled = busy;
  $('camera').classList.toggle('on', Boolean(stream || busy));
  $('camera').querySelector('span').textContent = busy ? 'Cancel' : stream ? 'Stop camera' : 'Start camera';
  useIcon($('camera'), stream || busy ? 'stop' : 'video');
  $('restore').hidden = !photo || Boolean(stream);
}
function showMap(now = performance.now()) {
  const s = settings,
    view = s.view;
  const hasTool = view !== 'art' || s.pinMode;
  if (hasTool || wasMapped) renderer.overlay(overlay, mosaic.field, mosaic.leaves, s, selected, now);
  wasMapped = hasTool;
  $('readout').hidden = !hasTool;
  if (!hasTool) return;
  const titles = {
    art: 'Pin tiles',
    trace: 'Trace a tile',
    usage: 'Source use',
    links: 'Connections',
    error: 'Match error',
    age: 'Tile age',
  };
  const text = {
    art: 'Tap a tile to pin or unpin it.',
    trace: 'Tap a tile. Cyan marks the crop, gold its copies.',
    links: 'Tap a tile to follow its connection.',
    usage: 'Warmer areas are sampled more often.',
    error: 'Warmer tiles are a poorer fit.',
    age: 'Warmer tiles have stayed in place longer.',
  };
  let heading = titles[view],
    detail = text[view];
  if (selected && (view === 'trace' || view === 'links')) {
    const c = selected.crop;
    if (c) {
      const uses = mosaic.leaves.reduce((v, t) => v + (t.crop?.id === c.id ? 1 : 0), 0);
      heading =
        'Used by ' + uses + ' ' + (uses === 1 ? 'tile' : 'tiles') + (selected.pinned ? ' · Pinned' : '');
      detail =
        'Source ' +
        Math.round((c.sw * original.width) / mosaic.field.width) +
        ' × ' +
        Math.round((c.sh * original.height) / mosaic.field.height) +
        ' px · ' +
        Math.max(0, Math.floor((now - selected.since) / 1000)) +
        's in place';
    } else {
      heading = 'Unfilled tile';
      detail = 'No crop met the current limits.';
    }
  }
  if (s.pinMode) {
    heading = 'Pin tiles · ' + mosaic.pins.size + ' pinned';
    detail = 'Tap a tile to pin or release its source.';
  }
  if ($('readTitle').textContent !== heading) $('readTitle').textContent = heading;
  if ($('readDetail').textContent !== detail) $('readDetail').textContent = detail;
}
function stats() {
  controls.stats(mosaic);
  if (selected && !mosaic.leaves.includes(selected)) selected = null;
}
function change(k) {
  const s = settings;
  if (k === 'view' || k === 'pinMode') {
    if (k === 'view') selected = null;
    setClean(false);
    showMap();
    return;
  }
  if (geometryKeys.includes(k)) {
    if (mosaic.pins.size) notice('Layout changed. Pins cleared.');
    mosaic.unpinAll();
    selected = null;
  }
  if (
    ['lines', 'correction', 'gap', 'overlap', 'printer', 'self', 'loss', 'generations', 'feedback'].includes(
      k,
    ) &&
    !fresh &&
    mosaic.leaves.length
  ) {
    mosaic.feedback.reset();
    mosaic.render(renderer, dest, original, settings, false);
    showMap();
    return;
  }
  if (['memory', 'memoryAge', 'preference'].includes(k) && !s.memory) mosaic.archive.clear();
  redraw([...geometryKeys, ...ruleKeys, ...scoringKeys].includes(k));
}
function loadSettings(n) {
  seed = Number.isSafeInteger(n) ? n : 731;
  selected = null;
  mosaic.reset();
  renderer.reset();
  showMap();
  redraw();
}
function flush() {
  mosaic.archive.clear();
  for (const t of mosaic.leaves)
    if (t.crop?.frame) {
      if (t.pinned) mosaic.pin(t);
      t.crop = null;
    }
  mosaic.bank = mosaic.bank.filter((c) => !c.frame);
  redraw(false);
  notice('Camera history cleared');
}

function grab(img, flipped) {
  const iw = img.videoWidth || img.naturalWidth || img.width;
  const ih = img.videoHeight || img.naturalHeight || img.height;
  if (!iw || !ih) return false;
  const w = original.width,
    h = original.height;
  const cover = Math.max(w / iw, h / ih);
  const sw = w / cover,
    sh = h / cover;
  const fx = img === demo && iw > ih ? 0.59 : 0.5;
  sourceCtx.setTransform(flipped ? -1 : 1, 0, 0, 1, flipped ? w : 0, 0);
  sourceCtx.drawImage(img, (iw - sw) * fx, (ih - sh) / 2, sw, sh, 0, 0, w, h);
  sourceCtx.resetTransform();
  const pw = preview.width,
    ph = preview.height;
  raster.drawImage(original, 0, 0, pw, ph);
  mosaic.field.read(raster.getImageData(0, 0, pw, ph).data);
  return true;
}

function draw(now) {
  pending = 0;
  if (document.hidden || !mosaic) return;
  const live = Boolean(stream && !paused);
  const refresh = fresh;
  if (live || refresh) {
    const src = stream ? frozen || feed : photo || demo;
    if (!src || (src === feed && feed.readyState < 2)) {
      if (stream) schedule(60);
      return;
    }
    const t0 = performance.now();
    if (!grab(src, src === feed && mirror)) {
      if (stream) schedule(60);
      return;
    }
    const probes = live ? (cost > 23 ? 128 : 248) : 530;
    const pins = mosaic.pins.size;
    mosaic.frame(original, settings, seed, live, now, again, probes, !!stream);
    again = false;
    if (pins > mosaic.pins.size) notice('Conflicting pins released');
    mosaic.render(renderer, dest, original, settings, live);
    if (selected && selected.generation !== mosaic.generation) selected = null;
    showMap(now);
    if (live) {
      cost = cost * 0.9 + 0.1 * (performance.now() - t0);
      frameInterval = Math.max(32, Math.min(100, cost * 1.45));
      lastVideo = now;
    }
    fresh = false;
    $('loading').hidden = true;
  }
  if (refresh || (!panel.hidden && now - lastLabel > 340)) {
    stats();
    lastLabel = now;
  }
  // Stills and paused feeds have no animation loop.
  if (live) schedule(0);
}
let nextTick;
function schedule(wait) {
  if (pending || document.hidden) return;
  clearTimeout(nextTick);
  if (wait) nextTick = setTimeout(() => schedule(0), wait);
  else
    pending = requestAnimationFrame((now) => {
      if (!fresh && stream && !paused && now - lastVideo < frameInterval - 2) {
        pending = 0;
        schedule(0);
      } else draw(now);
    });
}
function redraw(force = true) {
  again ||= force;
  fresh = true;
  schedule(0);
}
function sample() {
  const url = stage.clientWidth < stage.clientHeight ? 'portrait-tall.webp' : 'portrait.webp';
  if (!samples.has(url)) {
    const img = new Image();
    samples.set(url, img);
    img.onload = () => {
      if (!stream && !photo) {
        demo = sample();
        redraw();
      }
    };
    img.onerror = () => {
      $('loading').hidden = true;
      notice('Demo unavailable. Open a photo or start the camera.');
    };
    img.src = url;
  }
  const image = samples.get(url);
  return image.naturalWidth ? image : null;
}
function resize() {
  const w = Math.max(1, stage.clientWidth),
    h = Math.max(1, stage.clientHeight);
  const density = Math.min(
    2,
    window.devicePixelRatio || 1,
    2048 / Math.max(w, h),
    Math.sqrt(2300000 / (w * h)),
  );
  const ww = Math.max(1, Math.round(w * density)),
    hh = Math.max(1, Math.round(h * density));
  if (mosaic && output.width === ww && output.height === hh) return;
  // Keep assignments and pins on a resize that preserves framing.
  const preserve = mosaic && Math.abs(ww / hh / (output.width / output.height) - 1) < 0.01;
  if (!preserve && (mosaic?.pins.size || mosaic?.archive.frames.length))
    notice('Framing changed. Pins and camera history cleared.');
  original.width = output.width = ww;
  original.height = output.height = hh;
  const s = Math.min(240 / Math.sqrt(w * h), 420 / Math.max(w, h));
  map.width = ww;
  map.height = hh;
  if (preserve) {
    redraw(false);
    return;
  }
  preview.width = Math.max(40, Math.round(s * w));
  preview.height = Math.max(40, Math.round(s * h));
  selected = null;
  renderer.reset();
  mosaic = new Studio(preview.width, preview.height);
  raster.imageSmoothingQuality = 'medium';
  demo = sample();
  redraw();
}
function restart() {
  frozen = null;
  paused = false;
  selected = null;
  renderer.reset();
  mosaic.reset();
  syncUI();
  redraw();
}
function toggleMotion() {
  if (busy || !stream) return;
  paused = !paused;
  if (stream) {
    if (paused) {
      frozen = document.createElement('canvas');
      frozen.width = original.width;
      frozen.height = original.height;
      frozen.getContext('2d').drawImage(original, 0, 0);
    } else {
      frozen = null;
      feed.play().catch(() => {});
    }
    stream.getVideoTracks().forEach((tr) => {
      tr.enabled = !paused;
    });
  }
  syncUI();
  if (!paused) schedule(0);
}
function closeStream() {
  const attached = feed.srcObject || stream;
  if (attached) attached.getTracks().forEach((t) => t.stop());
  stream = null;
  feed.srcObject = null;
  frozen = null;
}
function backToStill() {
  requestID++;
  busy = false;
  closeStream();
  demo = sample();
  restart();
}
function problem(error) {
  const inFrame = window.top !== window;
  const blocked =
    document.permissionsPolicy?.allowsFeature?.('camera') === false ||
    document.featurePolicy?.allowsFeature?.('camera') === false;
  const reasons = {
    NotAllowedError: 'Allow camera access for this site in your browser settings, then try again.',
    NotFoundError: 'No camera was found. Connect one and try again, or use a photo from this device.',
    NotReadableError: 'The camera could be busy in another app. Close it there and try again.',
    AbortError: 'The camera stopped responding. Try again or open a photo.',
    SecurityError: 'This browser has disabled camera access. Open the page in a browser that allows it.',
    Unsupported:
      'Camera access needs a secure browser tab. Open this page over HTTPS in Safari, Chrome or Firefox.',
  };
  $('explain').textContent =
    inFrame && (blocked || ['NotAllowedError', 'Unsupported'].includes(error.name))
      ? 'This preview may be blocking the camera. Open Tessera in its own tab and allow camera access there.'
      : blocked
        ? 'This browser has disabled camera access on this page. You can still open a photo from this device.'
        : reasons[error.name] || 'Could not start the camera. Try again, or open a photo from this device.';
  $('external').hidden = !inFrame;
  $('external').href = location.href;
  $('problem').showModal();
}
function waitForVideo() {
  if (feed.videoWidth && feed.readyState >= 2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const ready = () => {
      cleanUp();
      resolve();
    };
    const failed = () => {
      cleanUp();
      reject(new DOMException('No video', 'AbortError'));
    };
    const cleanUp = () => {
      clearTimeout(timer);
      feed.removeEventListener('loadeddata', ready);
      feed.removeEventListener('error', failed);
    };
    const timer = setTimeout(failed, 8500);
    feed.addEventListener('loadeddata', ready);
    feed.addEventListener('error', failed);
  });
}
async function startCamera(flip = false) {
  setPanel(false);
  const token = ++requestID;
  if (!navigator.mediaDevices?.getUserMedia) return problem({ name: 'Unsupported' });
  const currentTrack = stream?.getVideoTracks()[0];
  const previous = currentTrack?.getSettings?.()?.deviceId;
  const desired = flip ? (facing === 'user' ? 'environment' : 'user') : facing;
  const alt = devices.find((device) => device.deviceId !== previous);
  const constraints = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30, max: 60 } };
  busy = true;
  if (flip) {
    closeStream();
    paused = true;
  }
  syncUI();
  let next;
  try {
    const get = (camera) =>
      navigator.mediaDevices.getUserMedia({ audio: false, video: { ...constraints, ...camera } });
    try {
      next = await get({ facingMode: flip ? { exact: desired } : { ideal: desired } });
    } catch (e) {
      if (token !== requestID) return;
      if (flip && alt && e.name !== 'NotAllowedError')
        next = await get({ deviceId: { exact: alt.deviceId } });
      else if (e.name === 'OverconstrainedError')
        next = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      else throw e;
    }
    if (token !== requestID) {
      next.getTracks().forEach((t) => t.stop());
      return;
    }
    feed.srcObject = next;
    feed.muted = true;
    await Promise.all([feed.play(), waitForVideo()]);
    if (token !== requestID) {
      next.getTracks().forEach((t) => t.stop());
      return;
    }
    const track = next.getVideoTracks()[0];
    const settings = track.getSettings?.() || {};
    facing = settings.facingMode || desired;
    mirror = facing === 'user';
    stream = next;
    if (document.hidden) track.enabled = false;
    busy = false;
    track.addEventListener(
      'ended',
      () => {
        if (stream === next) {
          backToStill();
          notice('Camera disconnected');
        }
      },
      { once: true },
    );
    restart();
    if (navigator.mediaDevices.enumerateDevices) {
      const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      if (next !== stream) return;
      devices = list.filter((d) => d.kind === 'videoinput');
      syncUI();
    }
  } catch (e) {
    if (next) next.getTracks().forEach((t) => t.stop());
    if (token !== requestID) return;
    if (flip || stream) backToStill();
    else {
      closeStream();
      busy = false;
      syncUI();
    }
    problem(e);
  }
}

function setPanel(visible) {
  panel.hidden = !visible;
  $('options').setAttribute('aria-expanded', String(visible));
  $('presets').setAttribute('aria-expanded', String(visible && controls.page === 'looks'));
  if (visible) {
    $('notice').hidden = true;
    stats();
  }
}
function setClean(value) {
  clean = value;
  document.body.classList.toggle('clean', clean);
  $('chrome').inert = clean;
  if (clean) {
    setPanel(false);
    $('notice').hidden = true;
  }
}
function compare(active) {
  comparing = active;
  original.hidden = !active && !area;
  document.body.classList.toggle('comparing', active);
}
const xy = (e) => ({
  x: Math.max(0, Math.min(1, e.clientX / stage.clientWidth)),
  y: Math.max(0, Math.min(1, e.clientY / stage.clientHeight)),
});
function updateBox(box) {
  const b = $('box');
  b.hidden = !box;
  if (!box) return;
  b.classList.toggle('block', area === 'exclude');
  Object.assign(b.style, {
    left: box.x * 100 + '%',
    top: box.y * 100 + '%',
    width: box.w * 100 + '%',
    height: box.h * 100 + '%',
  });
}
function drawArea(kind) {
  setPanel(false);
  setClean(false);
  area = kind;
  areaRect = null;
  $('markBar').hidden = false;
  $('markPrompt').textContent =
    kind === 'region' ? 'Drag over the area to sample' : 'Drag over the area to exclude';
  document.body.classList.add('marking');
  original.hidden = false;
  updateBox(settings[area]);
}
function finishArea(cancel = false) {
  const which = area,
    result = areaRect;
  area = null;
  dragStart = areaRect = null;
  $('markBar').hidden = true;
  document.body.classList.remove('marking');
  updateBox(null);
  original.hidden = true;
  if (!cancel && result) controls.set(which, result);
}
$('cancelBox').onclick = () => finishArea(true);
function cancelPress() {
  clearTimeout(pressTimer);
  pointer = null;
  dragStart = null;
  if (comparing) compare(false);
}
stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || pointer !== null) return;
  if (!panel.hidden) {
    setPanel(false);
    return;
  }
  stage.setPointerCapture(e.pointerId);
  pointer = e.pointerId;
  if (area) {
    dragStart = xy(e);
    areaRect = null;
    return;
  }
  pressTimer = setTimeout(() => compare(true), 230);
});
function moveBox(e) {
  if (!area || !dragStart || e.pointerId !== pointer) return;
  const p = xy(e),
    a = dragStart;
  areaRect = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) };
  updateBox(areaRect);
}
stage.addEventListener('pointermove', moveBox);
stage.addEventListener('pointerup', (e) => {
  if (pointer !== e.pointerId) return;
  if (area) {
    moveBox(e);
    if (areaRect && areaRect.w * mosaic.field.width >= 3 && areaRect.h * mosaic.field.height >= 3)
      finishArea();
    else {
      updateBox(settings[area]);
      $('markPrompt').textContent = 'Drag a larger rectangle';
    }
  } else if (!comparing) {
    if (clean) setClean(false);
    else if (settings.pinMode || ['trace', 'links'].includes(settings.view)) {
      const p = xy(e);
      selected = mosaic.at(p.x, p.y);
      if (settings.pinMode) mosaic.pin(selected);
      stats();
      showMap();
    } else setClean(true);
  }
  cancelPress();
});
stage.addEventListener('pointercancel', cancelPress);
stage.addEventListener('lostpointercapture', cancelPress);
stage.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('blur', cancelPress);

async function screenToggle() {
  if (document.fullscreenElement) {
    await document.exitFullscreen().catch(() => {});
  } else if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
    try {
      await document.documentElement.requestFullscreen();
      if (document.fullscreenElement) setClean(true);
    } catch {
      setClean(true);
    }
  } else setClean(true);
}
document.addEventListener('fullscreenchange', () => {
  const full = Boolean(document.fullscreenElement);
  setAction('full', full ? 'shrink' : 'expand', full ? 'Exit full screen' : 'Full screen');
  if (!full) setClean(false);
  resize();
});
function saveFrame() {
  if ($('loading').hidden === false) return;
  setPanel(false);
  output.toBlob((blob) => {
    if (!blob) {
      notice('Could not create the image');
      return;
    }
    const a = document.createElement('a');
    a.download = 'Tessera-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
    a.href = URL.createObjectURL(blob);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    notice('Mosaic ready · PNG');
  }, 'image/png');
}
async function openPhoto() {
  const file = $('choose').files?.[0];
  if (!file) return;
  $('choose').value = '';
  const url = URL.createObjectURL(file);
  try {
    const next = new Image();
    next.src = url;
    await next.decode();
    photo = next;
    backToStill();
  } catch {
    notice('Could not open this photo. Try a JPEG or PNG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
function loadFile() {
  setPanel(false);
  $('choose').click();
}

$('camera').addEventListener('click', () => {
  setPanel(false);
  if (busy || stream) backToStill();
  else startCamera();
});
$('source').addEventListener('click', () => {
  if (stream && devices.length > 1) startCamera(true);
  else loadFile();
});
$('choose').addEventListener('change', openPhoto);
$('motion').addEventListener('click', () => (stream ? toggleMotion() : newLayout()));
$('options').addEventListener('click', () =>
  panel.hidden || controls.page !== 'controls' ? controls.open('controls') : setPanel(false),
);
$('full').addEventListener('click', screenToggle);
$('download').addEventListener('click', saveFrame);
$('about').addEventListener('click', () => {
  setPanel(false);
  $('details').showModal();
});
$('browse').addEventListener('click', () => {
  $('problem').close();
  loadFile();
});
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.round').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    const box = dialog.getBoundingClientRect();
    if (
      e.target === dialog &&
      (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    )
      dialog.close();
  });
}
function newLayout() {
  if (mosaic.pins.size) notice('Layout changed. Pins cleared.');
  loadSettings(Math.floor(0x7fffffff * Math.random()));
}
$('reshuffle').addEventListener('click', newLayout);
$('restore').addEventListener('click', () => {
  photo = null;
  backToStill();
  setPanel(false);
});
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    if (area) finishArea(true);
    else if (!panel.hidden) {
      setPanel(false);
      $('options').focus();
    } else if (settings.view !== 'art' || settings.pinMode) {
      settings.pinMode = false;
      settings.view = 'art';
      controls.sync();
      showMap();
    } else setClean(false);
    return;
  }
  if (e.key === 'Tab') {
    setClean(false);
    return;
  }
  if (area || e.target.closest('input,select') || (e.code === 'Space' && e.target.closest('button,summary')))
    return;
  if (e.code === 'Space') {
    e.preventDefault();
    toggleMotion();
  }
  if (e.code === 'KeyH') setClean(!clean);
  if (e.code === 'KeyF') screenToggle();
  if (e.code === 'KeyC') compare(true);
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyC') compare(false);
});
window.addEventListener('pagehide', () => {
  if (stream || busy) backToStill();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (stream)
      stream.getVideoTracks().forEach((t) => {
        t.enabled = false;
      });
    cancelAnimationFrame(pending);
    pending = 0;
    clearTimeout(nextTick);
  } else {
    if (stream && !paused) {
      stream.getVideoTracks().forEach((t) => {
        t.enabled = true;
      });
      feed.play().catch(() => {});
    }
    if (fresh || (stream && !paused)) schedule(0);
  }
});
window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(stage);
controls = new Controls(settings, {
  open: () => setPanel(true),
  close: () => setPanel(false),
  notice,
  change,
  draw: drawArea,
  flush,
  load: loadSettings,
  seed: () => seed,
  camera: () => !!stream,
  unpin: () => {
    mosaic.unpinAll();
    stats();
    showMap();
  },
});
syncUI();
resize();
