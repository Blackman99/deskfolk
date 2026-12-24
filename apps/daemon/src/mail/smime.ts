/**
 * Zero-dependency S/MIME (CMS) engine backed by OpenSSL CLI (ADR 0125).
 * Supports PKCS#12 (.p12/.pfx) & X.509 (.cer/.pem) inspection, CMS signing (`multipart/signed`),
 * signature verification + signer certificate extraction, and CMS AES-256 encryption/decryption.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MailSmimeInfo } from "@real-bot/protocol";

let cachedOpensslBin: string | null | undefined;

export function findOpensslBinary(): string | null {
  if (cachedOpensslBin !== undefined) return cachedOpensslBin;
  const candidates = process.platform === "darwin"
    ? ["/opt/homebrew/bin/openssl", "/usr/local/bin/openssl", "/usr/bin/openssl", "openssl"]
    : ["openssl"];
  for (const bin of candidates) {
    try {
      const res = Bun.spawnSync([bin, "cms", "-help"], { stdout: "pipe", stderr: "pipe" });
      // `openssl cms -help` exits 0 on OpenSSL 3 and LibreSSL 3.x when CMS is compiled in.
      if (res.exitCode === 0) {
        cachedOpensslBin = bin;
        return bin;
      }
    } catch {
      // try next
    }
  }
  cachedOpensslBin = null;
  return null;
}

function runOpenssl(args: string[], input?: Uint8Array): { ok: boolean; stdout: Uint8Array; stderr: string } {
  const bin = findOpensslBinary();
  if (!bin) return { ok: false, stdout: new Uint8Array(0), stderr: "openssl binary not found on system" };
  const res = Bun.spawnSync([bin, ...args], {
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: res.exitCode === 0,
    stdout: new Uint8Array(res.stdout),
    stderr: new TextDecoder().decode(res.stderr).trim(),
  };
}

export type InspectedCert = {
  email: string;
  subject: string;
  issuer: string;
  fingerprint: string;
  notBefore: string;
  notAfter: string;
  pemCert: string;
};

/** Parse X.509 certificate metadata from PEM or DER bytes. */
export function inspectX509Certificate(certBytes: Uint8Array): InspectedCert {
  const text = new TextDecoder("latin1").decode(certBytes);
  const isPem = text.includes("-----BEGIN CERTIFICATE-----");
  const pemRes = isPem
    ? { ok: true, stdout: certBytes, stderr: "" }
    : runOpenssl(["x509", "-inform", "DER", "-outform", "PEM"], certBytes);
  if (!pemRes.ok) throw new Error(`invalid X.509 certificate: ${pemRes.stderr}`);
  const pemCert = new TextDecoder().decode(pemRes.stdout).trim();

  const meta = runOpenssl(
    ["x509", "-noout", "-subject", "-issuer", "-email", "-dates", "-fingerprint", "-sha256"],
    new TextEncoder().encode(pemCert),
  );
  if (!meta.ok) throw new Error(`failed to inspect certificate: ${meta.stderr}`);
  const out = new TextDecoder().decode(meta.stdout);

  const line = (prefix: string) => {
    const m = out.split(/\r?\n/).find((l) => l.toLowerCase().startsWith(prefix.toLowerCase()));
    return m ? m.slice(prefix.length).trim() : "";
  };
  const fpLine = out.split(/\r?\n/).find((l) => l.toLowerCase().includes("fingerprint=")) ?? "";
  const fingerprint = fpLine.split("=").slice(1).join("=").trim().replace(/:/g, "").toUpperCase();
  const subject = line("subject=");
  const issuer = line("issuer=");
  const notBeforeRaw = line("notBefore=");
  const notAfterRaw = line("notAfter=");
  const emailLine = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.includes("@") && !l.includes("=")) ?? "";
  const emailFromSubject = /emailAddress\s*=\s*([^\s,/]+)/i.exec(subject)?.[1] ?? "";
  const email = (emailLine || emailFromSubject).trim().toLowerCase();

  return {
    email,
    subject,
    issuer,
    fingerprint,
    notBefore: toIsoOrRaw(notBeforeRaw),
    notAfter: toIsoOrRaw(notAfterRaw),
    pemCert,
  };
}

function toIsoOrRaw(raw: string): string {
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : raw;
}

/** Extract certificate + private key from PKCS#12 (`.p12` / `.pfx`) using its passphrase. */
export function extractPkcs12(p12Bytes: Uint8Array, passphrase: string): { cert: InspectedCert; keyPem: string } {
  const dir = mkdtempSync(join(tmpdir(), "df-p12-"));
  try {
    const p12Path = join(dir, "id.p12");
    const passPath = join(dir, "pass.txt");
    writeFileSync(p12Path, p12Bytes, { mode: 0o600 });
    writeFileSync(passPath, passphrase, { mode: 0o600 });

    const certRes = runOpenssl(["pkcs12", "-in", p12Path, "-clcerts", "-nokeys", "-passin", `file:${passPath}`]);
    if (!certRes.ok) throw new Error(`PKCS#12 certificate read failed: ${certRes.stderr}`);
    const keyRes = runOpenssl(["pkcs12", "-in", p12Path, "-nocerts", "-nodes", "-passin", `file:${passPath}`]);
    if (!keyRes.ok) throw new Error(`PKCS#12 private key read failed: ${keyRes.stderr}`);

    const cert = inspectX509Certificate(certRes.stdout);
    const keyPem = new TextDecoder().decode(keyRes.stdout);
    if (!keyPem.includes("PRIVATE KEY")) throw new Error("PKCS#12 bundle contains no private key");
    return { cert, keyPem };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Prepend outer RFC 5322 envelope headers (`Date`, `From`, `To`, `Cc`, `Subject`, `Message-ID`, …)
 * onto an OpenSSL CMS output entity, stripping any duplicate `MIME-Version` header so the final
 * message is compliant with RFC 5322 + RFC 8551 and readable by all mail servers and clients.
 */
export function wrapSmimeWithEnvelopeHeaders(envelopeHeaders: readonly string[], smimeEntityBytes: Uint8Array): Uint8Array {
  const outerWithoutMimeVer = envelopeHeaders.filter((h) => !/^mime-version:/i.test(h));
  const prefix = new TextEncoder().encode(`${outerWithoutMimeVer.join("\r\n")}\r\n`);
  const out = new Uint8Array(prefix.byteLength + smimeEntityBytes.byteLength);
  out.set(prefix, 0);
  out.set(smimeEntityBytes, prefix.byteLength);
  return out;
}

/** Sign a MIME entity into a standard S/MIME `multipart/signed` message. */
export function smimeSignMime(mimeBytes: Uint8Array, signerCertPem: string, signerKeyPem: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "df-sign-"));
  try {
    const certPath = join(dir, "signer.crt");
    const keyPath = join(dir, "signer.key");
    writeFileSync(certPath, signerCertPem, { mode: 0o600 });
    writeFileSync(keyPath, signerKeyPem, { mode: 0o600 });
    const res = runOpenssl(["cms", "-sign", "-signer", certPath, "-inkey", keyPath, "-md", "sha256"], mimeBytes);
    if (!res.ok) throw new Error(`S/MIME sign failed: ${res.stderr}`);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Encrypt a MIME entity with AES-256 for one or more recipient X.509 PEM certificates. */
export function smimeEncryptMime(mimeBytes: Uint8Array, recipientCertPems: readonly string[]): Uint8Array {
  if (!recipientCertPems.length) throw new Error("at least one recipient certificate is required for S/MIME encryption");
  const dir = mkdtempSync(join(tmpdir(), "df-enc-"));
  try {
    const certPaths: string[] = [];
    recipientCertPems.forEach((pem, idx) => {
      const p = join(dir, `r${idx}.crt`);
      writeFileSync(p, pem, { mode: 0o600 });
      certPaths.push(p);
    });
    const res = runOpenssl(["cms", "-encrypt", "-aes256", ...certPaths], mimeBytes);
    if (!res.ok) throw new Error(`S/MIME encrypt failed: ${res.stderr}`);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Decrypt an S/MIME encrypted MIME message using the matching identity cert/key. */
export function smimeDecryptMime(encryptedBytes: Uint8Array, certPem: string, keyPem: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "df-dec-"));
  try {
    const certPath = join(dir, "id.crt");
    const keyPath = join(dir, "id.key");
    writeFileSync(certPath, certPem, { mode: 0o600 });
    writeFileSync(keyPath, keyPem, { mode: 0o600 });
    const res = runOpenssl(["cms", "-decrypt", "-recip", certPath, "-inkey", keyPath], encryptedBytes);
    if (!res.ok) throw new Error(`S/MIME decrypt failed: ${res.stderr}`);
    return res.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Verify an S/MIME signed message and extract both the verified inner MIME and the signer certificate. */
export function smimeVerifyMime(
  signedBytes: Uint8Array,
  trustedCertPems: readonly string[] = [],
): { info: MailSmimeInfo; innerMime: Uint8Array | null; extractedSignerCert: InspectedCert | null } {
  const dir = mkdtempSync(join(tmpdir(), "df-ver-"));
  try {
    const signerOut = join(dir, "signer.pem");
    // Step 1: cryptographic integrity check + extract signer cert (without chain rejection yet).
    const cryptRes = runOpenssl(["cms", "-verify", "-noverify", "-signer", signerOut], signedBytes);
    if (!cryptRes.ok) {
      return {
        info: { state: "signed_invalid", error: cryptRes.stderr || "signature verification failed" },
        innerMime: null,
        extractedSignerCert: null,
      };
    }
    let extracted: InspectedCert | null = null;
    try {
      const pemBytes = readFileSync(signerOut);
      extracted = inspectX509Certificate(pemBytes);
    } catch {
      extracted = null;
    }

    // Step 2: check trust against trusted certs or system CA store.
    let trusted = false;
    if (trustedCertPems.length > 0) {
      const caPath = join(dir, "ca.pem");
      writeFileSync(caPath, trustedCertPems.join("\n"), { mode: 0o600 });
      const trustRes = runOpenssl(["cms", "-verify", "-CAfile", caPath], signedBytes);
      trusted = trustRes.ok;
    } else {
      const trustRes = runOpenssl(["cms", "-verify"], signedBytes);
      trusted = trustRes.ok;
    }

    return {
      info: {
        state: trusted ? "signed_valid" : "signed_untrusted",
        signer_email: extracted?.email ?? null,
        signer_subject: extracted?.subject ?? null,
        signer_issuer: extracted?.issuer ?? null,
        signer_fingerprint: extracted?.fingerprint ?? null,
        expires_at: extracted?.notAfter ?? null,
        error: null,
      },
      innerMime: cryptRes.stdout,
      extractedSignerCert: extracted,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
