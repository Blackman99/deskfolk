/**
 * Zero-JS dark-mode color adapter for sanitized HTML emails (ADR 0125).
 * Rewrites light-authored email backgrounds, dark text, and harsh light borders inside
 * `<style>` blocks, inline `style` attributes, and legacy HTML color attributes so emails
 * without `@media (prefers-color-scheme: dark)` render readably on dark panes while keeping
 * saturated brand buttons, photos, and already-dark emails intact.
 */

export type MailThemePalette = {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  link: string;
};

export const DEFAULT_DARK_MAIL_PALETTE: MailThemePalette = {
  bg: "#181a1f",
  surface: "#22252b",
  text: "#e6e8ec",
  muted: "#9aa0a6",
  border: "#323741",
  link: "#7cb7ff",
};

export const DEFAULT_LIGHT_MAIL_PALETTE: MailThemePalette = {
  bg: "#ffffff",
  surface: "#f6f8fa",
  text: "#1f2328",
  muted: "#57606a",
  border: "#d0d7de",
  link: "#0969da",
};

type Rgba = { r: number; g: number; b: number; a: number };

const NAMED_COLORS: Record<string, [number, number, number]> = {
  white: [255, 255, 255],
  snow: [255, 250, 250],
  ivory: [255, 255, 240],
  ghostwhite: [248, 248, 255],
  whitesmoke: [245, 245, 245],
  aliceblue: [240, 248, 255],
  floralwhite: [255, 250, 240],
  seashell: [255, 245, 238],
  linen: [250, 240, 230],
  oldlace: [253, 245, 230],
  honeydew: [240, 255, 240],
  mintcream: [245, 255, 250],
  azure: [240, 255, 255],
  beige: [245, 245, 220],
  gainsboro: [220, 220, 220],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  silver: [192, 192, 192],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  black: [0, 0, 0],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  midnightblue: [25, 25, 112],
};

export function parseCssColor(raw: string): Rgba | null {
  const s = raw.trim().toLowerCase();
  if (!s || s === "transparent" || s === "inherit" || s === "initial" || s === "unset" || s === "currentcolor" || s === "none") {
    return null;
  }
  const named = NAMED_COLORS[s];
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 };

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    const h = hex[1]!;
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0]! + h[0]!, 16);
      const g = parseInt(h[1]! + h[1]!, 16);
      const b = parseInt(h[2]! + h[2]!, 16);
      const a = h.length === 4 ? parseInt(h[3]! + h[3]!, 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const rgb = /^rgba?\(\s*([^)]+)\s*\)$/.exec(s);
  if (rgb) {
    const inner = rgb[1]!.trim();
    const parts = inner.includes(",")
      ? inner.split(",").map((p) => p.trim())
      : inner.replace(/\s*\/\s*/, " ").split(/\s+/);
    if (parts.length < 3 || parts.length > 4) return null;
    const ch = (tok: string): number | null => {
      if (tok.endsWith("%")) {
        const pct = parseFloat(tok.slice(0, -1));
        return Number.isFinite(pct) ? Math.max(0, Math.min(255, Math.round((pct / 100) * 255))) : null;
      }
      const n = parseFloat(tok);
      return Number.isFinite(n) ? Math.max(0, Math.min(255, Math.round(n))) : null;
    };
    const r = ch(parts[0]!);
    const g = ch(parts[1]!);
    const b = ch(parts[2]!);
    if (r === null || g === null || b === null) return null;
    let a = 1;
    if (parts[3] !== undefined) {
      const aTok = parts[3];
      const n = aTok.endsWith("%") ? parseFloat(aTok.slice(0, -1)) / 100 : parseFloat(aTok);
      if (!Number.isFinite(n)) return null;
      a = Math.max(0, Math.min(1, n));
    }
    return { r, g, b, a };
  }

  return null;
}

function linearize(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  return { h, s, l };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function formatRgb(r: number, g: number, b: number, a: number): string {
  if (a >= 0.995) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(2))})`;
}

type ColorRole = "bg" | "text" | "border";

function adaptColorForDark(raw: string, role: ColorRole, palette: MailThemePalette): string | null {
  const c = parseCssColor(raw);
  if (!c || c.a < 0.04) return null;
  const lum = relativeLuminance(c.r, c.g, c.b);
  const hsl = rgbToHsl(c.r, c.g, c.b);
  // Use RGB chroma `(max - min) / 255` to detect near-neutral grays accurately near white/black,
  // where HSL saturation inflates tiny 2-6 channel differences (e.g. GitHub's `#f6f8fa`).
  const chroma = (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
  const isNeutral = chroma <= 0.08 || hsl.s <= 0.18;

  if (role === "bg") {
    if (lum >= 0.96 && isNeutral) return palette.bg;
    if (lum >= 0.68 && isNeutral) return palette.surface;
    if (lum >= 0.72 && !isNeutral) {
      // Soft light pastel tint (callout / alert banner): convert to a calm dark tint of the same hue.
      const nextL = Math.max(0.16, Math.min(0.26, 0.24 - (lum - 0.72) * 0.25));
      const [nr, ng, nb] = hslToRgb(hsl.h, Math.min(hsl.s, 0.55), nextL);
      return formatRgb(nr, ng, nb, c.a);
    }
    return null;
  }

  if (role === "border") {
    if (isNeutral && (lum >= 0.55 || (c.a <= 0.4 && lum <= 0.25))) {
      return palette.border;
    }
    return null;
  }

  // role === "text"
  if (lum >= 0.48 && c.a >= 0.8) return null;
  if (isNeutral) {
    // Account for translucent dark ink (e.g. Google's `rgba(0,0,0,0.87)` vs `rgba(0,0,0,0.54)`).
    const effL = hsl.l * c.a + (1 - c.a);
    if (effL <= 0.28) return palette.text;
    if (effL <= 0.64) return palette.muted;
    return null;
  }
  if (lum < 0.42) {
    // Dark saturated text (links, status labels): lift lightness while keeping the hue recognizable.
    const nextL = Math.max(0.68, Math.min(0.8, 1 - hsl.l * 0.52));
    const [nr, ng, nb] = hslToRgb(hsl.h, Math.min(1, Math.max(hsl.s, 0.62)), nextL);
    return formatRgb(nr, ng, nb, c.a);
  }
  return null;
}

const COLOR_TOKEN_RE = /rgba?\(\s*[^)]+\s*\)|#[0-9a-fA-F]{3,8}\b|\b(?:white|snow|ivory|ghostwhite|whitesmoke|aliceblue|floralwhite|seashell|linen|oldlace|honeydew|mintcream|azure|beige|gainsboro|lightgray|lightgrey|silver|darkgray|darkgrey|gray|grey|dimgray|dimgrey|darkslategray|darkslategrey|black|navy|darkblue|midnightblue)\b/gi;

function rewriteValueColors(value: string, role: ColorRole, palette: MailThemePalette): { next: string; keptBrightBg: boolean } {
  let keptBrightBg = false;
  const next = value.replace(COLOR_TOKEN_RE, (tok) => {
    const adapted = adaptColorForDark(tok, role, palette);
    if (adapted) return adapted;
    if (role === "bg") {
      const parsed = parseCssColor(tok);
      if (parsed && parsed.a >= 0.5 && relativeLuminance(parsed.r, parsed.g, parsed.b) >= 0.55) {
        keptBrightBg = true;
      }
    }
    return tok;
  });
  return { next, keptBrightBg };
}

function classifyProperty(prop: string): ColorRole | null {
  const p = prop.trim().toLowerCase();
  if (p === "color") return "text";
  if (p === "background-color" || p === "background") return "bg";
  if (
    p === "border" ||
    p === "border-color" ||
    p === "border-top" ||
    p === "border-right" ||
    p === "border-bottom" ||
    p === "border-left" ||
    p === "border-top-color" ||
    p === "border-right-color" ||
    p === "border-bottom-color" ||
    p === "border-left-color" ||
    p === "outline-color"
  ) {
    return "border";
  }
  return null;
}

function rewriteDeclarationBlock(block: string, palette: MailThemePalette): string {
  const parts = block.split(";");
  const parsed = parts.map((raw) => {
    const colon = raw.indexOf(":");
    if (colon === -1) return { raw, prop: "", val: "", role: null as ColorRole | null };
    const prop = raw.slice(0, colon);
    const val = raw.slice(colon + 1);
    return { raw, prop, val, role: classifyProperty(prop) };
  });

  // Pass 1: rewrite backgrounds first so we know whether the element kept a bright saturated bg (e.g. yellow badge).
  let hasBrightUntouchedBg = false;
  for (const item of parsed) {
    if (item.role !== "bg") continue;
    if (/url\s*\(/i.test(item.val)) continue;
    const { next, keptBrightBg } = rewriteValueColors(item.val, "bg", palette);
    if (keptBrightBg) hasBrightUntouchedBg = true;
    item.val = next;
  }

  // Pass 2: rewrite text & border colors.
  return parsed
    .map((item) => {
      if (!item.prop) return item.raw;
      if (item.role === "border") {
        item.val = rewriteValueColors(item.val, "border", palette).next;
      } else if (item.role === "text" && !hasBrightUntouchedBg) {
        item.val = rewriteValueColors(item.val, "text", palette).next;
      }
      return `${item.prop}:${item.val}`;
    })
    .join(";");
}

function rewriteStyleSheet(css: string, palette: MailThemePalette): string {
  // Rewrite declaration lists inside `{ ... }` blocks without touching selectors or `@media` conditions.
  return css.replace(/\{([^{}]*)\}/g, (_m, body: string) => `{${rewriteDeclarationBlock(body, palette)}}`);
}

export function hasNativeDarkModeCss(html: string): boolean {
  return /@media\s*[^{]*prefers-color-scheme\s*:\s*dark/i.test(html);
}

/**
 * Rewrites light-authored email HTML for dark mode when the email does not already ship
 * `@media (prefers-color-scheme: dark)` rules.
 */
export function adaptMailHtmlForDarkMode(html: string, palette: MailThemePalette = DEFAULT_DARK_MAIL_PALETTE): string {
  if (hasNativeDarkModeCss(html)) return html;

  // 1. Rewrite `<style>...</style>` blocks.
  let out = html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_m, open: string, css: string, close: string) => `${open}${rewriteStyleSheet(css, palette)}${close}`,
  );

  // 2. Rewrite inline `style="..."` and `style='...'` attributes.
  out = out.replace(
    /(\bstyle\s*=\s*)(["'])([\s\S]*?)\2/gi,
    (_m, prefix: string, quote: string, decls: string) => `${prefix}${quote}${rewriteDeclarationBlock(decls, palette)}${quote}`,
  );

  // 3. Rewrite legacy HTML attributes (`bgcolor`, `bordercolor`).
  out = out.replace(
    /(\bbgcolor\s*=\s*)(["']?)([^"'\s>]+)\2/gi,
    (full, prefix: string, quote: string, val: string) => {
      const adapted = adaptColorForDark(val, "bg", palette);
      return adapted ? `${prefix}${quote || '"'}${adapted}${quote || '"'}` : full;
    },
  );
  out = out.replace(
    /(\bbordercolor\s*=\s*)(["']?)([^"'\s>]+)\2/gi,
    (full, prefix: string, quote: string, val: string) => {
      const adapted = adaptColorForDark(val, "border", palette);
      return adapted ? `${prefix}${quote || '"'}${adapted}${quote || '"'}` : full;
    },
  );

  // 4. Rewrite `<font color="...">` and `<body text="..." link="..." vlink="...">`.
  out = out.replace(/<font\b[^>]*>/gi, (tag) =>
    tag.replace(/(\bcolor\s*=\s*)(["']?)([^"'\s>]+)\2/gi, (full, prefix: string, quote: string, val: string) => {
      const adapted = adaptColorForDark(val, "text", palette);
      return adapted ? `${prefix}${quote || '"'}${adapted}${quote || '"'}` : full;
    }),
  );
  out = out.replace(/<body\b[^>]*>/gi, (tag) =>
    tag.replace(/(\b(?:text|link|vlink|alink)\s*=\s*)(["']?)([^"'\s>]+)\2/gi, (full, prefix: string, quote: string, val: string) => {
      const adapted = adaptColorForDark(val, "text", palette);
      return adapted ? `${prefix}${quote || '"'}${adapted}${quote || '"'}` : full;
    }),
  );

  return out;
}
