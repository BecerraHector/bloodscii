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
// Camera noise changes every letter, so its GIFs are smaller, with fewer frames.
const LIVE_SIDE = 640;
const LIVE_GAP_MS = 95;
const LIVE_MAX_MS = 10_000;

const ERRORS = {
  1: 'This file is damaged.',
  2: "This file isn't an image bloodscii can read.",
  3: 'This image is too large.',
};
const UNSUPPORTED = 2;

let compiled;
let engine;
let picture = null; // { handle, name, cols, rows, cells, braille }
let paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
let timer = 0;
let camera = null; // { stream, video, wasPaused }
let recording = null; // { started, frames, starts, cols, rows, braille }
let making = false; // Whether a camera GIF is being made.
let request = 0; // Counts pictures asked for, so a late camera can tell it's no longer wanted.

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

/** Lends a copy of `bytes` to the engine. */
function withBytes(bytes, use) {
  return withBuffer(bytes.length, (at) => {
    memory(at, bytes.length).set(bytes);
    return use(at);
  });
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
  const kinds = { all: [0, ''], own: [1, $('own').value], text: [2, $('text').value], braille: [3, ''] };
  const [kind, text] = kinds[choice] ?? [1, choice];
  const bytes = new TextEncoder().encode(text);
  const usable = withBuffer(bytes.length, (at) => {
    memory(at, bytes.length).set(bytes);
    return engine.bsc_characters(picture.handle, kind, at, bytes.length);
  });
  if (!usable) engine.bsc_characters(picture.handle, 0, 0, 0);
  picture.braille = choice === 'braille';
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

const cellHeight = (w) => Math.round(w / ADVANCE * LINE);

const glyphs = new Map();

/** Coverage of every character, side by side, for cells `w` pixels wide. */
function glyphsFor(w, braille) {
  const key = `${w} ${braille}`;
  if (!glyphs.has(key)) glyphs.set(key, braille ? drawBraille(w) : drawLetters(w));
  return glyphs.get(key);
}

/** The 95 printable characters. */
function drawLetters(w) {
  const size = w / ADVANCE;
  const h = cellHeight(w);
  const sheet = document.createElement('canvas');
  sheet.width = w * 95;
  sheet.height = h;
  const pen = sheet.getContext('2d', { willReadFrequently: true });
  pen.font = `${size}px "JetBrains Mono", monospace`;
  for (let i = 0; i < 95; i++) pen.fillText(String.fromCharCode(32 + i), i * w, size * ASCENT);
  const rgba = pen.getImageData(0, 0, sheet.width, h).data;
  const alpha = new Uint8Array(sheet.width * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  return { h, alpha, stride: sheet.width, first: 32, count: 95 };
}

// The bit of each braille dot, row by row.
const DOT_BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];

/** The 256 braille patterns. Drawn here, since few fonts have them evenly spaced. */
function drawBraille(w) {
  const h = cellHeight(w);
  const stride = w * 256;
  const alpha = new Uint8Array(stride * h);
  const radius = Math.min(w / 2, h / 4) * 0.42;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const column = Math.floor((x + 0.5) * 2 / w);
      const row = Math.floor((y + 0.5) * 4 / h);
      const away = Math.hypot(x + 0.5 - (column + 0.5) * w / 2, y + 0.5 - (row + 0.5) * h / 4);
      const ink = Math.round(255 * Math.min(1, Math.max(0, radius - away + 0.5)));
      for (let pattern = 0; pattern < 256; pattern++) {
        if (pattern & DOT_BITS[row * 2 + column]) alpha[y * stride + pattern * w + x] = ink;
      }
    }
  }
  return { h, alpha, stride, first: 0, count: 256 };
}

/** Width in pixels of each character in a saved GIF, whose longest side is about `side`. */
function gifCell({ cols, rows }, side) {
  const longest = Math.max(cols, rows * LINE / ADVANCE);
  return Math.min(10, Math.max(4, Math.floor(side / longest)));
}

/** The same characters one after another, as the engine expects them. */
function inkFor(w, braille) {
  const { h, alpha, stride, count } = glyphsFor(w, braille);
  const ink = new Uint8Array(count * w * h);
  for (let i = 0; i < count; i++) {
    for (let y = 0; y < h; y++) {
      const from = y * stride + i * w;
      ink.set(alpha.subarray(from, from + w), (i * h + y) * w);
    }
  }
  return { ink, h };
}

function paint(target, w) {
  const { cols, rows, cells, braille } = picture;
  const { h, alpha, stride, first } = glyphsFor(w, braille);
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
    const char = cells[i * 4] - first;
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
  $('pause').hidden = !delay && !camera;
  $('gif').hidden = !delay;
  $('pause').textContent = paused ? 'Play' : 'Pause';
  $('camera').textContent = camera ? 'Stop camera' : 'Camera';
  showRecording();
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
        recording = null;
        stopCamera();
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

/** Replaces the picture on the page. */
function present(handle, name, label) {
  clearTimeout(timer);
  if (picture) engine.bsc_close(picture.handle);
  picture = { handle, name };
  canvas.setAttribute('aria-label', label);
  // These suit one image, unlike the background.
  $('brightness').value = 0;
  $('contrast').value = 0;
  setCharacters();
  layout();
  adjust();
  play();
  say('');
}

const load = guard(async (blob, name) => {
  request += 1;
  say('Reading the image…');
  let opened = openBytes(new Uint8Array(await blob.arrayBuffer()));
  if (opened.status === UNSUPPORTED) {
    const bytes = await convert(blob).catch(() => null);
    if (bytes) opened = openBytes(bytes);
  }
  // Keep the current picture when the new one can't be shown.
  if (opened.status) throw new Error(ERRORS[opened.status]);
  stopCamera();
  present(opened.handle, name.replace(/\.[^.]+$/, '') || 'image', `${name} as ASCII art`);
});

// Camera

const CAMERA_ERRORS = {
  NotAllowedError: 'Camera access is blocked. Allow it in your browser and try again.',
  NotFoundError: 'No camera was found.',
  NotReadableError: 'The camera is being used by another program.',
};

const lens = document.createElement('canvas');

/** Takes the current camera frame, mirrored, no larger than the letters need. */
function grab() {
  const { video } = camera;
  const w = Math.min(video.videoWidth, Math.max(320, Number($('width').value) * 4));
  const h = Math.max(1, Math.round(video.videoHeight * w / video.videoWidth));
  if (lens.width !== w || lens.height !== h) {
    lens.width = w;
    lens.height = h;
  }
  const pen = lens.getContext('2d', { willReadFrequently: true });
  pen.setTransform(-1, 0, 0, 1, w, 0);
  pen.drawImage(video, 0, 0, w, h);
  return { w, h, rgba: pen.getImageData(0, 0, w, h).data };
}

/** Passes a frame to one of the engine's camera functions. */
function sendFrame({ w, h, rgba }, use) {
  return withBuffer(rgba.length, (at) => {
    memory(at, rgba.length).set(rgba);
    return use(at, rgba.length, w, h);
  });
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use the camera here.");
  request += 1;
  const mine = request;
  say('Waiting for the camera…');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, facingMode: 'user' },
      audio: false,
    });
  } catch (error) {
    if (mine !== request) return;
    throw new Error(CAMERA_ERRORS[error.name] ?? "The camera couldn't be started.");
  }
  const release = () => stream.getTracks().forEach((track) => track.stop());
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // Another picture was opened while waiting for permission.
    if (mine !== request) return release();
    camera = { stream, video, wasPaused: paused };
    paused = false;
    const frame = grab();
    const handle = withBuffer(8, (out) => {
      check(sendFrame(frame, (at, length, w, h) => engine.bsc_live_open(at, length, w, h, out)));
      return new DataView(engine.memory.buffer).getBigUint64(out, true);
    });
    present(handle, 'camera', 'Your camera as ASCII art');
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (camera?.stream !== stream) return;
      stopCamera();
      say('The camera was disconnected.', true);
    });
    follow(camera, frame);
  } catch (error) {
    release();
    if (camera?.stream === stream) stopCamera();
    throw error;
  }
}

/** Shows new camera frames until the camera stops. */
function follow(mine, { w, h }) {
  let shape = h / w;
  let seen = mine.video.currentTime;
  const next = guard(() => {
    if (camera !== mine) return;
    if (recording && performance.now() - recording.started >= LIVE_MAX_MS) finishRecording();
    if (!paused && mine.video.currentTime !== seen) {
      seen = mine.video.currentTime;
      const frame = grab();
      check(sendFrame(frame, (at, length, fw, fh) => engine.bsc_live_next(picture.handle, at, length, fw, fh)));
      // Turning a phone changes the shape of the picture.
      if (Math.abs(frame.h / frame.w - shape) > 0.02) {
        shape = frame.h / frame.w;
        // Every frame of a GIF has the same size.
        finishRecording();
        layout();
      } else {
        readCells();
        show();
      }
      keepFrame();
    }
    requestAnimationFrame(next);
  });
  requestAnimationFrame(next);
}

/** Turns the camera off and leaves its last frame on the page. */
function stopCamera() {
  if (!camera) return;
  finishRecording();
  camera.stream.getTracks().forEach((track) => track.stop());
  paused = camera.wasPaused;
  camera = null;
  play();
}

// Recording the camera

/** Shows the recording button, and locks what can't change halfway through. */
function showRecording() {
  const button = $('record');
  button.hidden = !camera || (paused && !recording);
  button.disabled = making;
  const left = recording && Math.ceil((LIVE_MAX_MS - (performance.now() - recording.started)) / 1000);
  const label = recording ? `Stop (${Math.max(0, left)} s)` : 'Record GIF';
  if (button.textContent !== label) button.textContent = label;
  button.classList.toggle('recording', Boolean(recording));
  for (const id of ['width', 'light', 'reset']) $(id).disabled = Boolean(recording);
  // Letters and braille can't share a GIF.
  for (const option of $('characters').options) {
    option.disabled = Boolean(recording) && (option.value === 'braille') !== recording.braille;
  }
}

function startRecording() {
  const { cols, rows, braille } = picture;
  recording = { started: performance.now(), frames: [], starts: [], cols, rows, braille };
  keepFrame();
}

/** Adds the picture on the page to the recording, if enough time has passed. */
function keepFrame() {
  if (!recording) return;
  const now = performance.now() - recording.started;
  if (!recording.starts.length || now - recording.starts.at(-1) >= LIVE_GAP_MS) {
    // Each frame gets its own copy of the characters, so this one can be kept.
    recording.frames.push(picture.cells);
    recording.starts.push(recording.starts.length ? now : 0);
  }
  showRecording();
}

/** Ends the recording, if there is one, and saves it. */
function finishRecording() {
  if (!recording) return;
  const take = { ...recording, length: performance.now() - recording.started };
  recording = null;
  making = true;
  showRecording();
  guard(async () => {
    try {
      download(await makeLiveGif(take), 'camera', 'gif');
    } finally {
      making = false;
      showRecording();
    }
  })();
}

/** Turns the recorded frames into a GIF. */
function makeLiveGif({ frames, starts, length, cols, rows, braille }) {
  const w = gifCell({ cols, rows }, LIVE_SIDE);
  const { ink, h } = inkFor(w, braille);
  const size = cols * rows * 4;
  const cells = new Uint8Array(size * frames.length);
  frames.forEach((frame, i) => cells.set(frame, i * size));
  // Each frame lasts until the next one starts.
  const ends = new Uint32Array([...starts.slice(1), length].map(Math.round));
  const light = $('light').checked ? 1 : 0;
  return runGif((out) => withBytes(cells, (cellsAt) => (
    withBytes(new Uint8Array(ends.buffer), (endsAt) => (
      withBytes(ink, (inkAt) => engine.bsc_gif_live(
        cellsAt, cells.length, cols, rows, endsAt, ends.length, light, inColor() ? 1 : 0, braille ? 1 : 0,
        inkAt, ink.length, w, h, out,
      ))
    ))
  )));
}

/** Lets the page redraw and respond during long work, even in a background tab. */
const breathe = () => new Promise((resume) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resume(); };
  channel.port2.postMessage(0);
});

function check(status) {
  if (status) throw new Error(ERRORS[status] ?? "The picture couldn't be made.");
}

/** Records every frame of the animation, whether or not it is playing. */
function makeGif() {
  const w = gifCell(picture, GIF_SIDE);
  const { ink, h } = inkFor(w, picture.braille);
  return runGif((out) => withBytes(ink, (at) => (
    engine.bsc_gif_open(picture.handle, at, ink.length, w, h, inColor() ? 1 : 0, out)
  )));
}

/** Makes a GIF little by little. `open` starts it, writes its handle and returns a status. */
async function runGif(open) {
  const mine = engine;
  const job = withBuffer(8, (out) => {
    check(open(out));
    return new DataView(engine.memory.buffer).getBigUint64(out, true);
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
$('camera').addEventListener('click', guard(() => (camera ? stopCamera() : startCamera())));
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
$('pause').addEventListener('click', () => {
  paused = !paused;
  finishRecording();
  play();
});
$('record').addEventListener('click', guard(() => {
  if (recording) finishRecording();
  else if (camera && !making) startRecording();
}));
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
