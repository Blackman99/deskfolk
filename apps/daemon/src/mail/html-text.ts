/**
 * The words of an HTML mail (ADR 0125, ADR 0126): what a mail with no plain-text part is listed,
 * searched and handed to an agent as. Text the reader would not see — in an element its sender hid —
 * is left out, since that is where instructions meant for an agent are put. Seeing comes first: when
 * it is not certain that something is hidden, it stays. Layout tables set `font-size:0` on a cell
 * whose children set their own, half of all mail says `overflow:hidden`, and an element that is
 * never closed would take the rest of the mail with it.
 *
 * One pass over the mail, whose length and nesting its sender chooses.
 */

/** Elements whose content is never shown as text; the mail view takes them out too (`sanitizer.ts`). */
const RAW = new Set(["script", "style", "title", "template", "noscript"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const BREAKS_AFTER = /^(?:p|div|li|tr|h[1-6])$/;
const ATTRIBUTE = /([^\s=>"'/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
const ZERO = /^0(?:\.0+)?(?:px|pt|em|rem|%)?$/;
/** How many tags with unbalanced quotes are read to the end of the mail before a plain `>` ends every tag. */
const MAX_UNBALANCED_TAGS = 32;

/** Whether a tag hides what is in it, or (`text`) only the words right after it, up to the next tag. */
function hides(attributes: string): "all" | "text" | null {
  if (!/hidden|style/i.test(attributes)) return null;
  let style = "";
  for (const [, name, value] of attributes.matchAll(ATTRIBUTE)) {
    const own = name!.toLowerCase();
    if (own === "hidden") return "all";
    if (own === "style" && value) style = value.replace(/^["']|["']$/g, "");
  }
  if (!style) return null;
  const css = new Map<string, string>();
  for (const declaration of style.toLowerCase().split(";")) {
    const colon = declaration.indexOf(":");
    if (colon > 0) css.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).replace("!important", "").trim());
  }
  const zero = (property: string) => ZERO.test(css.get(property) ?? "");
  if (css.get("display") === "none" || css.get("visibility") === "hidden" || zero("opacity")) return "all";
  if (css.get("overflow") === "hidden" && (zero("max-height") || zero("height"))) return "all";
  // Children set a size of their own inside such an element: only the words directly in it are gone.
  return zero("font-size") ? "text" : null;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function stripHtmlToText(html: string): string {
  const out: string[] = [];
  /** The hidden element being skipped: its name, how deep in elements of that name, and where its text began. */
  let skipped: { name: string; depth: number; from: number } | null = null;
  let dropText = false;
  let unbalanced = 0;
  /** Names whose closing tag, or a comment's end, is known not to come any more. */
  const noEnd = new Set<string>();
  const text = (value: string) => {
    if (value && !dropText) out.push(value);
  };

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      text(html.slice(at));
      break;
    }
    text(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const end = noEnd.has("--") ? -1 : html.indexOf("-->", open + 4);
      if (end >= 0) {
        out.push(" ");
        at = end + 3;
        continue;
      }
      noEnd.add("--");
    }
    const next = html[open + 1] ?? "";
    if (!/[a-z/!?]/i.test(next)) {
      // A bare `<` in the words: `a < b`.
      text("<");
      at = open + 1;
      continue;
    }
    let end = -1;
    if (unbalanced < MAX_UNBALANCED_TAGS) {
      end = tagEnd(html, open + 1);
      if (end < 0) unbalanced += 1;
    }
    if (end < 0) end = html.indexOf(">", open + 1);
    if (end < 0) {
      text(html.slice(open));
      break;
    }
    const tag = /^(\/?)([a-z][^\s/>]*)/i.exec(html.slice(open + 1, Math.min(end, open + 80)));
    const name = tag?.[2]?.toLowerCase() ?? "";
    const closing = tag?.[1] === "/";
    dropText = false;
    at = end + 1;

    if (!closing && RAW.has(name) && !noEnd.has(name)) {
      const close = new RegExp(`</${name}\\s*>`, "gi");
      close.lastIndex = at;
      if (close.test(html)) {
        out.push(" ");
        at = close.lastIndex;
        continue;
      }
      noEnd.add(name);
    }
    out.push(name === "br" || (closing && BREAKS_AFTER.test(name)) ? "\n" : " ");
    if (skipped) {
      if (name !== skipped.name || html[end - 1] === "/") continue;
      skipped.depth += closing ? -1 : 1;
      if (skipped.depth > 0) continue;
      out.length = skipped.from;
      out.push(" ");
      skipped = null;
    } else if (name && !closing && !VOID.has(name) && html[end - 1] !== "/") {
      const hidden = hides(html.slice(open + 1 + name.length, end));
      if (hidden === "all") skipped = { name, depth: 1, from: out.length };
      else if (hidden === "text") dropText = true;
    }
  }
  // An element that never closes stays, with everything after it: `out` still holds its words.
  return decodeEntities(out.join(""))
    // Characters with no shape that hide or reorder words; not the joiners, which emoji and Persian need.
    .replace(/[\u200B\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .split("\n").map((line) => line.trimEnd()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Where a tag ends, past any `>` in its quoted attributes; -1 when its quotes never balance. */
function tagEnd(html: string, from: number): number {
  let at = from;
  for (;;) {
    const close = html.indexOf(">", at);
    if (close < 0) return -1;
    // Only a quote that opens an attribute's value counts: an apostrophe elsewhere quotes nothing.
    const quote = /=\s*(["'])/g;
    const part = html.slice(at, close);
    let past = -1;
    for (let opened = quote.exec(part); opened; opened = quote.exec(part)) {
      const shut = html.indexOf(opened[1]!, at + quote.lastIndex);
      if (shut < 0) return -1;
      if (shut > close) {
        past = shut;
        break;
      }
      quote.lastIndex = shut + 1 - at;
    }
    if (past < 0) return close;
    at = past + 1;
  }
}
