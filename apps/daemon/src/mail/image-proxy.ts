/**
 * Anti-SSRF remote image proxy for email HTML rendering (ADR 0125).
 * Only runs when the user explicitly clicks "Load remote images" or trusts a sender.
 * Strips cookies/referer, blocks private/loopback/link-local/metadata IPs, caps at 10 MiB.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

export function isPrivateOrReservedIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
    return true;
  }
  const v4 = lower.startsWith("::ffff:") ? lower.slice(7) : lower;
  const parts = v4.split(".").map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b! >= 16 && b! <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b! >= 64 && b! <= 127) return true;
    if (a! >= 224) return true;
  }
  return false;
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("invalid remote image URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("only http/https remote images are permitted");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("local hostname refused");
  }
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error("private IP refused");
    return parsed;
  }
  const records = await lookup(host, { all: true });
  if (!records.length) throw new Error("DNS resolution returned no records");
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) throw new Error("resolved to private IP");
  }
  return parsed;
}

export async function fetchRemoteImageAsDataUri(rawUrl: string): Promise<string | null> {
  try {
    const url = await assertPublicHttpUrl(rawUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        headers: {
          "User-Agent": "DeskfolkMail/1.0",
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") ?? "image/png").split(";")[0]!.trim().toLowerCase();
      if (!ct.startsWith("image/") || ct === "image/svg+xml") return null;
      const lenHeader = Number(res.headers.get("content-length") ?? "0");
      if (lenHeader > MAX_REMOTE_IMAGE_BYTES) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_REMOTE_IMAGE_BYTES) return null;
      return `data:${ct};base64,${Buffer.from(buf).toString("base64")}`;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
