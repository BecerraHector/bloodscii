// The page around the Blood engine. Reading images, choosing characters and
// colors, and writing text and HTML all happen in bloodscii.wasm.

const $ = (id) => document.getElementById(id);
const canvas = $('picture');
const stage = $('stage');

// Background, and the text color when color is off. Same as theme.blood.
const DARK = { paper: [13, 7, 9], ink: [246, 231, 198] };
const LIGHT = { paper: [255, 255, 255], ink: [42, 5, 9] };
// JetBrains Mono: width and line height as a share of the font size.
const ADVANCE = 0.6;
const LINE = 1.32;
const ASCENT = 1.02;
const SAVED_CELL = 10;
// Longest side of a saved GIF, in pixels, while the letters stay readable.
const GIF_SIDE = 1000;

const ERRORS = {
  1: 'This file is damaged.',
  2: "This file isn't an image bloodscii can read.",
  3: 'This image is too large.',
};
const UNSUPPORTED = 2;

let compiled;
let engine;
let picture = null; // { handle, name, cols, rows, cells }
let paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
let timer = 0;

// Engine

async function startEngine() {
  compiled ??= await WebAssembly.compile(await (await fetch('bloodscii.wasm')).arrayBuffer());
  engine = (await WebAssembly.instantiate(compiled, {})).exports;
  engine.__wasm_call_ctors?.();
}

// The memory can move whenever the engine allocates, so never keep a view.
const memory = (at, length) => new Uint8Array(engine.memory.buffer, at, length);

function withBuffer(length, use) {
  const at = engine.blood_alloc(Math.max(length, 1), 16) >>> 0;
  if (!at) throw new Error('out of memory');
  const result = use(at);
  engine.blood_free(at, Math.max(length, 1));
  return result;
}

function openBytes(bytes) {
  return withBuffer(bytes.length, (at) => {
    memory(at, bytes.length).set(bytes);
    return withBuffer(8, (out) => {
      const status = engine.bsc_open(at, bytes.length, out);
      const handle = new DataView(engine.memory.buffer).getBigUint64(out, true);
      return { status, handle };
    });
  });
}

function readCells() {
  engine.bsc_tune(picture.handle, Number($('brightness').value), Number($('contrast').value), $('light').checked ? 1 : 0, Number($('color').value) || 0);
  const length = picture.cols * picture.rows * 4;
  picture.cells = withBuffer(length, (at) => {
    const status = engine.bsc_cells(picture.handle, at, length);
    if (status) throw new Error(ERRORS[status]);
    return memory(at, length).slice();
  });
}

/** Applies the chosen characters. An empty box counts as no choice. */
function setCharacters() {
  const choice = $('characters').value;
  $('own').hidden = choice !== 'own';
  $('text').hidden = choice !== 'text';
  if (!picture) return;
  const kinds = { all: [0, ''], own: [1, $('own').value], text: [2, $('text').value] };
  const [kind, text] = kinds[choice] ?? [1, choice];
  const bytes = new TextEncoder().encode(text);
  const usable = withBuffer(bytes.length, (at) => {
    memory(at, bytes.length).set(bytes);
    return engine.bsc_characters(picture.handle, kind, at, bytes.length);
  });
  if (!usable) engine.bsc_characters(picture.handle, 0, 0, 0);
}

const TEXT = 0;
const HTML = 1;
const COLOR_HTML = 2;

function exportText(format) {
  const length = engine.bsc_export(picture.handle, format) >>> 0;
  return withBuffer(length, (at) => {
    engine.bsc_read(picture.handle, at, length);
    return new TextDecoder().decode(memory(at, length));
  });
}

// Drawing

const inColor = () => $('color').value !== 'off';

const glyphs = new Map();

/** Coverage of the 95 printable characters, for cells `w` pixels wide. */
function glyphsFor(w) {
  if (glyphs.has(w)) return glyphs.get(w);
  const size = w / ADVANCE;
  const h = Math.round(size * LINE);
  const sheet = document.createElement('canvas');
  sheet.width = w * 95;
  sheet.height = h;
  const pen = sheet.getContext('2d', { willReadFrequently: true });
  pen.font = `${size}px "JetBrains Mono", monospace`;
  for (let i = 0; i < 95; i++) pen.fillText(String.fromCharCode(32 + i), i * w, size * ASCENT);
  const rgba = pen.getImageData(0, 0, sheet.width, h).data;
  const alpha = new Uint8Array(sheet.width * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  const set = { h, alpha, stride: sheet.width };
  glyphs.set(w, set);
  return set;
}

/** Width in pixels of each character in a saved GIF. */
function gifCell() {
  const longest = Math.max(picture.cols, picture.rows * LINE / ADVANCE);
  return Math.min(10, Math.max(4, Math.floor(GIF_SIDE / longest)));
}

/** The same characters one after another, as the engine expects them. */
function inkFor(w) {
  const { h, alpha, stride } = glyphsFor(w);
  const ink = new Uint8Array(95 * w * h);
  for (let i = 0; i < 95; i++) {
    for (let y = 0; y < h; y++) {
      const from = y * stride + i * w;
      ink.set(alpha.subarray(from, from + w), (i * h + y) * w);
    }
  }
  return { ink, h };
}

function paint(target, w) {
  const { cols, rows, cells } = picture;
  const { h, alpha, stride } = glyphsFor(w);
  const color = inColor();
  const { paper, ink } = $('light').checked ? LIGHT : DARK;
  const width = cols * w;
  if (target.width !== width || target.height !== rows * h) {
    target.width = width;
    target.height = rows * h;
  }
  const image = new ImageData(width, rows * h);
  const out = new Uint32Array(image.data.buffer);
  out.fill(0xff000000 | (paper[2] << 16) | (paper[1] << 8) | paper[0]);
  for (let i = 0; i < cols * rows; i++) {
    const char = cells[i * 4] - 32;
    if (char === 0) continue;
    const r = (color ? cells[i * 4 + 1] : ink[0]) - paper[0];
    const g = (color ? cells[i * 4 + 2] : ink[1]) - paper[1];
    const b = (color ? cells[i * 4 + 3] : ink[2]) - paper[2];
    const left = (i % cols) * w;
    const top = Math.floor(i / cols) * h;
    for (let y = 0; y < h; y++) {
      const from = y * stride + char * w;
      const to = (top + y) * width + left;
      for (let x = 0; x < w; x++) {
        const a = alpha[from + x] / 255;
        if (a === 0) continue;
        out[to + x] = 0xff000000
          | ((paper[2] + b * a) << 16) | ((paper[1] + g * a) << 8) | (paper[0] + r * a);
      }
    }
  }
  target.getContext('2d').putImageData(image, 0, 0);
}

function show() {
  const density = devicePixelRatio || 1;
  const { width, height } = stage.getBoundingClientRect();
  const byWidth = (width - 24) * density / picture.cols;
  const byHeight = (height - 24) * density / picture.rows / (LINE / ADVANCE);
  // Letters need a whole number of pixels: draw them slightly large, then scale to fit.
  const cell = Math.max(2, Math.ceil(Math.min(byWidth, byHeight, 24 * density)));
  paint(canvas, cell);
  const fit = Math.min(1, (width - 24) * density / canvas.width, (height - 24) * density / canvas.height);
  canvas.style.width = `${canvas.width / density * fit}px`;
  canvas.style.height = `${canvas.height / density * fit}px`;
}

function layout() {
  picture.rows = engine.bsc_resize(picture.handle, Number($('width').value), LINE / ADVANCE);
  picture.cols = engine.bsc_cols(picture.handle);
  readCells();
  $('size').textContent = `${picture.cols} × ${picture.rows}`;
  show();
}

// Animation

/** Shows the next frame on time. `spent` is how long the last one took to draw. */
function play(spent = 0) {
  clearTimeout(timer);
  const delay = picture ? engine.bsc_delay(picture.handle) : 0;
  $('pause').hidden = !delay;
  $('gif').hidden = !delay;
  $('pause').textContent = paused ? 'Play' : 'Pause';
  if (!delay || paused) return;
  timer = setTimeout(guard(() => {
    const started = performance.now();
    engine.bsc_next(picture.handle);
    readCells();
    show();
    play(performance.now() - started);
  }), Math.max(0, delay - spent));
}

// Actions

let fading = 0;

function say(message, isError = false) {
  clearTimeout(fading);
  if (message && !isError) fading = setTimeout(() => say(''), 3000);
  $('status').textContent = message;
  $('status').classList.toggle('error', isError);
}

/** Runs an action. After an engine failure, starts a fresh engine. */
function guard(action) {
  return async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      console.error(error);
      if (error instanceof WebAssembly.RuntimeError) {
        clearTimeout(timer);
        picture = null;
        await startEngine();
        say('Something went wrong with this image. Try another one.', true);
      } else {
        say(error.message, true);
      }
    }
  };
}

/** Lets the browser read formats the engine doesn't, such as AVIF and SVG. */
async function convert(blob) {
  const source = new Image();
  source.src = URL.createObjectURL(blob);
  await source.decode().finally(() => URL.revokeObjectURL(source.src));
  const sheet = document.createElement('canvas');
  // An SVG without a size reports 0.
  sheet.width = source.naturalWidth || 1000;
  sheet.height = source.naturalHeight || 1000;
  sheet.getContext('2d').drawImage(source, 0, 0, sheet.width, sheet.height);
  const png = await new Promise((done) => sheet.toBlob(done, 'image/png'));
  return new Uint8Array(await png.arrayBuffer());
}

const load = guard(async (blob, name) => {
  say('Reading the image…');
  let opened = openBytes(new Uint8Array(await blob.arrayBuffer()));
  if (opened.status === UNSUPPORTED) {
    const bytes = await convert(blob).catch(() => null);
    if (bytes) opened = openBytes(bytes);
  }
  // Keep the current picture when the new one can't be shown.
  if (opened.status) throw new Error(ERRORS[opened.status]);
  clearTimeout(timer);
  if (picture) engine.bsc_close(picture.handle);
  picture = { handle: opened.handle, name: name.replace(/\.[^.]+$/, '') || 'image' };
  canvas.setAttribute('aria-label', `${name} as ASCII art`);
  // These suit one image, unlike the background.
  $('brightness').value = 0;
  $('contrast').value = 0;
  setCharacters();
  layout();
  adjust();
  play();
  say('');
});

/** Lets the page redraw and respond during long work, even in a background tab. */
const breathe = () => new Promise((resume) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resume(); };
  channel.port2.postMessage(0);
});

function check(status) {
  if (status) throw new Error(ERRORS[status] ?? "The GIF couldn't be made.");
}

/** Records every frame of the animation, whether or not it is playing. */
async function makeGif() {
  const mine = engine;
  const w = gifCell();
  const { ink, h } = inkFor(w);
  const job = withBuffer(ink.length, (at) => {
    memory(at, ink.length).set(ink);
    return withBuffer(8, (out) => {
      check(engine.bsc_gif_open(picture.handle, at, ink.length, w, h, inColor() ? 1 : 0, out));
      return new DataView(engine.memory.buffer).getBigUint64(out, true);
    });
  });
  try {
    let percent = 0;
    while (percent < 100) {
      const until = performance.now() + 30;
      while (percent < 100 && performance.now() < until) {
        percent = withBuffer(4, (out) => {
          check(engine.bsc_gif_step(job, out));
          return new DataView(engine.memory.buffer).getUint32(out, true);
        });
      }
      say(percent ? `Making the GIF… ${percent}%` : 'Choosing colors…');
      await breathe();
      // Another action may have restarted the engine, and the recording with it.
      if (engine !== mine) throw new Error("The GIF couldn't be made. Try again.");
    }
    const length = engine.bsc_gif_size(job) >>> 0;
    return withBuffer(length, (at) => {
      engine.bsc_gif_read(job, at, length);
      return new Blob([memory(at, length).slice()], { type: 'image/gif' });
    });
  } finally {
    if (engine === mine) engine.bsc_gif_close(job);
  }
}

function download(blob, name, extension) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${name}-ascii.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  say(`Saved ${link.download}`);
}

const savers = {
  gif: makeGif,
  txt: () => new Blob([exportText(TEXT)], { type: 'text/plain' }),
  html: () => new Blob([exportText(inColor() ? COLOR_HTML : HTML)], { type: 'text/html' }),
  png: () => {
    const sheet = document.createElement('canvas');
    paint(sheet, SAVED_CELL);
    return new Promise((done) => sheet.toBlob(done, 'image/png'));
  },
};

$('controls').addEventListener('submit', (event) => event.preventDefault());
$('file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (file) load(file, file.name);
  event.target.value = '';
});
$('width').addEventListener('input', guard(() => picture && layout()));
function adjust() {
  for (const id of ['brightness', 'contrast']) $(id).nextElementSibling.textContent = $(id).value;
  document.body.classList.toggle('light', $('light').checked);
  if (!picture) return;
  readCells();
  show();
}

for (const id of ['brightness', 'contrast', 'light']) $(id).addEventListener('input', guard(adjust));
for (const id of ['characters', 'own', 'text']) {
  $(id).addEventListener('input', guard(() => {
    setCharacters();
    adjust();
  }));
}
$('characters').addEventListener('change', () => $($('characters').value)?.focus());
$('reset').addEventListener('click', guard(() => {
  $('brightness').value = 0;
  $('contrast').value = 0;
  $('light').checked = false;
  $('characters').value = 'all';
  setCharacters();
  adjust();
}));
$('adjust').addEventListener('click', () => {
  $('adjustments').hidden = !$('adjustments').hidden;
  $('adjust').setAttribute('aria-expanded', String(!$('adjustments').hidden));
});
$('color').addEventListener('change', guard(adjust));
$('pause').addEventListener('click', () => { paused = !paused; play(); });
$('copy').addEventListener('click', guard(async () => {
  if (!picture) return;
  await navigator.clipboard.writeText(exportText(TEXT));
  say('Copied');
}));
for (const button of document.querySelectorAll('[data-save]')) {
  const kind = button.dataset.save;
  button.addEventListener('click', guard(async () => {
    if (!picture) return;
    // The picture may change while a GIF is being made.
    const { name } = picture;
    button.disabled = true;
    try {
      download(await savers[kind](), name, kind);
    } finally {
      button.disabled = false;
    }
  }));
}

addEventListener('paste', (event) => {
  const file = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
  if (file) load(file, file.name || 'pasted.png');
});
addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('dropping');
});
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) document.body.classList.remove('dropping');
});
addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dropping');
  const file = event.dataTransfer.files[0];
  if (file) load(file, file.name);
});
new ResizeObserver(guard(() => picture && show())).observe(stage);

await guard(async () => {
  if (innerWidth < 600) $('width').value = 60;
  // Browsers may restore the controls after a reload.
  adjust();
  say('Loading…');
  await Promise.all([startEngine(), document.fonts.load('16px "JetBrains Mono"')]);
  const skull = await fetch('skull.gif');
  await load(await skull.blob(), 'skull.gif');
})();
