import { analyseImage } from '../analysis/image.js';
import { deriveFeel } from '../analysis/feel.js';
import { pickVoicing } from '../music/voicing.js';
import { renderToBuffer, encodeWAV } from './export.js';
import type { Mode } from './engine.js';

export interface BatchItem {
  file: File;
  status: 'pending' | 'analysing' | 'rendering' | 'done' | 'error';
  error?: string;
}

function concatBuffers(buffers: AudioBuffer[]): AudioBuffer {
  const sr = buffers[0].sampleRate;
  const nc = buffers[0].numberOfChannels;
  const totalLen = buffers.reduce((sum, b) => sum + b.length, 0);
  const out = new AudioBuffer({ numberOfChannels: nc, length: totalLen, sampleRate: sr });
  let offset = 0;
  for (const buf of buffers) {
    for (let ch = 0; ch < nc; ch++) {
      out.copyToChannel(buf.getChannelData(ch), ch, offset);
    }
    offset += buf.length;
  }
  return out;
}

export async function batchExportWAV(
  items: BatchItem[],
  mode: Mode,
  durationSecs: number,
  onItemStart: (index: number) => void,
  onItemProgress: (index: number, pct: number) => void,
  onItemDone: (index: number) => void,
  onItemError: (index: number, msg: string) => void,
): Promise<Blob> {
  const buffers: AudioBuffer[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      onItemStart(i);

      const { profile } = await analyseImage(item.file);
      const feel = deriveFeel(profile);
      const voicing = pickVoicing(feel, profile);

      const buf = await renderToBuffer(profile, feel, voicing, mode, durationSecs, pct => {
        onItemProgress(i, pct);
      });
      buffers.push(buf);
      onItemDone(i);
    } catch (err) {
      onItemError(i, (err as Error).message);
    }
  }

  if (buffers.length === 0) throw new Error('No images rendered successfully.');
  const combined = buffers.length === 1 ? buffers[0] : concatBuffers(buffers);
  return encodeWAV(combined);
}
