import * as Tone from 'tone';
import { analyseImage } from './analysis/image.js';
import { deriveFeel } from './analysis/feel.js';
import { pickVoicing } from './music/voicing.js';
import { buildSourceBuffer } from './audio/source.js';
import { TerraSonicEngine, type Mode } from './audio/engine.js';
import { exportWAV } from './audio/export.js';
import { batchExportWAV, type BatchItem } from './audio/batchExport.js';
import { updateUI, showImagePreview, setAnalyser, type UIState } from './ui/ui.js';
import type { ImageProfile } from './analysis/image.js';
import type { Feel } from './analysis/feel.js';
import type { Voicing } from './music/voicing.js';

const engine = new TerraSonicEngine();

const state: UIState = {
  status: 'Drop a nature photograph to begin.',
  profile: null,
  feel: null,
  voicing: null,
  mode: 'stillness',
  playing: false,
  exporting: false,
  exportProgress: 0,
};

let currentProfile: ImageProfile | null = null;
let currentFeel: Feel | null = null;
let currentVoicing: Voicing | null = null;
let currentSourceBuffer: AudioBuffer | null = null;

function render() {
  updateUI(state);
}

render();

// --- Drop zone ---
const dropZone = document.getElementById('drop-zone')!;
const fileInput = document.getElementById('file-input') as HTMLInputElement;

dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer?.files[0];
  if (file && file.type.startsWith('image/')) handleFile(file);
});
dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) handleFile(file);
});

async function handleFile(file: File) {
  state.status = 'Analysing image…';
  state.profile = null;
  state.feel = null;
  state.voicing = null;
  render();

  if (state.playing) {
    await engine.stop();
    state.playing = false;
    setAnalyser(null);
  }

  showImagePreview(file);

  try {
    const { profile } = await analyseImage(file);
    currentProfile = profile;

    const feel = deriveFeel(profile);
    currentFeel = feel;
    currentVoicing = pickVoicing(feel, profile);

    state.profile = profile;
    state.feel = feel;
    state.voicing = currentVoicing;
    state.status = 'Image analysed. Ready to play.';
    render();

    // Pre-build source buffer in background
    state.status = 'Building source tones…';
    render();
    currentSourceBuffer = await buildSourceBuffer(profile);
    state.status = 'Ready. Press Generate & Play.';
    render();
  } catch (err) {
    state.status = `Error: ${(err as Error).message}`;
    render();
  }
}

// --- Mode toggle ---
document.getElementById('mode-stillness')?.addEventListener('click', () => {
  state.mode = 'stillness';
  render();
});
document.getElementById('mode-motion')?.addEventListener('click', () => {
  state.mode = 'motion';
  render();
});

// --- Play ---
document.getElementById('btn-play')?.addEventListener('click', async () => {
  if (!currentProfile || !currentFeel || !currentVoicing || !currentSourceBuffer) return;
  state.status = 'Starting engine…';
  state.playing = true;
  render();

  try {
    await Tone.start();
    const durationSecs = 180; // 3-minute cycle
    await engine.init(currentProfile, currentFeel, currentVoicing, state.mode, currentSourceBuffer, durationSecs);

    // Connect analyser for viz
    const ctx = Tone.getContext().rawContext as AudioContext;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.8;
    // Tap into destination
    ctx.destination.addEventListener('connect' as never, () => {});
    setAnalyser(analyser);

    state.status = currentProfile.desc
      ? `Playing: "${currentProfile.desc}"`
      : 'Playing…';
    render();
  } catch (err) {
    state.status = `Engine error: ${(err as Error).message}`;
    state.playing = false;
    render();
  }
});

// --- Stop ---
document.getElementById('btn-stop')?.addEventListener('click', async () => {
  await engine.stop();
  state.playing = false;
  setAnalyser(null);
  state.status = 'Stopped.';
  render();
});

// --- Batch export ---
let batchItems: BatchItem[] = [];
let batchRendering = false;

const batchPanel = document.getElementById('batch-panel')!;
const batchQueue = document.getElementById('batch-queue')!;
const batchControls = document.getElementById('batch-controls') as HTMLElement;
const batchInput = document.getElementById('batch-input') as HTMLInputElement;
const batchDropZone = document.getElementById('batch-drop-zone')!;

document.getElementById('btn-batch-toggle')?.addEventListener('click', () => {
  batchPanel.classList.toggle('open');
});

function renderBatchQueue() {
  batchQueue.innerHTML = batchItems.map((item, i) => `
    <div class="batch-item" id="batch-item-${i}">
      <span class="batch-item-name" title="${item.file.name}">${item.file.name}</span>
      <span class="batch-status ${item.status}" id="batch-status-${i}">${item.status}</span>
      <span class="batch-item-pct" id="batch-pct-${i}"></span>
      ${item.status === 'pending' ? `<button class="batch-item-remove" data-idx="${i}">✕</button>` : ''}
    </div>
  `).join('');

  batchQueue.querySelectorAll('.batch-item-remove').forEach(btn => {
    btn.addEventListener('click', e => {
      const idx = parseInt((e.currentTarget as HTMLElement).dataset.idx!);
      batchItems.splice(idx, 1);
      renderBatchQueue();
      syncBatchControls();
    });
  });
}

function syncBatchControls() {
  batchControls.style.display = batchItems.length > 0 ? '' : 'none';
  const renderBtn = document.getElementById('btn-batch-render') as HTMLButtonElement;
  if (renderBtn) renderBtn.disabled = batchRendering;
}

function addBatchFiles(files: FileList | File[]) {
  const arr = Array.from(files).filter(f => f.type.startsWith('image/'));
  for (const f of arr) {
    if (!batchItems.find(it => it.file.name === f.name && it.file.size === f.size)) {
      batchItems.push({ file: f, status: 'pending' });
    }
  }
  renderBatchQueue();
  syncBatchControls();
}

batchInput.addEventListener('change', () => {
  if (batchInput.files) addBatchFiles(batchInput.files);
  batchInput.value = '';
});

batchDropZone.addEventListener('dragover', e => { e.preventDefault(); batchDropZone.classList.add('drag-over'); });
batchDropZone.addEventListener('dragleave', () => batchDropZone.classList.remove('drag-over'));
batchDropZone.addEventListener('drop', e => {
  e.preventDefault();
  batchDropZone.classList.remove('drag-over');
  if (e.dataTransfer?.files) addBatchFiles(e.dataTransfer.files);
});

document.getElementById('btn-batch-render')?.addEventListener('click', async () => {
  if (batchRendering || batchItems.length === 0) return;
  batchRendering = true;
  syncBatchControls();

  const durSelect = document.getElementById('batch-dur') as HTMLSelectElement;
  const durationSecs = parseInt(durSelect?.value ?? '60', 10);

  const snapshot = [...batchItems];

  try {
    const blob = await batchExportWAV(
      snapshot,
      state.mode,
      durationSecs,
      idx => {
        snapshot[idx].status = 'analysing';
        const el = document.getElementById(`batch-status-${idx}`);
        if (el) { el.textContent = 'analysing'; el.className = 'batch-status analysing'; }
      },
      (idx, pct) => {
        snapshot[idx].status = 'rendering';
        const statusEl = document.getElementById(`batch-status-${idx}`);
        if (statusEl) { statusEl.textContent = 'rendering'; statusEl.className = 'batch-status rendering'; }
        const pctEl = document.getElementById(`batch-pct-${idx}`);
        if (pctEl) pctEl.textContent = `${pct}%`;
      },
      idx => {
        snapshot[idx].status = 'done';
        const statusEl = document.getElementById(`batch-status-${idx}`);
        if (statusEl) { statusEl.textContent = 'done'; statusEl.className = 'batch-status done'; }
        const pctEl = document.getElementById(`batch-pct-${idx}`);
        if (pctEl) pctEl.textContent = '';
      },
      (idx, msg) => {
        snapshot[idx].status = 'error';
        snapshot[idx].error = msg;
        const statusEl = document.getElementById(`batch-status-${idx}`);
        if (statusEl) { statusEl.textContent = 'error'; statusEl.className = 'batch-status error'; }
      },
    );

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `terrasonic-batch-${Date.now()}.wav`;
    a.click();
    URL.revokeObjectURL(url);

    batchItems = [];
    renderBatchQueue();
  } catch (err) {
    state.status = `Batch failed: ${(err as Error).message}`;
    render();
  } finally {
    batchRendering = false;
    syncBatchControls();
  }
});

// --- Export ---
document.getElementById('btn-export')?.addEventListener('click', async () => {
  if (!currentProfile || !currentFeel || !currentVoicing) return;
  const durSelect = document.getElementById('export-dur') as HTMLSelectElement;
  const durationSecs = parseInt(durSelect?.value ?? '60', 10);

  state.exporting = true;
  state.exportProgress = 0;
  state.status = 'Rendering offline…';
  render();

  try {
    const blob = await exportWAV(
      currentProfile, currentFeel, currentVoicing, state.mode, durationSecs,
      pct => {
        state.exportProgress = pct;
        state.status = `Rendering… ${pct}%`;
        render();
      },
    );

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `terrasonic-${Date.now()}.wav`;
    a.click();
    URL.revokeObjectURL(url);
   
    state.status = 'Export complete.';
  } catch (err) {
    state.status = `Export failed: ${(err as Error).message}`;
  } finally {
    state.exporting = false;
    state.exportProgress = 0;
    render();
  }
});
