/**
 * Email conversation threading (JWZ-style References / In-Reply-To with normalized subject fallback).
 */
import { createHash } from "node:crypto";

const SUBJECT_PREFIX = /^(?:\s*(?:re|fwd|fw|aw|sv|vs|回复|转发|答复)\s*(?:\[\d+\])?\s*[:：]\s*)+/i;

export function normalizeThreadSubject(subject: string): string {
  return subject.replace(SUBJECT_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function normalizeMessageId(id: string | null | undefined): string | null {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  const m = /<([^>]+)>/.exec(trimmed);
  return (m ? m[1]! : trimmed).trim().toLowerCase();
}

/**
 * Compute a stable thread key from References / In-Reply-To / Message-ID / normalized subject.
 * When `existingThreadId` is found in `mail.sqlite` for any referenced Message-ID, callers use that
 * directly; this provides the deterministic root key otherwise.
 */
export function computeThreadId(input: {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  lookupByMessageId?: (msgId: string) => string | null;
  lookupBySubject?: (normSubject: string) => string | null;
}): string {
  const candidates: string[] = [];
  for (const ref of input.references) {
    const norm = normalizeMessageId(ref);
    if (norm) candidates.push(norm);
  }
  const reply = normalizeMessageId(input.inReplyTo);
  if (reply && !candidates.includes(reply)) candidates.push(reply);
  const self = normalizeMessageId(input.messageId);
  if (self && !candidates.includes(self)) candidates.push(self);

  if (input.lookupByMessageId) {
    for (const cid of candidates) {
      const hit = input.lookupByMessageId(cid);
      if (hit) return hit;
    }
  }

  const normSubject = normalizeThreadSubject(input.subject);
  if (normSubject && input.lookupBySubject) {
    const hit = input.lookupBySubject(normSubject);
    if (hit) return hit;
  }

  const rootSeed = candidates[0] ?? (normSubject ? `subj:${normSubject}` : `msg:${input.messageId}`);
  return `thr_${createHash("sha256").update(rootSeed).digest("hex").slice(0, 20)}`;
}
