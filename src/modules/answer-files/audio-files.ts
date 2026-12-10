/**
 * VOICE answers (ATS plan, item 5): the recordings browsers make, and the
 * voice memos phones send when recording in the page isn't possible. The
 * bytes decide, never the declared type.
 */
export type AudioType =
  | 'audio/webm'
  | 'audio/ogg'
  | 'audio/mp4'
  | 'audio/mpeg'
  | 'audio/wav'
  | 'audio/aac';

export const AUDIO_EXTENSION: Record<AudioType, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/aac': 'aac',
};

/** Two minutes of the largest format a phone records (AAC ~256 kb/s): ~4 MB. */
export const MAX_VOICE_BYTES = 8 * 1024 * 1024;

const ascii = (b: Buffer, at: number, s: string) =>
  b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

/**
 * Chrome and Firefox record WebM (Opus), Safari MP4 (AAC); a phone's own
 * recorder gives M4A, OGG, MP3, AAC or WAV. Null: not a recording.
 */
export function audioFileType(buffer: Buffer): AudioType | null {
  if (buffer.length < 12) return null;
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'audio/webm';
  }
  if (ascii(buffer, 0, 'OggS')) return 'audio/ogg';
  if (ascii(buffer, 4, 'ftyp')) return 'audio/mp4';
  if (ascii(buffer, 0, 'RIFF') && ascii(buffer, 8, 'WAVE')) return 'audio/wav';
  if (ascii(buffer, 0, 'ID3')) return 'audio/mpeg';
  if (buffer[0] === 0xff) {
    // ADTS (AAC): 1111 1111 1111 x00x; MPEG audio frame: 1111 1111 111x xxxx.
    if ((buffer[1] & 0xf6) === 0xf0) return 'audio/aac';
    if ((buffer[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  }
  return null;
}

export function isAudioType(mime: string): mime is AudioType {
  return mime in AUDIO_EXTENSION;
}
