/**
 * S/MIME identity & peer certificate store (ADR 0125).
 * Public certificates are stored in `mail_smime_certs`; encrypted `.p12` private key bundles
 * live under `<dataDir>/mail-smime/<id>.p12` (mode 0600) with passphrases stored in Keychain
 * under `mail-smime:<id>`.
 */
import { mailSmimeKeychainName, normalizeMailAddress, type MailSmimeCert } from "@real-bot/protocol";
import { HttpError } from "../errors";
import { isoNow, ulid } from "../ids";
import { keyMutation, planKey, requireNonEmpty, type StoreContext } from "./shared";

export type SmimeCertRow = {
  id: string;
  kind: "identity" | "peer";
  email: string;
  subject: string;
  issuer: string;
  fingerprint: string;
  pem_cert: string;
  p12_relpath: string | null;
  not_before: string;
  not_after: string;
  has_private_key: number;
  trusted: number;
  created_at: string;
};

function toSmimeCert(row: SmimeCertRow): MailSmimeCert {
  return {
    id: row.id,
    kind: row.kind,
    email: row.email,
    subject: row.subject,
    issuer: row.issuer,
    fingerprint: row.fingerprint,
    not_before: row.not_before,
    not_after: row.not_after,
    has_private_key: row.has_private_key !== 0,
    trusted: row.trusted !== 0,
    created_at: row.created_at,
  };
}

export function listMailSmimeCerts(ctx: StoreContext, kind?: "identity" | "peer"): MailSmimeCert[] {
  const rows = kind
    ? ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE kind = ? ORDER BY email ASC, created_at DESC").all(kind)
    : ctx.db.query<SmimeCertRow, []>("SELECT * FROM mail_smime_certs ORDER BY kind ASC, email ASC").all();
  return rows.map(toSmimeCert);
}

export function getMailSmimeCertRow(ctx: StoreContext, id: string): SmimeCertRow | null {
  return ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE id = ?").get(id) ?? null;
}

export function findPeerSmimeCertsByEmails(ctx: StoreContext, emails: string[]): Map<string, SmimeCertRow> {
  const map = new Map<string, SmimeCertRow>();
  for (const raw of emails) {
    const email = normalizeMailAddress(raw);
    const row = ctx.db
      .query<SmimeCertRow, [string]>(
        "SELECT * FROM mail_smime_certs WHERE email = ? AND trusted = 1 ORDER BY kind ASC, not_after DESC LIMIT 1",
      )
      .get(email);
    if (row) map.set(email, row);
  }
  return map;
}

export function upsertMailSmimeCertSync(
  ctx: StoreContext,
  input: {
    id?: string;
    kind: "identity" | "peer";
    email: string;
    subject: string;
    issuer: string;
    fingerprint: string;
    pem_cert: string;
    p12_relpath?: string | null;
    not_before: string;
    not_after: string;
    has_private_key: boolean;
    trusted?: boolean;
    passphrase?: string;
  },
): MailSmimeCert {
  const email = normalizeMailAddress(requireNonEmpty("email", input.email));
  const fp = requireNonEmpty("fingerprint", input.fingerprint).toUpperCase();
  const existing = ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE fingerprint = ?").get(fp);
  const id = existing?.id ?? input.id ?? ulid();
  const now = isoNow();
  if (existing) {
    ctx.db.run(
      `UPDATE mail_smime_certs SET kind = ?, email = ?, subject = ?, issuer = ?, pem_cert = ?, p12_relpath = ?, not_before = ?, not_after = ?, has_private_key = ?, trusted = ? WHERE id = ?`,
      [
        input.kind,
        email,
        input.subject,
        input.issuer,
        input.pem_cert,
        input.p12_relpath ?? existing.p12_relpath,
        input.not_before,
        input.not_after,
        input.has_private_key ? 1 : existing.has_private_key,
        input.trusted === false ? 0 : 1,
        id,
      ],
    );
  } else {
    ctx.db.run(
      `INSERT INTO mail_smime_certs (id, kind, email, subject, issuer, fingerprint, pem_cert, p12_relpath, not_before, not_after, has_private_key, trusted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.kind,
        email,
        input.subject,
        input.issuer,
        fp,
        input.pem_cert,
        input.p12_relpath ?? null,
        input.not_before,
        input.not_after,
        input.has_private_key ? 1 : 0,
        input.trusted === false ? 0 : 1,
        now,
      ],
    );
  }
  if (input.passphrase !== undefined) {
    planKey(ctx, mailSmimeKeychainName(id), input.passphrase);
  }
  return toSmimeCert(ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE id = ?").get(id)!);
}

export async function upsertMailSmimeCert(
  ctx: StoreContext,
  input: Parameters<typeof upsertMailSmimeCertSync>[1],
): Promise<MailSmimeCert> {
  return keyMutation(ctx, () => upsertMailSmimeCertSync(ctx, input));
}

/**
 * Insert-only caching for peer certificates discovered on incoming signed mail.
 * Never overwrites an existing identity cert and defaults to `trusted = 0` until the user explicitly trusts it.
 */
export function upsertDiscoveredPeerCertSync(
  ctx: StoreContext,
  input: {
    email: string;
    subject: string;
    issuer: string;
    fingerprint: string;
    pem_cert: string;
    not_before: string;
    not_after: string;
  },
): MailSmimeCert | null {
  const email = normalizeMailAddress(requireNonEmpty("email", input.email));
  const fp = requireNonEmpty("fingerprint", input.fingerprint).toUpperCase();
  const existing = ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE fingerprint = ?").get(fp);
  if (existing) return null;
  const id = ulid();
  ctx.db.run(
    `INSERT OR IGNORE INTO mail_smime_certs (id, kind, email, subject, issuer, fingerprint, pem_cert, p12_relpath, not_before, not_after, has_private_key, trusted, created_at)
     VALUES (?, 'peer', ?, ?, ?, ?, ?, NULL, ?, ?, 0, 0, ?)`,
    [id, email, input.subject, input.issuer, fp, input.pem_cert, input.not_before, input.not_after, isoNow()],
  );
  const row = ctx.db.query<SmimeCertRow, [string]>("SELECT * FROM mail_smime_certs WHERE id = ?").get(id);
  return row ? toSmimeCert(row) : null;
}

export function setMailSmimeCertTrusted(ctx: StoreContext, id: string, trusted: boolean): MailSmimeCert {
  const row = getMailSmimeCertRow(ctx, id);
  if (!row) throw new HttpError(404, "not_found", `S/MIME cert ${id} not found`);
  ctx.db.run("UPDATE mail_smime_certs SET trusted = ? WHERE id = ?", [trusted ? 1 : 0, id]);
  return toSmimeCert(getMailSmimeCertRow(ctx, id)!);
}

export async function getMailSmimePassphrase(ctx: StoreContext, id: string): Promise<string | null> {
  return ctx.keys.read(mailSmimeKeychainName(id));
}

export function deleteMailSmimeCertSync(ctx: StoreContext, id: string): SmimeCertRow {
  const row = getMailSmimeCertRow(ctx, id);
  if (!row) throw new HttpError(404, "not_found", `S/MIME cert ${id} not found`);
  ctx.db.run("DELETE FROM mail_smime_certs WHERE id = ?", [id]);
  if (row.has_private_key) {
    planKey(ctx, mailSmimeKeychainName(id), "");
  }
  return row;
}

export async function deleteMailSmimeCert(ctx: StoreContext, id: string): Promise<SmimeCertRow> {
  return keyMutation(ctx, () => deleteMailSmimeCertSync(ctx, id));
}
