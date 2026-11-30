/**
 * A picture that an issue's or PR's text shows, read for the GitHub view (ADR 0118). The window and
 * the phone's page load no picture from the web themselves: NSH's network grant covers only this
 * Mac's runtime, and the hosted page's CSP keeps images to its own origin. So the runtime reads the
 * picture and hands the bytes on, as it does a workspace file's.
 *
 * Only GitHub's own hosts are read. Anybody can write an issue, and a picture on a host of their
 * own would tell them who opened it and when. Every redirect is checked again, and nothing of yours
 * goes with the request (no token, no cookie), so a private repository's pictures, which need your
 * sign-in, are not read: the view then offers them on GitHub instead.
 */
import { HttpError } from "../errors";

/** A picture larger than this is not read: the view offers it on GitHub instead. */
export const GITHUB_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;

/**
 * GitHub's hosts for the pictures in issues and PRs. `github.com/user-attachments/assets/…` and the
 * older `github.com/<owner>/<repo>/assets/…` both redirect to that one S3 bucket. Only that bucket
 * is named, not every `github-production-*` one: anyone can create a bucket with a name like that.
 * Under `githubusercontent.com` are `raw`, `user-images`, `private-user-images`, `camo` (GitHub's
 * own proxy for pictures from elsewhere), `avatars` and `objects`.
 */
const HOSTS = new Set(["github.com", "github-production-user-asset-6210df.s3.amazonaws.com"]);
const SUBDOMAINS_OF = ".githubusercontent.com";

/** Whether `url` is one of GitHub's picture hosts, over HTTPS on its usual port, with no credentials in it. */
export function isGitHubImageUrl(url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return HOSTS.has(host) || (host.endsWith(SUBDOMAINS_OF) && host.length > SUBDOMAINS_OF.length);
}

export type GitHubImage = { bytes: Uint8Array<ArrayBuffer>; contentType: string };

/** Reads a picture from GitHub. Each refusal is an `HttpError` naming why. */
export async function fetchGitHubImage(
  raw: string,
  opts: { fetch?: (url: string, init: RequestInit) => Promise<Response>; signal?: AbortSignal; maxBytes?: number } = {},
): Promise<GitHubImage> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(422, "invalid_args", "url is not a URL");
  }
  if (!isGitHubImageUrl(url)) throw new HttpError(422, "invalid_args", "url is not on GitHub");
  const read = opts.fetch ?? ((u: string, init: RequestInit) => fetch(u, init));
  const maxBytes = opts.maxBytes ?? GITHUB_IMAGE_MAX_BYTES;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = await read(url.href, { method: "GET", redirect: "manual", signal, headers: { Accept: "image/*" } });
    } catch (error) {
      if (opts.signal?.aborted) throw new HttpError(499, "aborted", "the picture is no longer wanted");
      throw new HttpError(502, "upstream_failed", `could not reach ${url.hostname}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const location = res.headers.get("Location");
      if (!location) throw new HttpError(502, "upstream_failed", "redirect without a Location");
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new HttpError(502, "upstream_failed", "redirect to a bad URL");
      }
      if (!isGitHubImageUrl(next)) throw new HttpError(403, "not_github", `redirected off GitHub to ${next.hostname}`);
      url = next;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new HttpError(res.status === 404 ? 404 : 502, res.status === 404 ? "not_found" : "upstream_failed", `GitHub answered ${res.status}`);
    }
    const contentType = (res.headers.get("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!contentType.startsWith("image/")) {
      await res.body?.cancel().catch(() => undefined);
      throw new HttpError(415, "not_an_image", `not a picture (${contentType || "no type"})`);
    }
    const declared = Number(res.headers.get("Content-Length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new HttpError(413, "too_large", "the picture is too large");
    }
    return { bytes: await readCapped(res, maxBytes), contentType };
  }
  throw new HttpError(502, "upstream_failed", "too many redirects");
}

/** The body's bytes, refusing once they pass `maxBytes`: a missing or false `Content-Length` does not let more through. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "too_large", "the picture is too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}
