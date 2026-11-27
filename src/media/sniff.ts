/**
 * Identifies files by their first bytes, never by name or Content-Type,
 * because both are chosen by whoever serves the file.
 */

export type SniffResult =
  | { kind: 'audio'; format: string; mimeType: string; extension: string }
  | { kind: 'image'; format: string; mimeType: string; extension: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'unknown' };

const ascii = (buf: Uint8Array, start: number, end: number) => String.fromCharCode(...buf.subarray(start, end));

export function sniff(buf: Uint8Array): SniffResult {
  if (buf.length < 4) return { kind: 'unknown' };
  const head4 = ascii(buf, 0, 4);

  // Audio
  if (ascii(buf, 0, 3) === 'ID3') return { kind: 'audio', format: 'mp3', mimeType: 'audio/mpeg', extension: 'mp3' };
  if (buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0) {
    // MPEG audio frame sync; layer bits 00 mean ADTS (AAC).
    return (buf[1]! & 0x06) === 0
      ? { kind: 'audio', format: 'aac', mimeType: 'audio/aac', extension: 'aac' }
      : { kind: 'audio', format: 'mp3', mimeType: 'audio/mpeg', extension: 'mp3' };
  }
  if (head4 === 'OggS') return { kind: 'audio', format: 'ogg', mimeType: 'audio/ogg', extension: 'ogg' };
  if (head4 === 'fLaC') return { kind: 'audio', format: 'flac', mimeType: 'audio/flac', extension: 'flac' };
  if (buf.length >= 12 && head4 === 'RIFF' && ascii(buf, 8, 12) === 'WAVE') return { kind: 'audio', format: 'wav', mimeType: 'audio/wav', extension: 'wav' };
  if (buf.length >= 12 && head4 === 'FORM' && ['AIFF', 'AIFC'].includes(ascii(buf, 8, 12))) {
    return { kind: 'audio', format: 'aiff', mimeType: 'audio/aiff', extension: 'aiff' };
  }
  if (buf.length >= 12 && ascii(buf, 4, 8) === 'ftyp') return { kind: 'audio', format: 'x-m4a', mimeType: 'audio/mp4', extension: 'm4a' };

  // Images (icons and covers)
  if (buf[0] === 0x89 && head4.slice(1) === 'PNG') return { kind: 'image', format: 'png', mimeType: 'image/png', extension: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { kind: 'image', format: 'jpeg', mimeType: 'image/jpeg', extension: 'jpg' };
  if (ascii(buf, 0, 3) === 'GIF') return { kind: 'image', format: 'gif', mimeType: 'image/gif', extension: 'gif' };
  if (buf.length >= 12 && head4 === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return { kind: 'image', format: 'webp', mimeType: 'image/webp', extension: 'webp' };

  // Things that are never acceptable media
  const text = ascii(buf, 0, Math.min(buf.length, 64)).trimStart().toLowerCase();
  if (text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('<?xml') || text.startsWith('<rss')) {
    return { kind: 'blocked', reason: 'it is a web page or XML document, not media (often an error, login or paywall page)' };
  }
  if (head4 === '%PDF') return { kind: 'blocked', reason: 'it is a PDF' };
  if (buf[0] === 0x50 && buf[1] === 0x4b) return { kind: 'blocked', reason: 'it is a ZIP archive' };
  if (buf[0] === 0x1f && buf[1] === 0x8b) return { kind: 'blocked', reason: 'it is a compressed archive' };
  if (head4 === '\x7fELF' || (buf[0] === 0x4d && buf[1] === 0x5a) || [0xcffaedfe, 0xfeedfacf, 0xcafebabe].includes(readU32(buf))) {
    return { kind: 'blocked', reason: 'it is an executable program' };
  }
  if (buf[0] === 0x23 && buf[1] === 0x21) return { kind: 'blocked', reason: 'it is a script' };
  return { kind: 'unknown' };
}

function readU32(buf: Uint8Array): number {
  return ((buf[0]! << 24) | (buf[1]! << 16) | (buf[2]! << 8) | buf[3]!) >>> 0;
}
