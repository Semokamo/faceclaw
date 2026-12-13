/**
 * Telegram voice messages are Opus audio in an Ogg file, which iOS can't
 * play; the same Opus packets in a CAF file it can (AVAudioPlayer decodes
 * Opus in CAF). This rewraps them without decoding.
 */

const OGG_CAPTURE = "OggS";
const OGG_HEADER_BYTES = 27;
const OGG_SEGMENT_COUNT_OFFSET = 26;
const LACING_CONTINUES = 255;
const OPUS_HEAD = "OpusHead";
const OPUS_TAGS = "OpusTags";
const OPUS_HEAD_CHANNELS = 9;
const OPUS_HEAD_PRESKIP = 10;
const OPUS_SAMPLE_RATE = 48_000;
/** Samples per Opus frame at 48 kHz for each TOC config (RFC 6716 §3.1). */
const FRAME_SAMPLES = [
  480, 960, 1920, 2880, 480, 960, 1920, 2880, 480, 960, 1920, 2880, // SILK
  480, 960, 480, 960, // hybrid
  120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960, 120, 240, 480, 960, // CELT
];
const CAF_DESC_BYTES = 32;

/** Samples (at 48 kHz) an Opus packet holds, from its TOC byte. */
export function opusPacketSamples(packet: Uint8Array): number {
  if (!packet.length) return 0;
  const toc = packet[0]!;
  const perFrame = FRAME_SAMPLES[toc >> 3]!;
  switch (toc & 3) {
    case 0:
      return perFrame;
    case 1:
    case 2:
      return 2 * perFrame;
    default:
      return packet.length > 1 ? (packet[1]! & 0x3f) * perFrame : 0;
  }
}

/** The packets of an Ogg stream, in order (one logical stream assumed). */
export function oggPackets(bytes: Uint8Array): Uint8Array[] {
  const packets: Uint8Array[] = [];
  let pending: Uint8Array[] = [];
  let at = 0;
  while (at + OGG_HEADER_BYTES <= bytes.length) {
    if (String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!) !== OGG_CAPTURE) break;
    const segments = bytes[at + OGG_SEGMENT_COUNT_OFFSET]!;
    const lacing = bytes.subarray(at + OGG_HEADER_BYTES, at + OGG_HEADER_BYTES + segments);
    let body = at + OGG_HEADER_BYTES + segments;
    for (const size of lacing) {
      pending.push(bytes.subarray(body, body + size));
      body += size;
      if (size < LACING_CONTINUES) {
        packets.push(concat(pending));
        pending = [];
      }
    }
    at = body;
  }
  return packets;
}

/** File extensions iOS opens by, for the audio formats a voice message can arrive in. */
export type AudioKind = "ogg" | "m4a" | "mp3" | "wav" | "caf";
const FTYP_OFFSET = 4;
const MP3_SYNC = 0xff;
const MP3_SYNC_MASK = 0xe0;

/**
 * What a downloaded voice message really is, from its first bytes. Telegram saves every
 * voice as ".oga", but other apps send M4A or MP3 too, and iOS won't open those by that name.
 */
export function audioKind(bytes: Uint8Array): AudioKind | null {
  const head = ascii(bytes, 0, 4);
  if (head === OGG_CAPTURE) return "ogg";
  if (ascii(bytes, FTYP_OFFSET, 4) === "ftyp") return "m4a";
  if (head.startsWith("ID3") || (bytes[0] === MP3_SYNC && ((bytes[1] ?? 0) & MP3_SYNC_MASK) === MP3_SYNC_MASK)) return "mp3";
  if (head === "RIFF") return "wav";
  if (head === "caff") return "caf";
  return null;
}

/** The first bytes as hex, for an error message about a file nothing recognised. */
export function headHex(bytes: Uint8Array, count = 8): string {
  return Array.from(bytes.subarray(0, count), (byte) => byte.toString(16).padStart(2, "0")).join(" ");
}

/** The Ogg Opus file as a CAF file of the same packets, or null if it isn't Ogg Opus. */
export function oggOpusToCaf(bytes: Uint8Array): Uint8Array | null {
  const packets = oggPackets(bytes);
  const head = packets[0];
  if (!head || ascii(head, 0, OPUS_HEAD.length) !== OPUS_HEAD) return null;
  const channels = head[OPUS_HEAD_CHANNELS] ?? 1;
  const preSkip = (head[OPUS_HEAD_PRESKIP] ?? 0) | ((head[OPUS_HEAD_PRESKIP + 1] ?? 0) << 8);
  const audio = packets.slice(1).filter((packet, index) => !(index === 0 && ascii(packet, 0, OPUS_TAGS.length) === OPUS_TAGS) && packet.length > 0);
  if (!audio.length) return null;
  const samples = audio.map(opusPacketSamples);
  const constant = samples.every((count) => count === samples[0]);
  const totalFrames = samples.reduce((sum, count) => sum + count, 0);

  const table: number[] = [];
  audio.forEach((packet, index) => {
    pushVarint(table, packet.length);
    if (!constant) pushVarint(table, samples[index]!);
  });
  const dataBytes = audio.reduce((sum, packet) => sum + packet.length, 0);

  const out = new ByteWriter();
  out.ascii("caff");
  out.u16(1);
  out.u16(0);
  out.chunk("desc", CAF_DESC_BYTES);
  out.f64(OPUS_SAMPLE_RATE);
  out.ascii("opus");
  out.u32(0); // format flags
  out.u32(0); // bytes per packet: variable
  out.u32(constant ? samples[0]! : 0); // frames per packet
  out.u32(channels);
  out.u32(0); // bits per channel
  out.chunk("pakt", 24 + table.length);
  out.u64(audio.length);
  out.u64(Math.max(0, totalFrames - preSkip));
  out.u32(Math.min(preSkip, totalFrames)); // priming frames
  out.u32(0); // remainder frames
  out.bytes(Uint8Array.from(table));
  out.chunk("data", 4 + dataBytes);
  out.u32(0); // edit count
  for (const packet of audio) out.bytes(packet);
  return out.result();
}

function pushVarint(out: number[], value: number): void {
  const groups: number[] = [];
  do {
    groups.unshift(value & 0x7f);
    value = Math.floor(value / 128);
  } while (value > 0);
  groups.forEach((group, index) => out.push(index < groups.length - 1 ? group | 0x80 : group));
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Big-endian writer (CAF is big-endian). */
class ByteWriter {
  private parts: Uint8Array[] = [];

  private push(length: number, write: (view: DataView) => void): void {
    const part = new Uint8Array(length);
    write(new DataView(part.buffer));
    this.parts.push(part);
  }

  ascii(text: string): void {
    this.parts.push(Uint8Array.from(text, (ch) => ch.charCodeAt(0)));
  }
  u16(value: number): void { this.push(2, (view) => view.setUint16(0, value)); }
  u32(value: number): void { this.push(4, (view) => view.setUint32(0, value)); }
  u64(value: number): void { this.push(8, (view) => view.setBigUint64(0, BigInt(value))); }
  f64(value: number): void { this.push(8, (view) => view.setFloat64(0, value)); }
  bytes(bytes: Uint8Array): void { this.parts.push(bytes); }
  chunk(type: string, size: number): void {
    this.ascii(type);
    this.u64(size);
  }
  result(): Uint8Array {
    return concat(this.parts);
  }
}
