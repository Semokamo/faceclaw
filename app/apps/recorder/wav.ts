/**
 * WAV (RIFF) headers for the Recorder's 16 kHz mono PCM16, the format the glasses'
 * microphone delivers (voice-control.ts: 16 kHz mono S16LE).
 */
export const WAV_SAMPLE_RATE = 16_000;
export const WAV_CHANNELS = 1;
export const WAV_BITS = 16;
export const WAV_HEADER_BYTES = 44;
const BYTES_PER_SAMPLE = WAV_BITS / 8;
export const WAV_BYTES_PER_SECOND = WAV_SAMPLE_RATE * WAV_CHANNELS * BYTES_PER_SAMPLE;
const PCM_FORMAT = 1;
const FMT_CHUNK_BYTES = 16;
/** RIFF size counts everything after its own 8-byte header. */
const RIFF_HEADER_BYTES = 8;

/** The 44-byte header for `dataBytes` of PCM. */
export function wavHeader(dataBytes: number): Uint8Array {
  const header = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(header.buffer);
  const ascii = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) header[offset + i] = text.charCodeAt(i); };
  ascii(0, "RIFF");
  view.setUint32(4, WAV_HEADER_BYTES - RIFF_HEADER_BYTES + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, FMT_CHUNK_BYTES, true);
  view.setUint16(20, PCM_FORMAT, true);
  view.setUint16(22, WAV_CHANNELS, true);
  view.setUint32(24, WAV_SAMPLE_RATE, true);
  view.setUint32(28, WAV_BYTES_PER_SECOND, true);
  view.setUint16(32, WAV_CHANNELS * BYTES_PER_SAMPLE, true);
  view.setUint16(34, WAV_BITS, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  return header;
}

/** Seconds of audio in a WAV file of `fileBytes`. */
export function wavSeconds(fileBytes: number): number {
  return Math.max(0, fileBytes - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND;
}

/** How loud a chunk of PCM16 is, 0..1 (RMS against full scale, square-rooted so speech moves the meter). */
export function pcmLevel(pcm: Uint8Array): number {
  const samples = Math.floor(pcm.byteLength / BYTES_PER_SAMPLE);
  if (!samples) return 0;
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * BYTES_PER_SAMPLE);
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const sample = view.getInt16(i * BYTES_PER_SAMPLE, true) / 32768;
    sum += sample * sample;
  }
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples)));
}
