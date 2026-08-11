/** Reliable phone recording via Web Audio PCM → WAV (avoids flaky MediaRecorder on Galaxy). */

export type WavRecorderHandle = {
  start: () => void;
  stop: () => Promise<Blob>;
  discard: () => void;
  getElapsedSec: () => number;
};

const writeString = (view: DataView, offset: number, value: string) => {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
};

export const encodeWavBlob = (samples: Float32Array, sampleRate: number) => {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
};

const mergeFloat32 = (chunks: Float32Array[]) => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    merged.set(chunk, offset);
    offset += chunk.length;
  });
  return merged;
};

/** ~12kHz keeps ~4 min mono 16-bit under the ~4MB upload budget. */
export const PHONE_WAV_SAMPLE_RATE = 12_000;

export const createWavRecorder = async (
  options?: { sampleRate?: number }
): Promise<WavRecorderHandle> => {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("getUserMedia is not supported");
  }

  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("AudioContext is not supported");
  }

  const targetRate = options?.sampleRate ?? PHONE_WAV_SAMPLE_RATE;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1
      }
    });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  }

  const ctx = new AudioCtx({ sampleRate: targetRate });
  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessor is deprecated but still the most compatible path on Galaxy Chrome.
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0;

  const chunks: Float32Array[] = [];
  let startedAt = 0;
  let recording = false;

  processor.onaudioprocess = (event) => {
    if (!recording) {
      return;
    }
    const input = event.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(input));
  };

  source.connect(processor);
  processor.connect(mute);
  mute.connect(ctx.destination);

  const discard = () => {
    recording = false;
    try {
      processor.disconnect();
      source.disconnect();
      mute.disconnect();
    } catch {
      // ignore
    }
    stream.getTracks().forEach((track) => track.stop());
    void ctx.close();
  };

  return {
    start: () => {
      chunks.length = 0;
      recording = true;
      startedAt = Date.now();
    },
    getElapsedSec: () => (startedAt ? Math.max(1, Math.round((Date.now() - startedAt) / 1000)) : 0),
    stop: async () => {
      recording = false;
      // Let the last process callback flush.
      await new Promise((resolve) => window.setTimeout(resolve, 80));
      const samples = mergeFloat32(chunks);
      const blob = encodeWavBlob(samples, ctx.sampleRate || targetRate);
      discard();
      return blob;
    },
    discard
  };
};
