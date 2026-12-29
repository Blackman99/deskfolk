import { describe, expect, test } from "bun:test";
import { stripHtmlToText } from "./html-text";

describe("the words of an HTML mail", () => {
  test("text the reader sees stays, whatever its layout says", () => {
    const seen: Array<[string, string]> = [
      [`<div style="overflow:hidden">Invoice 42</div>`, "Invoice 42"],
      [`<div style="width:600px;overflow: hidden;"><p>Dear customer</p></div>`, "Dear customer"],
      [`<td class="mobile-hidden">Cell</td>`, "Cell"],
      [`<div aria-hidden="false">Shown</div>`, "Shown"],
      [`<a title="not hidden here" href="#">Link</a>`, "Link"],
      [`<td style="direction:ltr;font-size:0px;padding:20px 0"><div style="font-size:14px">From a layout cell</div></td>`, "From a layout cell"],
      [`<div style="line-height:0;max-height:0">Overflowing, so shown</div>`, "Overflowing, so shown"],
      [`<div style="opacity:0.9">Nearly solid</div>`, "Nearly solid"],
      [`a < b and c > d`, "a < b and c > d"],
      [`<img alt="1 > 0" style="display:none">After an image`, "After an image"],
      [`<br style="display:none"/>After a break`, "After a break"],
      [`<p>it's <b>fine</b></p>`, "it's  fine"],
      [`<p>👨‍👩‍👧 family</p>`, "👨‍👩‍👧 family"],
    ];
    for (const [html, words] of seen) expect(stripHtmlToText(html)).toBe(words);
  });

  test("an element that never closes takes nothing with it", () => {
    expect(stripHtmlToText(`<div hidden>one<p>two</p>`)).toContain("two");
    expect(stripHtmlToText(`<style>p{}<p>two</p>`)).toContain("two");
    expect(stripHtmlToText(`<!-- one <p>two</p>`)).toContain("two");
  });

  test("text the sender hid is left out, to the end of its own element", () => {
    const hidden = [
      `<span style="display:none">SECRET</span>`,
      `<span style="display: none !important">SECRET</span>`,
      `<SPAN STYLE='Display:None'>SECRET</SPAN>`,
      `<div style="visibility:hidden">SECRET</div>`,
      `<div style="font-size: 0px; opacity: 0">SECRET</div>`,
      `<span style="font-size:0">SECRET</span>`,
      `<div style="max-height:0;overflow:hidden">SECRET</div>`,
      `<p hidden>SECRET</p>`,
      `<p hidden="hidden">SECRET</p>`,
      `<div style="display:none">SECRET<div>SECRET</div>SECRET</div>`,
      `<div title="a > b" style="display:none">SECRET</div>`,
      `<!-- SECRET -->`,
      `<style>SECRET</style>`,
      `<script>if (a < b) "SECRET"</script>`,
      `<title>SECRET</title>`,
    ];
    for (const html of hidden) {
      const text = stripHtmlToText(`<p>before</p>${html}<p>after</p>`);
      expect(text).not.toContain("SECRET");
      expect(text).toContain("before");
      expect(text).toContain("after");
    }
    expect(stripHtmlToText("pay\u200Bment \u202Eevil\u202C")).toBe("payment evil");
  });

  test("a mail built to be slow is read in one pass", () => {
    const n = 40_000;
    const built = [
      `<div style="overflow:hidden">t `.repeat(n),
      `<div style="display:none">t `.repeat(n),
      `<div hidden>`.repeat(n) + `</div>`.repeat(n),
      `<a "`.repeat(n),
      `<a b="<a>"`.repeat(n),
      `<a ${`x="" `.repeat(n)}>`,
      `<style>`.repeat(n),
      `<!-- `.repeat(n),
      `<`.repeat(n),
      ` `.repeat(n * 4),
    ];
    const start = performance.now();
    for (const html of built) stripHtmlToText(html);
    expect(performance.now() - start).toBeLessThan(4_000);
  });
});
