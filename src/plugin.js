import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import { SNES } from './core/SNES.js';

const gm = createGMPlugin();
const snes = new SNES();

// DOM elements
const canvas = document.querySelector('#screen');
const ctx = canvas.getContext('2d', { alpha: false });
const statusEl = document.querySelector('#status');
const padStatusEl = document.querySelector('#padStatus');
const glassLedEl = document.querySelector('#glassLed');
const hudFpsEl = document.querySelector('#hudFps');
const hudGlassEl = document.querySelector('#hudGlass');
const hudPadEl = document.querySelector('#hudPad');
const recentInfoEl = document.querySelector('#recentInfo');

const settingsModal = document.querySelector('#settingsModal');
const openSettingsBtn = document.querySelector('#openSettings');
const closeSettingsBtn = document.querySelector('#closeSettings');
const padPickRomBtn = document.querySelector('#padPickRom');

const pickRomBtn = document.querySelector('#pickRom');
const pauseBtn = document.querySelector('#pauseBtn');
const resetBtn = document.querySelector('#resetBtn');
const speedBtn = document.querySelector('#speedBtn');
const saveBtn = document.querySelector('#saveBtn');
const romFileInput = document.querySelector('#romFileInput');

const resolutionSelect = document.querySelector('#resolutionSelect');
const intervalSelect = document.querySelector('#intervalSelect');
const displayModeSelect = document.querySelector('#displayMode');
const brightnessRange = document.querySelector('#brightnessRange');
const brightnessValEl = document.querySelector('#brightnessVal');
const muteBtn = document.querySelector('#muteBtn');
const volumeRange = document.querySelector('#volumeRange');
const toneBtn = document.querySelector('#tone');
const padButtons = [...document.querySelectorAll('[data-mask]')];

// Glass display geometry & full-screen upscaling presets (on 600x350 GRAY_4)
const GLASS_W = 600;
const GLASS_H = 350;
const FRAME_MS = 1000 / 60;
const MAX_FRAME_BYTES = 240 * 336; // 80,640 bytes (<= 81,901B protocol limit)

const RESOLUTION_PRESETS = {
  full120: { width: 480, height: 336, bx: 4, by: 4 },       // 120x84 -> 480x336 full-screen (~0.8-1KB LZ4)
  full43_112: { width: 448, height: 336, bx: 4, by: 4 },    // 112x84 -> 448x336 4:3 full-screen
  full240: { width: 480, height: 336, bx: 2, by: 2 },       // 240x168 -> 480x336 full-screen
  full43_224: { width: 448, height: 336, bx: 2, by: 2 },    // 224x168 -> 448x336 4:3 full-screen
  full43_native: { width: 448, height: 336, bx: 1, by: 1 }, // 448x336 4:3 native
};

let activeGeo = { x: 76, y: 7, width: 448, height: 336, stride: 224, bytes: 75264, bx: 1, by: 1 };
let srcYMap = new Uint32Array(336);
let srcXMap = new Uint16Array(448);
let bandCursor = 0;

// 4x4 Bayer ordered dithering thresholds (-0.5 .. +0.5)
const BAYER4 = new Float32Array([
  -0.46875, 0.03125, -0.34375, 0.15625,
   0.28125, -0.21875, 0.40625, -0.09375,
  -0.28125, 0.21875, -0.40625, 0.09375,
   0.46875, -0.03125, 0.34375, -0.15625,
]);

// Precomputed 256-entry luminance -> 4-bit GRAY_4 LUT
const grayLut = new Uint8Array(256);

// Strictly-owned double buffers (never overwritten while sending === true)
const frameImageData = ctx.createImageData(512, 224);
const frameU32 = new Uint32Array(frameImageData.data.buffer);
let capturedFrame = new Uint8Array(MAX_FRAME_BYTES);
let displayedFrame = new Uint8Array(MAX_FRAME_BYTES);
let hasDisplayedFrame = false;
let frameRevision = 0;

// Reusable scratch buffers for Dirty-Rect & LZ4 (zero per-frame GC allocation)
const dirtyBuf = new Uint8Array(MAX_FRAME_BYTES);
const lz4Dict = new Int32Array(65536);
const lz4Out = new Uint8Array(MAX_FRAME_BYTES + 4096);

// Audio fallback ring buffer (used only if AudioWorklet is unavailable)
const AUDIO_CAPACITY = 65536;
const AUDIO_MASK = AUDIO_CAPACITY - 1;
const AUDIO_PREBUFFER = 1920;
const AUDIO_MAX_BUFFERED = 6400;
const audioRingL = new Float32Array(AUDIO_CAPACITY);
const audioRingR = new Float32Array(AUDIO_CAPACITY);
let audioRead = 0;
let audioWrite = 0;
let audioLastL = 0;
let audioLastR = 0;
let audioPrimed = false;
let audio = null;
let audioNode = null;
let gainNode = null;
let audioWorklet = false;

// Emulation & Bridge state
let sdkReady = false;
let running = false;
let paused = false;
let pausedByVisibility = false;
let settingsOpen = false;
let sending = false;
let hasRenderedFrame = false;
let ppuFrameCounter = 0;
let currentRom = '';
let currentRomBytes = null;
let saveTimer = null;
let lastDisplayAt = 0;
let lastRafAt = 0;
let frameAccumulator = 0;
let speedMultiplier = 1;

// HUD metrics
let fpsFrames = 0;
let glassFramesSent = 0;
let glassBytesSent = 0;
let fpsWindowStart = performance.now();

// Persistent settings (optimal defaults: 4:3 full 1x1, continuous, ultra 4-level, 55% brightness)
const SETTINGS_KEY = 'snes-glass-settings-v6';
const RECENT_KEY = 'snes-glass-recent-v1';
const settings = {
  resolution: 'full43_native',
  displayIntervalMs: 0,
  displayMode: 'ultra',
  brightness: 55,
  volume: 80,
  muted: false,
};

// Input state (merged from touch + keyboard + gamepad)
const activePointers = new Map();
const pressedKeys = new Set();
let touchMask = 0;
let keyMask = 0;
let gamepadMask = 0;

const KEY_TO_MASK = {
  ArrowUp: 2048,
  ArrowDown: 1024,
  ArrowLeft: 512,
  ArrowRight: 256,
  KeyZ: 128,        // B
  KeyX: 32768,      // A
  KeyA: 64,         // Y
  KeyS: 16384,      // X
  KeyQ: 32,         // L
  KeyW: 16,         // R
  ShiftLeft: 8192,  // SELECT
  ShiftRight: 8192, // SELECT
  Enter: 4096,      // START
};

function setStatus(text) {
  statusEl.textContent = text;
  padStatusEl.textContent = text;
}

function setSettingsOpen(open) {
  settingsOpen = Boolean(open);
  settingsModal.classList.toggle('hidden', !settingsOpen);
  if (settingsOpen) {
    activePointers.clear();
    touchMask = 0;
    applyJoypadState();
    if (hasRenderedFrame) {
      frameU32.set(snes.ppu.frameBuffer);
      ctx.putImageData(frameImageData, 0, 0);
    }
  }
}

function applyResolutionPreset(key) {
  const preset = RESOLUTION_PRESETS[key] || RESOLUTION_PRESETS.full43_native;
  const stride = preset.width >> 1;
  activeGeo = {
    x: (GLASS_W - preset.width) >> 1,
    y: (GLASS_H - preset.height) >> 1,
    width: preset.width,
    height: preset.height,
    stride,
    bytes: stride * preset.height,
    bx: preset.bx,
    by: preset.by,
  };
  srcYMap = new Uint32Array(preset.height);
  for (let y = 0; y < preset.height; y++) {
    srcYMap[y] = Math.min(223, Math.floor((y * 224) / preset.height)) * 512;
  }
  srcXMap = new Uint16Array(preset.width);
  for (let x = 0; x < preset.width; x++) {
    srcXMap[x] = Math.min(511, Math.floor((x * 512) / preset.width));
  }
  bandCursor = 0;
  frameRevision++;
  hasDisplayedFrame = false;
}

function rebuildGrayLut() {
  const maxLevel = Math.max(1, Math.round((settings.brightness / 100) * 15));
  const mode = settings.displayMode;
  for (let i = 0; i < 256; i++) {
    let v = i / 255;
    if (mode === 'contrast') {
      v = (v - 0.5) * 1.35 + 0.5;
    }
    if (v < 0) v = 0;
    else if (v > 1) v = 1;

    if (mode === 'ble1k') {
      // 1-bit high-contrast binary (0 or maxLevel) -> maximum LZ4 compression (<1KB/frame)
      grayLut[i] = v >= 0.36 ? maxLevel : 0;
    } else if (mode === 'ble2k') {
      // 3 clean levels (0, mid, maxLevel) -> strong LZ4 compression (<2KB/frame)
      const step = v < 0.28 ? 0 : v < 0.66 ? 1 : 2;
      grayLut[i] = Math.round((step / 2) * maxLevel);
    } else if (mode === 'ultra') {
      // 4 clean levels (0..3)
      const step = Math.round(v * 3);
      grayLut[i] = Math.round((step / 3) * maxLevel);
    } else if (mode === 'fast') {
      // 6 clean levels (0..5)
      const step = Math.round(v * 5);
      grayLut[i] = Math.round((step / 5) * maxLevel);
    } else {
      const q = Math.round(v * maxLevel);
      grayLut[i] = q < 0 ? 0 : q > 15 ? 15 : q;
    }
  }
}

async function clearGlassPage() {
  frameRevision++;
  hasDisplayedFrame = false;
  if (!sdkReady) return;
  try {
    await gm.display.createPage();
  } catch {}
}

function encodeBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(s);
}

function decodeBase64(str) {
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

function saveKey(name) {
  return 'snes-sram-' + name.toLowerCase().replace(/[^a-z0-9가-힣]+/g, '_');
}

async function storageGet(key) {
  try {
    const item = await gm.storage.get(key);
    if (item !== undefined && item !== null) return item?.value ?? item;
  } catch {}
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
}

async function storageSet(key, value) {
  try {
    await gm.storage.set(key, { value, updatedAt: Date.now() });
    return;
  } catch {}
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {}
}

function updateVolumeGain() {
  if (!gainNode) return;
  const target = settings.muted ? 0 : Math.max(0, Math.min(1, settings.volume / 100));
  gainNode.gain.setTargetAtTime(target, audio.currentTime, 0.01);
}

function syncSettingsUI() {
  resolutionSelect.value = settings.resolution;
  intervalSelect.value = String(settings.displayIntervalMs);
  displayModeSelect.value = settings.displayMode;
  brightnessRange.value = String(settings.brightness);
  brightnessValEl.textContent = `${settings.brightness}%`;
  volumeRange.value = String(settings.volume);
  muteBtn.textContent = settings.muted || settings.volume === 0 ? '🔇' : '🔊';
  muteBtn.classList.toggle('active-toggle', settings.muted);
}

async function loadSettings() {
  const saved = await storageGet(SETTINGS_KEY);
  if (saved && typeof saved === 'object') {
    if (saved.resolution && RESOLUTION_PRESETS[saved.resolution]) {
      settings.resolution = saved.resolution;
    }
    if ([0, 33, 50, 80].includes(Number(saved.displayIntervalMs))) {
      settings.displayIntervalMs = Number(saved.displayIntervalMs);
    }
    if (['ble1k', 'ble2k', 'ultra', 'fast', 'normal', 'contrast', 'dither'].includes(saved.displayMode)) {
      settings.displayMode = saved.displayMode;
    }
    if (typeof saved.brightness === 'number' && Number.isFinite(saved.brightness)) {
      settings.brightness = Math.max(10, Math.min(100, Math.round(saved.brightness / 5) * 5));
    }
    if (typeof saved.volume === 'number' && Number.isFinite(saved.volume)) {
      settings.volume = Math.max(0, Math.min(100, Math.round(saved.volume)));
    }
    if (typeof saved.muted === 'boolean') {
      settings.muted = saved.muted;
    }
  }
  applyResolutionPreset(settings.resolution);
  rebuildGrayLut();
  syncSettingsUI();

  const recent = await storageGet(RECENT_KEY);
  if (recent && typeof recent === 'object' && recent.name) {
    const when = recent.updatedAt ? new Date(recent.updatedAt).toLocaleString('en-US') : '';
    recentInfoEl.textContent = `Recent: ${recent.name}${when ? ` (${when})` : ''}`;
  }
}

function persistSettings() {
  void storageSet(SETTINGS_KEY, { ...settings });
}

async function initAudio() {
  if (audio) {
    updateVolumeGain();
    return;
  }
  audio = new AudioContext({ sampleRate: 32000, latencyHint: 'interactive' });
  gainNode = audio.createGain();
  gainNode.gain.value = settings.muted ? 0 : settings.volume / 100;
  gainNode.connect(audio.destination);

  if (audio.audioWorklet) {
    try {
      await audio.audioWorklet.addModule('./audio-worklet.js');
      audioNode = new AudioWorkletNode(audio, 'snes-audio');
      audioNode.connect(gainNode);
      audioWorklet = true;
      return;
    } catch {}
  }

  audioNode = audio.createScriptProcessor(2048, 0, 2);
  audioNode.onaudioprocess = (e) => {
    const l = e.outputBuffer.getChannelData(0);
    const r = e.outputBuffer.getChannelData(1);
    if (!audioPrimed) {
      for (let i = 0; i < l.length; i++) {
        audioLastL *= 0.9;
        audioLastR *= 0.9;
        l[i] = audioLastL;
        r[i] = audioLastR;
      }
      return;
    }
    for (let i = 0; i < l.length; i++) {
      if (audioRead !== audioWrite) {
        const sl = audioRingL[audioRead];
        const sr = audioRingR[audioRead];
        audioRead = (audioRead + 1) & AUDIO_MASK;
        audioLastL = sl;
        audioLastR = sr;
        l[i] = sl;
        r[i] = sr;
      } else {
        audioPrimed = false;
        audioLastL *= 0.92;
        audioLastR *= 0.92;
        l[i] = audioLastL;
        r[i] = audioLastR;
      }
    }
  };
  audioNode.connect(gainNode);
}

function resetAudioBuffer() {
  audioRead = 0;
  audioWrite = 0;
  audioLastL = 0;
  audioLastR = 0;
  audioPrimed = false;
  if (audioWorklet && audioNode?.port) {
    audioNode.port.postMessage({ type: 'reset' });
  }
}

function queueAudio() {
  if (!audioNode) return;
  const samples = snes.getAudioSamples?.();
  if (!samples) return;

  if (audioWorklet) {
    audioNode.port.postMessage(
      { left: samples.left.buffer, right: samples.right.buffer },
      [samples.left.buffer, samples.right.buffer],
    );
    return;
  }

  const len = Math.min(samples.left.length, samples.right.length);
  for (let i = 0; i < len; i++) {
    audioRingL[audioWrite] = samples.left[i];
    audioRingR[audioWrite] = samples.right[i];
    audioWrite = (audioWrite + 1) & AUDIO_MASK;
    if (audioWrite === audioRead) audioRead = (audioRead + 1) & AUDIO_MASK;
  }
  const queued = (audioWrite - audioRead) & AUDIO_MASK;
  if (queued > AUDIO_MAX_BUFFERED) {
    audioRead = (audioWrite - AUDIO_MAX_BUFFERED) & AUDIO_MASK;
  }
  if (!audioPrimed && queued >= AUDIO_PREBUFFER) {
    audioPrimed = true;
  }
}

async function saveSram(manual = false) {
  if (!currentRom || !snes.mmu?.sram) return;
  const value = encodeBase64(snes.mmu.sram);
  await storageSet(saveKey(currentRom), value);
  if (manual) {
    const time = new Date().toLocaleTimeString('en-US', { hour12: false });
    setStatus(`SRAM saved: ${currentRom} (${time})`);
  }
}

async function restoreSram() {
  if (!currentRom || !snes.mmu?.sram) return;
  const value = await storageGet(saveKey(currentRom));
  if (typeof value === 'string' && value.length > 0) {
    try {
      const data = decodeBase64(value);
      snes.mmu.sram.fill(0);
      snes.mmu.sram.set(data.subarray(0, snes.mmu.sram.length));
      setStatus(`Auto-save restored: ${currentRom}`);
    } catch {}
  }
}

function captureGray4(out) {
  const src = snes.ppu.frameBuffer;
  const { width, height, stride, bx, by } = activeGeo;
  const mode = settings.displayMode;

  // 4x4 macroblock upscaling: sample 120x84 or 112x84 -> expand 4x to full screen
  // 3 duplicated rows compress to ~5 bytes in LZ4!
  if (bx === 4 && by === 4 && mode !== 'dither') {
    for (let y = 0; y < height; y += 4) {
      const rowOff = srcYMap[y];
      const dstOff = y * stride;
      for (let x = 0; x < width; x += 4) {
        const v = src[rowOff + srcXMap[x]];
        const lum = ((v & 255) * 77 + ((v >> 8) & 255) * 150 + ((v >> 16) & 255) * 29) >> 8;
        const p = grayLut[lum];
        const byte = (p << 4) | p;
        const col = dstOff + (x >> 1);
        out[col] = byte;
        out[col + 1] = byte;
      }
      const end = dstOff + stride;
      if (y + 1 < height) out.copyWithin((y + 1) * stride, dstOff, end);
      if (y + 2 < height) out.copyWithin((y + 2) * stride, dstOff, end);
      if (y + 3 < height) out.copyWithin((y + 3) * stride, dstOff, end);
    }
    return;
  }

  // 2x2 macroblock upscaling (also used for ble1k/ble2k on 1x1 preset)
  if ((bx === 2 && by === 2 && mode !== 'dither') || mode === 'ble1k' || mode === 'ble2k') {
    for (let y = 0; y < height; y += 2) {
      const rowOff = srcYMap[y];
      const dstOff = y * stride;
      for (let x = 0; x < width; x += 2) {
        const v = src[rowOff + srcXMap[x]];
        const lum = ((v & 255) * 77 + ((v >> 8) & 255) * 150 + ((v >> 16) & 255) * 29) >> 8;
        const p = grayLut[lum];
        out[dstOff + (x >> 1)] = (p << 4) | p;
      }
      if (y + 1 < height) {
        out.copyWithin((y + 1) * stride, dstOff, dstOff + stride);
      }
    }
    return;
  }

  if (mode !== 'dither') {
    for (let y = 0; y < height; y++) {
      const rowOff = srcYMap[y];
      const dstOff = y * stride;
      for (let x = 0; x < width; x += 2) {
        const v0 = src[rowOff + srcXMap[x]];
        const v1 = src[rowOff + srcXMap[x + 1]];
        const l0 = ((v0 & 255) * 77 + ((v0 >> 8) & 255) * 150 + ((v0 >> 16) & 255) * 29) >> 8;
        const l1 = ((v1 & 255) * 77 + ((v1 >> 8) & 255) * 150 + ((v1 >> 16) & 255) * 29) >> 8;
        out[dstOff + (x >> 1)] = (grayLut[l0] << 4) | grayLut[l1];
      }
    }
    return;
  }

  const brightScale = (settings.brightness / 100) * 15 / 255;
  for (let y = 0; y < height; y++) {
    const rowOff = srcYMap[y];
    const dstOff = y * stride;
    const bayerRow = (y & 3) << 2;
    for (let x = 0; x < width; x += 2) {
      const v0 = src[rowOff + srcXMap[x]];
      const v1 = src[rowOff + srcXMap[x + 1]];
      const l0 = ((v0 & 255) * 77 + ((v0 >> 8) & 255) * 150 + ((v0 >> 16) & 255) * 29) >> 8;
      const l1 = ((v1 & 255) * 77 + ((v1 >> 8) & 255) * 150 + ((v1 >> 16) & 255) * 29) >> 8;
      let p0 = Math.round(l0 * brightScale + BAYER4[bayerRow | (x & 3)]);
      let p1 = Math.round(l1 * brightScale + BAYER4[bayerRow | ((x + 1) & 3)]);
      if (p0 < 0) p0 = 0; else if (p0 > 15) p0 = 15;
      if (p1 < 0) p1 = 0; else if (p1 > 15) p1 = 15;
      out[dstOff + (x >> 1)] = (p0 << 4) | p1;
    }
  }
}

function packRegion(minRow, maxRow, minCol, maxCol) {
  const { x, y, stride } = activeGeo;
  const dirtyStride = maxCol - minCol + 1;
  const dirtyW = dirtyStride << 1;
  const dirtyH = maxRow - minRow + 1;
  const dirtyX = x + (minCol << 1);
  const dirtyY = y + minRow;

  if (dirtyStride === stride) {
    return {
      minRow,
      maxRow,
      minCol,
      maxCol,
      x: dirtyX,
      y: dirtyY,
      width: dirtyW,
      height: dirtyH,
      stride: dirtyStride,
      pixels: capturedFrame.subarray(minRow * stride, (maxRow + 1) * stride),
    };
  }

  let dst = 0;
  for (let r = minRow; r <= maxRow; r++) {
    const srcOff = r * stride + minCol;
    dirtyBuf.set(capturedFrame.subarray(srcOff, srcOff + dirtyStride), dst);
    dst += dirtyStride;
  }
  return {
    minRow,
    maxRow,
    minCol,
    maxCol,
    x: dirtyX,
    y: dirtyY,
    width: dirtyW,
    height: dirtyH,
    stride: dirtyStride,
    pixels: dirtyBuf.subarray(0, dst),
  };
}

function computeDirtyRegion() {
  const { height, stride, bx, by } = activeGeo;
  if (!hasDisplayedFrame) {
    return packRegion(0, height - 1, 0, stride - 1);
  }

  const stepR = settings.displayMode === 'dither' ? 1 : by;
  const stepC = settings.displayMode === 'dither' ? 1 : Math.max(1, bx >> 1);
  let minRow = height;
  let maxRow = -1;
  let minCol = stride;
  let maxCol = -1;
  for (let r = 0; r < height; r += stepR) {
    const rowOff = r * stride;
    for (let c = 0; c < stride; c += stepC) {
      if (capturedFrame[rowOff + c] !== displayedFrame[rowOff + c]) {
        if (r < minRow) minRow = r;
        const rEnd = Math.min(height - 1, r + stepR - 1);
        if (rEnd > maxRow) maxRow = rEnd;
        if (c < minCol) minCol = c;
        const cEnd = Math.min(stride - 1, c + stepC - 1);
        if (cEnd > maxCol) maxCol = cEnd;
      }
    }
  }
  if (maxRow < minRow) return null;
  return packRegion(minRow, maxRow, minCol, maxCol);
}

function compressLz4(input) {
  lz4Dict.fill(-1);
  let outPos = 0;
  let anchor = 0;
  let pos = 0;
  const inputLen = input.length;
  const limit = inputLen - 12;
  const matchLimit = inputLen - 5;

  while (pos <= limit) {
    const seq = (input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24)) >>> 0;
    const slot = (Math.imul(seq, 2654435761) >>> 16) & 65535;
    const match = lz4Dict[slot];
    lz4Dict[slot] = pos;
    if (
      match < 0 ||
      pos - match > 65535 ||
      input[match] !== input[pos] ||
      input[match + 1] !== input[pos + 1] ||
      input[match + 2] !== input[pos + 2] ||
      input[match + 3] !== input[pos + 3]
    ) {
      pos++;
      continue;
    }
    let ml = 4;
    while (pos + ml < matchLimit && input[match + ml] === input[pos + ml]) ml++;

    const lit = pos - anchor;
    const enc = ml - 4;
    lz4Out[outPos++] = (lit < 15 ? lit : 15) << 4 | (enc < 15 ? enc : 15);
    if (lit >= 15) {
      let n = lit - 15;
      while (n >= 255) {
        lz4Out[outPos++] = 255;
        n -= 255;
      }
      lz4Out[outPos++] = n;
    }
    lz4Out.set(input.subarray(anchor, pos), outPos);
    outPos += lit;
    const dist = pos - match;
    lz4Out[outPos++] = dist & 255;
    lz4Out[outPos++] = dist >>> 8;
    if (enc >= 15) {
      let n = enc - 15;
      while (n >= 255) {
        lz4Out[outPos++] = 255;
        n -= 255;
      }
      lz4Out[outPos++] = n;
    }
    pos += ml;
    anchor = pos;
  }

  const rem = inputLen - anchor;
  lz4Out[outPos++] = (rem < 15 ? rem : 15) << 4;
  if (rem >= 15) {
    let n = rem - 15;
    while (n >= 255) {
      lz4Out[outPos++] = 255;
      n -= 255;
    }
    lz4Out[outPos++] = n;
  }
  lz4Out.set(input.subarray(anchor), outPos);
  return lz4Out.subarray(0, outPos + rem);
}

async function sendGlassRegion(region) {
  const budget = settings.displayMode === 'ble1k' ? 1024 : settings.displayMode === 'ble2k' ? 2048 : 0;
  let target = region;
  let lz = compressLz4(target.pixels);

  // CBR budget rate-control: if compressed payload exceeds 1KB/2KB budget, slice into a sub-band
  if (budget > 0 && lz.length > budget && target.height > 16) {
    const align = Math.max(2, activeGeo.by);
    let sliceRows = Math.max(align * 2, Math.floor((target.height * budget) / lz.length));
    sliceRows = Math.floor(sliceRows / align) * align;
    if (sliceRows >= target.height) sliceRows = Math.max(align * 2, Math.floor((target.height >> 1) / align) * align);
    let startRow = bandCursor;
    if (startRow < target.minRow || startRow > target.maxRow) startRow = target.minRow;
    let endRow = Math.min(target.maxRow, startRow + sliceRows - 1);
    target = packRegion(startRow, endRow, target.minCol, target.maxCol);
    lz = compressLz4(target.pixels);
    if (lz.length > budget && target.height > align * 2) {
      const halfRows = Math.max(align * 2, Math.floor((target.height >> 1) / align) * align);
      endRow = Math.min(target.maxRow, startRow + halfRows - 1);
      target = packRegion(startRow, endRow, target.minCol, target.maxCol);
      lz = compressLz4(target.pixels);
    }
    bandCursor = endRow + 1 > region.maxRow ? 0 : endRow + 1;
  } else {
    bandCursor = 0;
  }

  const geo = {
    x: target.x,
    y: target.y,
    width: target.width,
    height: target.height,
    stride: target.stride,
  };
  const payload = target.pixels;
  let sentBytes = payload.length;
  if (lz.length + 14 < payload.length + 10) {
    sentBytes = lz.length;
    await gm.display.updateImageLz4({ ...geo, decodedSize: payload.length, dataBase64: encodeBase64(lz) });
  } else {
    await gm.display.updateImage({ ...geo, dataBase64: encodeBase64(payload) });
  }
  return { sentBytes, target };
}

async function displayFrame(region) {
  const rev = frameRevision;
  sending = true;
  try {
    const { sentBytes, target } = await sendGlassRegion(region);
    if (rev !== frameRevision) return;
    const { height, stride, bytes } = activeGeo;
    const isFull =
      target.minRow === 0 &&
      target.maxRow === height - 1 &&
      target.minCol === 0 &&
      target.maxCol === stride - 1;
    if (isFull) {
      [displayedFrame, capturedFrame] = [capturedFrame, displayedFrame];
      hasDisplayedFrame = true;
    } else {
      // Commit ONLY the exact ACKed rows/cols so sliced bands leave zero remnants
      if (!hasDisplayedFrame) {
        displayedFrame.fill(0, 0, bytes);
        hasDisplayedFrame = true;
      }
      for (let r = target.minRow; r <= target.maxRow; r++) {
        const off = r * stride + target.minCol;
        displayedFrame.set(capturedFrame.subarray(off, off + target.stride), off);
      }
    }
    glassFramesSent++;
    glassBytesSent += sentBytes;
  } catch {
    if (rev === frameRevision) hasDisplayedFrame = false;
  } finally {
    sending = false;
  }
}

function trySendGlass(now) {
  if (!sdkReady || sending || !hasRenderedFrame) return;
  if (settings.displayIntervalMs > 0 && now - lastDisplayAt < settings.displayIntervalMs) return;
  lastDisplayAt = now;
  captureGray4(capturedFrame);
  const region = computeDirtyRegion();
  if (region) void displayFrame(region);
}

function forceGlassRefresh() {
  frameRevision++;
  hasDisplayedFrame = false;
  if (currentRomBytes && hasRenderedFrame) {
    trySendGlass(performance.now());
  }
}

function pollGamepad() {
  const pads = navigator.getGamepads?.();
  if (!pads) {
    gamepadMask = 0;
    hudPadEl.classList.add('hidden');
    return;
  }
  let mask = 0;
  let connected = false;
  for (const pad of pads) {
    if (!pad || !pad.connected) continue;
    connected = true;
    const b = pad.buttons;
    const ax = pad.axes?.[0] ?? 0;
    const ay = pad.axes?.[1] ?? 0;
    if (b[12]?.pressed || ay < -0.35) mask |= 2048; // Up
    if (b[13]?.pressed || ay > 0.35) mask |= 1024;  // Down
    if (b[14]?.pressed || ax < -0.35) mask |= 512;  // Left
    if (b[15]?.pressed || ax > 0.35) mask |= 256;   // Right
    if (b[0]?.pressed) mask |= 128;    // B
    if (b[1]?.pressed) mask |= 32768;  // A
    if (b[2]?.pressed) mask |= 64;     // Y
    if (b[3]?.pressed) mask |= 16384;  // X
    if (b[4]?.pressed) mask |= 32;     // L
    if (b[5]?.pressed) mask |= 16;     // R
    if (b[8]?.pressed) mask |= 8192;   // SELECT
    if (b[9]?.pressed) mask |= 4096;   // START
  }
  gamepadMask = mask;
  hudPadEl.classList.toggle('hidden', !connected);
  if (connected) hudPadEl.classList.add('ok');
}

function applyJoypadState() {
  const combined = touchMask | keyMask | gamepadMask;
  snes.mmu.joy1 = combined;
  for (const btn of padButtons) {
    const m = Number(btn.dataset.mask);
    btn.classList.toggle('active', (combined & m) !== 0);
  }
}

function recomputeTouchMask() {
  let m = 0;
  for (const mask of activePointers.values()) m |= mask;
  touchMask = m;
  applyJoypadState();
}

function recomputeKeyMask() {
  let m = 0;
  for (const code of pressedKeys) {
    if (KEY_TO_MASK[code]) m |= KEY_TO_MASK[code];
  }
  keyMask = m;
  applyJoypadState();
}

function updateControlsEnabled() {
  const hasRom = Boolean(currentRomBytes);
  pauseBtn.disabled = !hasRom;
  resetBtn.disabled = !hasRom;
  speedBtn.disabled = !hasRom;
  saveBtn.disabled = !hasRom;
  pauseBtn.textContent = paused ? 'Resume' : 'Pause';
  pauseBtn.classList.toggle('active-toggle', paused);
  speedBtn.textContent = `${speedMultiplier}x`;
  speedBtn.classList.toggle('active-toggle', speedMultiplier > 1);
}

function setPaused(nextPaused, reason = '') {
  if (!currentRomBytes) return;
  paused = nextPaused;
  updateControlsEnabled();
  if (audio) {
    if (paused) void audio.suspend().catch(() => {});
    else void audio.resume().catch(() => {});
  }
  if (!paused) {
    lastRafAt = performance.now();
    frameAccumulator = 0;
    setStatus(`Running: ${currentRom} · Auto-save`);
    requestAnimationFrame(loop);
  } else {
    setStatus(reason || `Paused: ${currentRom}`);
  }
}

function loop(now) {
  if (!running || paused) return;

  pollGamepad();
  applyJoypadState();

  const dt = Math.min(100, Math.max(0, now - lastRafAt));
  lastRafAt = now;
  frameAccumulator += dt * speedMultiplier;

  let stepped = 0;
  let didRender = false;
  const maxSteps = speedMultiplier > 1 ? 4 : 2;
  while (frameAccumulator >= FRAME_MS && stepped < maxSteps) {
    // Run CPU+APU at full 60Hz for smooth audio, render PPU at 30Hz to halve main-thread load
    const skipRender = (ppuFrameCounter++ & 1) === 1;
    snes.frame(skipRender);
    queueAudio();
    if (!skipRender) {
      hasRenderedFrame = true;
      didRender = true;
    }
    frameAccumulator -= FRAME_MS;
    stepped++;
    fpsFrames++;
  }
  if (frameAccumulator > FRAME_MS * 2) frameAccumulator = 0;

  // Render phone preview canvas ONLY while Settings menu is open (saves phone CPU/battery during pad play)
  if (didRender && settingsOpen) {
    frameU32.set(snes.ppu.frameBuffer);
    ctx.putImageData(frameImageData, 0, 0);
  }

  // Send immediately whenever BLE is idle (zero-wait back-to-back pipelining)
  trySendGlass(now);

  const elapsed = now - fpsWindowStart;
  if (elapsed >= 500) {
    const emuFps = Math.round((fpsFrames * 1000) / elapsed);
    const glassFps = Math.round((glassFramesSent * 1000) / elapsed);
    const avgKb = glassFramesSent > 0 ? (glassBytesSent / glassFramesSent / 1024).toFixed(1) : '0.0';
    hudFpsEl.textContent = `EMU ${emuFps}fps`;
    hudFpsEl.classList.toggle('ok', emuFps >= 50);
    if (hasDisplayedFrame) {
      const glassText = `Glass ${glassFps}fps · ${avgKb}KB`;
      hudGlassEl.textContent = glassText;
      hudGlassEl.classList.toggle('ok', glassFps >= 18);
      glassLedEl.classList.add('on');
      padStatusEl.textContent = `${currentRom} · ${glassText}`;
    }
    fpsFrames = 0;
    glassFramesSent = 0;
    glassBytesSent = 0;
    fpsWindowStart = now;
  }

  requestAnimationFrame(loop);
}

async function loadRomBytes(bytes, name) {
  running = false;
  paused = false;
  hasRenderedFrame = false;
  ppuFrameCounter = 0;
  await saveSram(false);
  await clearGlassPage();

  currentRomBytes = new Uint8Array(bytes);
  currentRom = name;
  resetAudioBuffer();

  snes.loadRom(currentRomBytes);
  await restoreSram();

  clearInterval(saveTimer);
  saveTimer = setInterval(() => void saveSram(false), 5000);

  await initAudio();
  await audio.resume();

  const updatedAt = Date.now();
  void storageSet(RECENT_KEY, { name, updatedAt });
  recentInfoEl.textContent = `Recent: ${name} (${new Date(updatedAt).toLocaleString('en-US')})`;

  running = true;
  lastRafAt = performance.now();
  frameAccumulator = 0;
  fpsFrames = 0;
  glassFramesSent = 0;
  glassBytesSent = 0;
  fpsWindowStart = lastRafAt;
  updateControlsEnabled();
  setStatus(`Running: ${name} · Auto-save`);
  setSettingsOpen(false);
  requestAnimationFrame(loop);
}

async function readPicked(file) {
  const opened = await gm.files.openRead(file.fileId);
  const reader = opened.stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value) {
        chunks.push(part.value);
        total += part.value.byteLength;
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Settings modal open/close
openSettingsBtn.onclick = () => setSettingsOpen(true);
closeSettingsBtn.onclick = () => setSettingsOpen(false);

async function pickRomFlow() {
  try {
    setStatus('Selecting ROM file...');
    if (sdkReady && gm.files?.pick) {
      const result = await gm.files.pick({ extensions: ['smc', 'sfc'], allowMultiple: false });
      const file = result?.files?.[0];
      if (!file) {
        setStatus(currentRom ? `Running: ${currentRom}` : 'ROM selection canceled');
        return;
      }
      setStatus(`Loading ROM: ${file.name}`);
      await loadRomBytes(await readPicked(file), file.name);
      return;
    }
    romFileInput.value = '';
    romFileInput.click();
  } catch (e) {
    setStatus(`ROM pick failed: ${e?.message ?? e}`);
  }
}

// Button handlers
pickRomBtn.onclick = pickRomFlow;
padPickRomBtn.onclick = pickRomFlow;

romFileInput.onchange = async () => {
  const file = romFileInput.files?.[0];
  if (!file) return;
  try {
    setStatus(`Loading ROM: ${file.name}`);
    const buf = new Uint8Array(await file.arrayBuffer());
    await loadRomBytes(buf, file.name);
  } catch (e) {
    setStatus(`ROM load failed: ${e?.message ?? e}`);
  }
};

pauseBtn.onclick = () => setPaused(!paused);

resetBtn.onclick = async () => {
  if (!currentRomBytes) return;
  await saveSram(false);
  await clearGlassPage();
  resetAudioBuffer();
  snes.reset();
  if (paused) setPaused(false);
  setStatus(`Reset complete: ${currentRom}`);
};

speedBtn.onclick = () => {
  speedMultiplier = speedMultiplier === 1 ? 2 : 1;
  updateControlsEnabled();
};

saveBtn.onclick = () => void saveSram(true);

resolutionSelect.onchange = async () => {
  settings.resolution = resolutionSelect.value;
  applyResolutionPreset(settings.resolution);
  persistSettings();
  await clearGlassPage();
  forceGlassRefresh();
};

intervalSelect.onchange = () => {
  settings.displayIntervalMs = Number(intervalSelect.value) || 0;
  persistSettings();
};

displayModeSelect.onchange = () => {
  settings.displayMode = displayModeSelect.value;
  rebuildGrayLut();
  persistSettings();
  forceGlassRefresh();
};

brightnessRange.oninput = () => {
  settings.brightness = Number(brightnessRange.value);
  brightnessValEl.textContent = `${settings.brightness}%`;
  rebuildGrayLut();
  persistSettings();
  forceGlassRefresh();
};

muteBtn.onclick = async () => {
  settings.muted = !settings.muted;
  syncSettingsUI();
  persistSettings();
  if (audio) updateVolumeGain();
};

volumeRange.oninput = () => {
  settings.volume = Number(volumeRange.value);
  if (settings.volume > 0 && settings.muted) settings.muted = false;
  syncSettingsUI();
  persistSettings();
  if (audio) updateVolumeGain();
};

toneBtn.onclick = async () => {
  await initAudio();
  await audio.resume();
  const osc = audio.createOscillator();
  osc.frequency.value = 440;
  osc.connect(gainNode);
  osc.start();
  osc.stop(audio.currentTime + 0.25);
};

// Multi-touch pointer controls
for (const button of padButtons) {
  const mask = Number(button.dataset.mask);
  const press = (e) => {
    e.preventDefault();
    activePointers.set(e.pointerId, mask);
    button.setPointerCapture?.(e.pointerId);
    navigator.vibrate?.(8);
    recomputeTouchMask();
  };
  const release = (e) => {
    e.preventDefault();
    if (activePointers.delete(e.pointerId)) recomputeTouchMask();
  };
  button.addEventListener('pointerdown', press);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
}

// Physical keyboard controls
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    e.preventDefault();
    setSettingsOpen(!settingsOpen);
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'SELECT' || tag === 'INPUT') return;
  if (e.code === 'Space' && currentRomBytes) {
    e.preventDefault();
    setPaused(!paused);
    return;
  }
  if (KEY_TO_MASK[e.code]) {
    e.preventDefault();
    if (!pressedKeys.has(e.code)) {
      pressedKeys.add(e.code);
      recomputeKeyMask();
    }
  }
});

window.addEventListener('keyup', (e) => {
  if (pressedKeys.delete(e.code)) {
    e.preventDefault();
    recomputeKeyMask();
  }
});

window.addEventListener('blur', () => {
  activePointers.clear();
  pressedKeys.clear();
  touchMask = 0;
  keyMask = 0;
  applyJoypadState();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    void saveSram(false);
    if (running && !paused) {
      pausedByVisibility = true;
      setPaused(true, `Background paused: ${currentRom}`);
    }
  } else if (pausedByVisibility) {
    pausedByVisibility = false;
    setPaused(false);
  }
});

window.addEventListener('pagehide', () => {
  clearInterval(saveTimer);
  void saveSram(false);
});

// Try native Screen Orientation lock to landscape (CSS fallback handles portrait-locked WebViews)
function tryLockLandscape() {
  try {
    const p = screen.orientation?.lock?.('landscape');
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {}
}
window.addEventListener('pointerdown', tryLockLandscape, { once: true, passive: true });

// SDK & settings bootstrap
(async () => {
  tryLockLandscape();
  await loadSettings();
  updateControlsEnabled();
  try {
    await gm.ready();
    sdkReady = true;
    await clearGlassPage();
    let info = null;
    try {
      info = await gm.device.getInfo();
    } catch {}
    const connected = Boolean(
      info?.connected || info?.transport === 'studio' || info?.transport === 'desktop-simulator',
    );
    hudGlassEl.textContent = connected ? 'Glass Connected' : 'Glass Standby';
    hudGlassEl.classList.toggle('ok', connected);
    glassLedEl.classList.toggle('on', connected);
    setStatus(
      connected
        ? 'Glass Ready · Tap ROM to load'
        : 'MemoMind Connected · Tap ROM to load',
    );
  } catch (e) {
    setStatus(`SDK init failed (Local mode): ${e?.message ?? e}`);
  }
})();
