import { describe, expect, test } from "bun:test";
import { HttpError } from "../errors";
import { fetchGitHubImage, isGitHubImageUrl } from "./image";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ATTACHMENT = "https://github.com/user-attachments/assets/57c7f0ca-03fb-43f2-8883-93192c8e13a0";
const BUCKET = "https://github-production-user-asset-6210df.s3.amazonaws.com/1/2-57c7f0ca.png?X-Amz-Signature=x";

type Seen = { url: string; init: RequestInit };

/** A fake web: each URL's answer, and every request made, in order. */
function web(answers: Record<string, () => Response>) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const answer = answers[url];
    if (!answer) throw new Error(`unexpected request to ${url}`);
    return answer();
  };
  return { fetch, seen };
}

const redirect = (to: string) => () => new Response(null, { status: 302, headers: { Location: to } });
const png = (bytes = PNG, headers: Record<string, string> = {}) => () =>
  new Response(bytes, { status: 200, headers: { "Content-Type": "image/png", ...headers } });

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("GitHub picture hosts", () => {
  test("takes GitHub's own picture hosts over HTTPS", () => {
    for (const ok of [
      ATTACHMENT,
      "https://github.com/SveltePress/sveltepress/assets/12798751/69cbf023-9c73-4630-9c7f-fa1e302e4a3e",
      BUCKET,
      "https://user-images.githubusercontent.com/1/a.png",
      "https://private-user-images.githubusercontent.com/1/a.png?jwt=x",
      "https://raw.githubusercontent.com/o/r/main/a.png",
      "https://camo.githubusercontent.com/abc/def",
      "https://GITHUB.com:443/user-attachments/assets/x",
    ]) {
      expect(isGitHubImageUrl(new URL(ok))).toBe(true);
    }
  });

  test("refuses other hosts, look-alikes, other buckets, plain HTTP, other ports and credentials", () => {
    for (const bad of [
      "http://github.com/user-attachments/assets/x",
      "https://github.com.evil.example/x.png",
      "https://evilgithub.com/x.png",
      "https://githubusercontent.com/x.png",
      "https://evil-githubusercontent.com/x.png",
      "https://github-production-anything.s3.amazonaws.com/x.png",
      "https://s3.amazonaws.com/github-production-user-asset-6210df/x.png",
      "https://github.com:8443/x.png",
      "https://user:pass@github.com/x.png",
      "https://example.com/track.png",
    ]) {
      expect(isGitHubImageUrl(new URL(bad))).toBe(false);
    }
  });
});

describe("fetchGitHubImage", () => {
  test("follows GitHub's redirect to its bucket and returns the bytes and their type", async () => {
    const { fetch, seen } = web({ [ATTACHMENT]: redirect(BUCKET), [BUCKET]: png() });
    const image = await fetchGitHubImage(ATTACHMENT, { fetch });
    expect(image.contentType).toBe("image/png");
    expect([...image.bytes]).toEqual([...PNG]);
    expect(seen.map((s) => s.url)).toEqual([ATTACHMENT, BUCKET]);
    // Redirects are followed by hand, so each hop is checked; nothing of the user's goes along.
    for (const { init } of seen) {
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
      expect(new Headers(init.headers).has("Cookie")).toBe(false);
    }
  });

  test("resolves a relative redirect against the URL it came from", async () => {
    const next = "https://github.com/user-attachments/assets/other";
    const { fetch } = web({ [ATTACHMENT]: redirect("/user-attachments/assets/other"), [next]: png() });
    expect((await fetchGitHubImage(ATTACHMENT, { fetch })).contentType).toBe("image/png");
  });

  test("never asks a host off GitHub, first or after a redirect", async () => {
    const { fetch, seen } = web({ [ATTACHMENT]: redirect("https://tracker.example/pixel.png") });
    expect((await refusal(fetchGitHubImage("https://tracker.example/pixel.png", { fetch }))).status).toBe(422);
    expect(seen).toHaveLength(0);
    const off = await refusal(fetchGitHubImage(ATTACHMENT, { fetch }));
    expect(off.code).toBe("not_github");
    expect(seen.map((s) => s.url)).toEqual([ATTACHMENT]);
  });

  test("refuses what is not a URL", async () => {
    expect((await refusal(fetchGitHubImage("not a url"))).status).toBe(422);
  });

  test("stops after five redirects", async () => {
    const hop = (i: number) => `https://github.com/hop/${i}`;
    const answers: Record<string, () => Response> = {};
    for (let i = 0; i < 10; i++) answers[hop(i)] = redirect(hop(i + 1));
    const { fetch, seen } = web(answers);
    expect((await refusal(fetchGitHubImage(hop(0), { fetch }))).status).toBe(502);
    expect(seen).toHaveLength(6);
  });

  test("refuses an answer that is not a picture", async () => {
    const { fetch } = web({ [ATTACHMENT]: () => new Response("<html>", { status: 200, headers: { "Content-Type": "text/html" } }) });
    expect((await refusal(fetchGitHubImage(ATTACHMENT, { fetch }))).code).toBe("not_an_image");
  });

  test("passes a missing picture on as not found, and other failures as upstream", async () => {
    const missing = web({ [ATTACHMENT]: () => new Response("", { status: 404 }) });
    expect((await refusal(fetchGitHubImage(ATTACHMENT, { fetch: missing.fetch }))).status).toBe(404);
    const broken = web({ [ATTACHMENT]: () => new Response("", { status: 500 }) });
    expect((await refusal(fetchGitHubImage(ATTACHMENT, { fetch: broken.fetch }))).status).toBe(502);
    const offline = { fetch: async () => { throw new TypeError("network down"); } };
    expect((await refusal(fetchGitHubImage(ATTACHMENT, offline))).code).toBe("upstream_failed");
  });

  test("refuses a picture over the limit, whether or not its length was declared", async () => {
    const big = new Uint8Array(64);
    const declared = web({ [ATTACHMENT]: png(big, { "Content-Length": "64" }) });
    expect((await refusal(fetchGitHubImage(ATTACHMENT, { fetch: declared.fetch, maxBytes: 32 }))).status).toBe(413);
    const streamed = web({
      [ATTACHMENT]: () =>
        new Response(new ReadableStream({ start(c) { c.enqueue(big.subarray(0, 32)); c.enqueue(big.subarray(32)); c.close(); } }), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
    });
    expect((await refusal(fetchGitHubImage(ATTACHMENT, { fetch: streamed.fetch, maxBytes: 32 }))).code).toBe("too_large");
  });
});
