/**
 * Pictures from the web that a text shows (`<img>`, `![]()`), as `MarkdownBody` draws them when the
 * runtime reads their bytes (the GitHub view, ADR 0118): their size in pixels, read from the bytes,
 * the box they take, and the ones already read, kept for the next time the text is shown.
 */

export type PixelSize = { width: number; height: number };
/** A size the text asks for (`width="1682"`, `width="50%"`), as `TextView` hands it on. */
export type AskedLength = number | `${number}%`;

const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + ((b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!);
const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((ch, i) => b[at + i] === ch.charCodeAt(0));
const sized = (width: number, height: number): PixelSize | null => (width > 0 && height > 0 ? { width, height } : null);

/** A PNG, GIF, JPEG or WebP picture's size in pixels from its first bytes; `null` for any other. */
export function imagePixelSize(b: Uint8Array): PixelSize | null {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG") && ascii(b, 12, "IHDR")) return sized(u32be(b, 16), u32be(b, 20));
  if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) return sized(u16le(b, 6), u16le(b, 8));
  if (b.length >= 30 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    if (ascii(b, 12, "VP8 ")) return sized(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    if (ascii(b, 12, "VP8L") && b[20] === 0x2f) {
      const bits = (b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)) >>> 0;
      return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (ascii(b, 12, "VP8X")) return sized(u24le(b, 24) + 1, u24le(b, 27) + 1);
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // Segment by segment to the first start-of-frame marker, which holds the size.
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1]!;
      if (marker === 0xff) {
        at++;
        continue;
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return sized(u16be(b, at + 7), u16be(b, at + 5));
      at += 2 + u16be(b, at + 2);
    }
  }
  return null;
}

/**
 * The box a picture takes: as wide as the text asks, else as its own pixels (a pixel a point, as a
 * browser takes it), never wider than the text (the view holds it to the column); its height follows
 * the ratio of the size asked for, else of its pixels. `width` is `null` while neither is known.
 */
export function webImageBox(
  asked: { width?: AskedLength; height?: AskedLength },
  natural: PixelSize | null,
): { width: AskedLength | null; ratio: number | null } {
  const { width: w, height: h } = asked;
  const ratio =
    typeof w === "number" && typeof h === "number" && w > 0 && h > 0
      ? w / h
      : natural
        ? natural.width / natural.height
        : null;
  if (w !== undefined) return { width: w, ratio };
  if (typeof h === "number" && ratio) return { width: h * ratio, ratio };
  return { width: natural ? natural.width : null, ratio };
}

/** A picture read: its bytes as a `data:` URL for NSH's `Image`, and its size in pixels when known. */
export type ShownWebImage = { url: string; natural: PixelSize | null };

/**
 * The pictures read lately, by URL, so going back to an issue shows them at once. At most `entries`
 * of them and `chars` of their `data:` URLs (the least recently shown go first); a read that fails is
 * forgotten, so the next showing tries again.
 */
export class WebImageCache {
  readonly #entries = new Map<string, { read: Promise<ShownWebImage>; chars: number }>();
  #chars = 0;

  constructor(
    private readonly limits: { entries: number; chars: number } = { entries: 32, chars: 48 * 1024 * 1024 },
  ) {}

  /** The picture at `src`, read with `read` unless it already was (or is being). */
  get(src: string, read: () => Promise<ShownWebImage>): Promise<ShownWebImage> {
    const known = this.#entries.get(src);
    if (known) {
      this.#entries.delete(src);
      this.#entries.set(src, known);
      return known.read;
    }
    const entry = { read: read(), chars: 0 };
    this.#entries.set(src, entry);
    entry.read.then(
      (shown) => {
        if (this.#entries.get(src) !== entry) return;
        entry.chars = shown.url.length;
        this.#chars += entry.chars;
        this.#trim();
      },
      () => {
        if (this.#entries.get(src) === entry) this.#entries.delete(src);
      },
    );
    this.#trim();
    return entry.read;
  }

  /** How many pictures are kept or being read. */
  get size(): number {
    return this.#entries.size;
  }

  #trim(): void {
    for (const [src, entry] of this.#entries) {
      if (this.#entries.size <= this.limits.entries && this.#chars <= this.limits.chars) return;
      // The newest stays even when it alone is over the budget: it is the one being shown.
      if (this.#entries.size === 1) return;
      this.#entries.delete(src);
      this.#chars -= entry.chars;
    }
  }
}
