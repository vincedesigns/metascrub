/**
 * stripMetadata.ts
 *
 * Removes EXIF (GPS, camera, dates), XMP, IPTC, comments and Content Credentials
 * (C2PA) from JPEG, PNG and WebP files. Works on raw bytes, has no dependencies,
 * and never re-encodes pixels, so quality is unchanged. Safe in React Native
 * (Hermes), Node and browsers.
 *
 * Limits: this removes tags stored in the file. It does not remove invisible
 * watermarks embedded in the pixels (for example SynthID).
 */

export type ImageKind = 'jpeg' | 'png' | 'webp';

export interface StripOptions {
  /** Keep the embedded colour profile so colours render the same. Default true. */
  keepColorProfile?: boolean;
  /**
   * Keep only the EXIF orientation tag, so rotated phone photos still display
   * upright. Default true.
   */
  keepOrientation?: boolean;
}

export interface StripReport {
  kind: ImageKind;
  removed: string[];
  hadGps: boolean;
  bytesBefore: number;
  bytesAfter: number;
}

export interface StripResult {
  bytes: Uint8Array;
  report: StripReport;
}

export class UnsupportedImageError extends Error {
  constructor(message = 'Unsupported or corrupt image. Expected JPEG, PNG or WebP.') {
    super(message);
    this.name = 'UnsupportedImageError';
  }
}

/* ---------- small helpers ---------- */

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, s: number, e: number) => {
  let r = '';
  for (let i = s; i < e && i < b.length; i++) r += String.fromCharCode(b[i]);
  return r;
};
const concat = (parts: Uint8Array[]) => {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let k = 0;
  for (const p of parts) {
    out.set(p, k);
    k += p.length;
  }
  return out;
};

export function detectKind(b: Uint8Array): ImageKind | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 8 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return 'png';
  if (b.length > 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  return null;
}

/* ---------- EXIF reading (orientation + GPS presence only) ---------- */

function inspectExif(b: Uint8Array, tiffStart: number): { orientation: number; gps: boolean } {
  const out = { orientation: 1, gps: false };
  if (tiffStart + 8 > b.length) return out;
  const le = ascii(b, tiffStart, tiffStart + 2) === 'II';
  const r16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const r32 = (o: number) => (le ? u32le(b, o) : u32be(b, o));
  const walk = (off: number, depth: number) => {
    const p0 = tiffStart + off;
    if (depth > 2 || p0 + 2 > b.length) return;
    const n = r16(p0);
    for (let i = 0; i < n; i++) {
      const p = p0 + 2 + i * 12;
      if (p + 12 > b.length) return;
      const tag = r16(p);
      if (tag === 0x0112) out.orientation = r16(p + 8);
      else if (tag === 0x8825) out.gps = true;
      else if (tag === 0x8769) walk(r32(p + 8), depth + 1);
    }
  };
  try {
    walk(r32(tiffStart + 4), 0);
  } catch {
    /* corrupt EXIF: treat as having nothing useful */
  }
  return out;
}

/** A tiny EXIF block holding only the Orientation tag. */
function orientationOnlyExif(orientation: number): Uint8Array {
  // marker FFE1, length, "Exif\0\0", TIFF header (II*\0, offset 8), 1 entry
  const tiff = [
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // header
    0x01, 0x00, // one entry
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation & 0xff, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // next IFD = none
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xe1, (len >> 8) & 0xff, len & 0xff, ...body]);
}

/* ---------- JPEG ---------- */

function stripJpeg(b: Uint8Array, opt: Required<StripOptions>): StripResult {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  const removed: string[] = [];
  let orientation = 1;
  let gps = false;
  let o = 2;
  let finished = false;
  const kept: Uint8Array[] = [];

  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) throw new UnsupportedImageError();
    const m = b[o + 1];
    if (m === 0xff) {
      o++;
      continue;
    }
    if (m === 0xda || m === 0xd9) {
      kept.push(b.subarray(o)); // scan data and everything after it is pixels
      finished = true;
      break;
    }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) {
      kept.push(b.subarray(o, o + 2));
      o += 2;
      continue;
    }
    const len = u16be(b, o + 2);
    const end = o + 2 + len;
    if (len < 2 || end > b.length) throw new UnsupportedImageError();
    const d = o + 4;
    let drop = false;
    if (m === 0xe1) {
      if (ascii(b, d, d + 4) === 'Exif') {
        const info = inspectExif(b, d + 6);
        orientation = info.orientation;
        gps = gps || info.gps;
        removed.push('EXIF');
        drop = true;
      } else {
        removed.push('XMP');
        drop = true;
      }
    } else if (m === 0xed) {
      removed.push('IPTC');
      drop = true;
    } else if (m === 0xeb) {
      removed.push('C2PA');
      drop = true;
    } else if (m === 0xfe) {
      removed.push('Comment');
      drop = true;
    } else if (m === 0xe2) {
      if (ascii(b, d, d + 11) === 'ICC_PROFILE') drop = !opt.keepColorProfile;
      else {
        removed.push('MPF');
        drop = true;
      }
    } else if (m >= 0xe3 && m <= 0xef) {
      drop = true; // vendor application segments
    }
    if (!drop) kept.push(b.subarray(o, end));
    o = end;
  }
  if (!finished) throw new UnsupportedImageError();

  // Orientation segment goes right after SOI (before JFIF is fine for readers,
  // but keep JFIF first when present to stay spec-friendly).
  const needOrientation = opt.keepOrientation && orientation > 1 && orientation <= 8;
  let inserted = !needOrientation;
  for (const k of kept) {
    parts.push(k);
    const isJfif = k.length > 4 && k[1] === 0xe0;
    if (!inserted && isJfif) {
      parts.push(orientationOnlyExif(orientation));
      inserted = true;
    }
  }
  if (!inserted) parts.splice(1, 0, orientationOnlyExif(orientation));

  const bytes = concat(parts);
  return {
    bytes,
    report: {
      kind: 'jpeg',
      removed: Array.from(new Set(removed)),
      hadGps: gps,
      bytesBefore: b.length,
      bytesAfter: bytes.length,
    },
  };
}

/* ---------- PNG ---------- */

const PNG_KEEP = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD',
  'pHYs', 'hIST', 'acTL', 'fcTL', 'fdAT', 'sPLT',
]);

function stripPng(b: Uint8Array, opt: Required<StripOptions>): StripResult {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  const removed: string[] = [];
  let gps = false;
  let orientation = 1;
  let o = 8;
  let sawEnd = false;
  const labels: Record<string, string> = {
    tEXt: 'Text', zTXt: 'Text', iTXt: 'Text/XMP', eXIf: 'EXIF', caBX: 'C2PA', tIME: 'Modified time',
  };

  while (o + 12 <= b.length) {
    const len = u32be(b, o);
    const type = ascii(b, o + 4, o + 8);
    const end = o + 12 + len;
    if (end > b.length) throw new UnsupportedImageError();
    let keep = PNG_KEEP.has(type) || (type === 'iCCP' && opt.keepColorProfile);
    if (type === 'eXIf') {
      const info = inspectExif(b, o + 8);
      gps = gps || info.gps;
      orientation = info.orientation;
    }
    if (!keep) removed.push(labels[type] ?? (type === 'iCCP' ? 'Colour profile' : type));
    if (keep) parts.push(b.subarray(o, end));
    o = end;
    if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) throw new UnsupportedImageError();
  void orientation; // PNG viewers ignore EXIF orientation in practice, so it is not kept

  const bytes = concat(parts);
  return {
    bytes,
    report: {
      kind: 'png',
      removed: Array.from(new Set(removed)),
      hadGps: gps,
      bytesBefore: b.length,
      bytesAfter: bytes.length,
    },
  };
}

/* ---------- WebP (RIFF) ---------- */

function stripWebp(b: Uint8Array, opt: Required<StripOptions>): StripResult {
  const removed: string[] = [];
  let gps = false;
  const kept: Uint8Array[] = [];
  let o = 12;
  let vp8xIndex = -1;
  const riffEnd = Math.min(b.length, 8 + u32le(b, 4));

  while (o + 8 <= riffEnd) {
    const fourcc = ascii(b, o, o + 4);
    const size = u32le(b, o + 4);
    const end = o + 8 + size + (size & 1);
    if (o + 8 + size > b.length) throw new UnsupportedImageError();
    const chunk = b.subarray(o, Math.min(end, b.length));
    if (fourcc === 'EXIF') {
      // WebP EXIF payload may begin with "Exif\0\0" or directly with the TIFF header.
      const start = ascii(b, o + 8, o + 12) === 'Exif' ? o + 14 : o + 8;
      gps = gps || inspectExif(b, start).gps;
      removed.push('EXIF');
    } else if (fourcc === 'XMP ') removed.push('XMP');
    else if (fourcc === 'C2PA') removed.push('C2PA');
    else if (fourcc === 'ICCP' && !opt.keepColorProfile) removed.push('Colour profile');
    else {
      if (fourcc === 'VP8X') vp8xIndex = kept.length;
      kept.push(new Uint8Array(chunk));
    }
    o = end;
  }

  if (vp8xIndex >= 0) {
    const h = kept[vp8xIndex];
    // flags byte: bit 5 ICC, bit 3 EXIF, bit 2 XMP
    let flags = h[8];
    flags &= ~0x08; // EXIF
    flags &= ~0x04; // XMP
    if (!opt.keepColorProfile) flags &= ~0x20;
    h[8] = flags;
  }

  const body = concat(kept);
  const header = new Uint8Array(12);
  header.set(b.subarray(0, 4), 0);
  const total = 4 + body.length;
  header[4] = total & 0xff;
  header[5] = (total >> 8) & 0xff;
  header[6] = (total >> 16) & 0xff;
  header[7] = (total >> 24) & 0xff;
  header.set(b.subarray(8, 12), 8);
  const bytes = concat([header, body]);
  return {
    bytes,
    report: {
      kind: 'webp',
      removed: Array.from(new Set(removed)),
      hadGps: gps,
      bytesBefore: b.length,
      bytesAfter: bytes.length,
    },
  };
}

/* ---------- public API ---------- */

export function stripMetadata(input: Uint8Array | ArrayBuffer, options: StripOptions = {}): StripResult {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const opt: Required<StripOptions> = {
    keepColorProfile: options.keepColorProfile ?? true,
    keepOrientation: options.keepOrientation ?? true,
  };
  const kind = detectKind(b);
  if (kind === 'jpeg') return stripJpeg(b, opt);
  if (kind === 'png') return stripPng(b, opt);
  if (kind === 'webp') return stripWebp(b, opt);
  throw new UnsupportedImageError();
}

/* ---------- base64 (no atob/Buffer needed in React Native) ---------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += i + 1 < bytes.length ? B64[(((b ?? 0) & 15) << 2) | ((c ?? 0) >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[(c ?? 0) & 63] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let k = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].map((j) => (i + j < clean.length ? B64.indexOf(clean[i + j]) : -1));
    out[k++] = (n[0] << 2) | (n[1] >> 4);
    if (n[2] >= 0) out[k++] = ((n[1] & 15) << 4) | (n[2] >> 2);
    if (n[3] >= 0) out[k++] = ((n[2] & 3) << 6) | n[3];
  }
  return out.subarray(0, k);
}
