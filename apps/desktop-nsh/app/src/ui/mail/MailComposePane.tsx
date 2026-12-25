/**
 * Multi-instance Mail Compose Pane (ADR 0125).
 * Supports account/alias selection, To/Cc/Bcc, subject, body, signatures, S/MIME sign & encrypt
 * with recipient certificate checks, Save Draft, Send (with Undo-Send window), and Schedule Send.
 */
import { effect, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { MailAddress, MailOutboxItem } from "@real-bot/protocol";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { onGlassCard, SEAM_BORDER, SUNKEN_GLASS } from "../glass";
import { Icon } from "../Icon";
import { IconButton } from "../IconButton";
import { narrowWindow } from "../Modal";
import { Select } from "../Select";
import { Switch } from "../Switch";

function parseEmailsInput(raw: string): MailAddress[] {
  return raw
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.includes("@"))
    .map((address) => ({ name: "", address: address.toLowerCase() }));
}

function formatEmailsInput(list: MailAddress[]): string {
  return list.map((a) => a.address).join(", ");
}

export function MailComposePane(props: { draftId: string; page?: boolean; onClose?: () => void }) {
  /** On a glass card (`glass.ts`) this leaves its ground to the card. */
  const glassCard = onGlassCard();
  const seamBorder = () => (glassCard() ? SEAM_BORDER : "border-line");
  const fieldSurface = () => (glassCard() ? `${SUNKEN_GLASS} ${SEAM_BORDER}` : "bg-input-bg border-line");
  const m = () => copy().mail;
  const compact = () => props.page === true || narrowWindow();
  const draft = signal<MailOutboxItem | null>(null);
  const toText = signal("");
  const ccText = signal("");
  const bccText = signal("");
  const showCcBcc = signal(false);
  const subject = signal("");
  const body = signal("");
  const smimeSign = signal(false);
  const smimeEncrypt = signal(false);
  const missingCerts = signal<string[]>([]);
  const scheduleIso = signal("");
  const showSchedule = signal(false);
  const busy = signal(false);

  effect(() => {
    const id = props.draftId;
    const api = runtime.client;
    if (!api || !id) return;
    void api
      .getMailDraft(id)
      .then((item) => {
        draft.set(item);
        toText.set(formatEmailsInput(item.to));
        ccText.set(formatEmailsInput(item.cc));
        bccText.set(formatEmailsInput(item.bcc));
        if (item.cc.length > 0 || item.bcc.length > 0) showCcBcc.set(true);
        subject.set(item.subject);
        body.set(item.text_body);
        smimeSign.set(item.smime_sign);
        smimeEncrypt.set(item.smime_encrypt);
      })
      .catch(() => undefined);
  });

  async function saveDraftNow(): Promise<MailOutboxItem | null> {
    const api = runtime.client;
    const cur = draft();
    if (!api || !cur) return null;
    const updated = await api.patchMailDraft(cur.id, {
      to: parseEmailsInput(toText()),
      cc: parseEmailsInput(ccText()),
      bcc: parseEmailsInput(bccText()),
      subject: subject(),
      text_body: body(),
      smime_sign: smimeSign(),
      smime_encrypt: smimeEncrypt(),
    });
    draft.set(updated);
    return updated;
  }

  async function verifyRecipientCerts(): Promise<boolean> {
    if (!smimeEncrypt()) {
      missingCerts.set([]);
      return true;
    }
    if (parseEmailsInput(bccText()).length > 0) {
      missingCerts.set(["(Bcc cannot be used with S/MIME encryption)"]);
      return false;
    }
    const api = runtime.client;
    if (!api) return false;
    const all = [...parseEmailsInput(toText()), ...parseEmailsInput(ccText())].map((a) => a.address);
    if (!all.length) return true;
    const res = await api.checkMailSmimeRecipients(all);
    missingCerts.set(res.missing);
    return res.ready;
  }

  const hasIdentityCert = () => {
    const fromAddr = (draft()?.from_address ?? "").toLowerCase();
    return mailStore.smimeCerts().some(
      (c) => c.kind === "identity" && c.has_private_key && (!fromAddr || c.email.toLowerCase() === fromAddr || c.id === draft()?.smime_cert_id),
    );
  };

  async function handleSend(scheduledAt?: string | null): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    busy.set(true);
    try {
      const saved = await saveDraftNow();
      if (!saved) return;
      const certsOk = await verifyRecipientCerts();
      if (!certsOk) return;
      await api.sendMailDraft(saved.id, scheduledAt ? { scheduled_at: scheduledAt } : {});
      showToast(scheduledAt ? `${m().scheduleSend}` : m().undoSendBanner);
      props.onClose?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  }

  async function handleDiscard(): Promise<void> {
    const api = runtime.client;
    const cur = draft();
    if (api && cur) {
      await api.deleteMailDraft(cur.id).catch(() => undefined);
    }
    props.onClose?.();
  }

  const accountOptions = () =>
    mailStore.accounts().map((a) => ({ value: a.id, label: `${a.label} <${a.email}>` }));

  return (
    <View testID="mail-compose-pane" class={`flex-1 min-h-0 flex-col ${glassCard() ? "" : "bg-pane"}`}>
      {/* Header actions */}
      <View
        class={`flex-row items-center justify-between gap-2 ${compact() ? "px-2" : "px-4 py-2.5"} border-b ${seamBorder()}`}
        style={props.page ? { paddingTop: safeArea().top, height: 52 + safeArea().top } : undefined}
      >
        <View class="flex-row items-center gap-1.5 min-w-0 shrink">
          <If when={props.page} else={<Icon name="send" size={16} class="tint-brand shrink-0" />}>
            <IconButton
              testID="mail-compose-back"
              icon="chevron-left"
              size="lg"
              label={copy().common.back}
              onPress={() => {
                void saveDraftNow().finally(() => props.onClose?.());
              }}
            />
          </If>
          <Text class="text-[14px] font-semibold text-ink min-w-0 shrink line-clamp-1">{subject().trim() || m().composeTitle}</Text>
        </View>
        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={!compact()}>
            <Button testID="mail-compose-save" size="sm" variant="ghost" disabled={busy()} onPress={() => void saveDraftNow()}>
              {m().saveDraft}
            </Button>
          </If>
          <Button
            testID="mail-compose-schedule-toggle"
            size="sm"
            variant="secondary"
            disabled={busy()}
            onPress={() => showSchedule.set(!showSchedule())}
          >
            {m().scheduleSend}
          </Button>
          <Button testID="mail-compose-send" size="sm" variant="primary" disabled={busy()} onPress={() => void handleSend(null)}>
            {m().send}
          </Button>
          <If when={!compact()}>
            <Button testID="mail-compose-discard" size="sm" variant="ghost" disabled={busy()} onPress={() => void handleDiscard()}>
              {m().discardDraft}
            </Button>
          </If>
        </View>
      </View>

      <If when={showSchedule()}>
        <View class={`flex-row flex-wrap items-center gap-2 px-4 py-2 ${glassCard() ? SUNKEN_GLASS : "bg-input-bg"} border-b ${seamBorder()}`}>
          <Text class="text-[12px] text-ink-secondary">{m().scheduleSend} (ISO):</Text>
          <Input
            testID="mail-compose-schedule-input"
            value={scheduleIso()}
            onChange={(e) => scheduleIso.set(e.value)}
            placeholder="2026-12-26T09:00:00Z"
            class={`flex-1 min-w-[180px] h-8 px-2 text-[12px] ${glassCard() ? SUNKEN_GLASS : "bg-pane"} border ${seamBorder()} rounded-(--radius-control-sm) text-ink`}
          />
          <Button size="sm" variant="primary" disabled={!scheduleIso().trim() || busy()} onPress={() => void handleSend(scheduleIso().trim())}>
            {m().send}
          </Button>
        </View>
      </If>

      <If when={missingCerts().length > 0}>
        <View class="px-4 py-2 bg-warn-bg border-b border-warn-line">
          <Text class="text-[12px] text-warn-text">
            {m().missingRecipientCert}
            {missingCerts().join(", ")}
          </Text>
        </View>
      </If>

      <Scroll class="flex-1 min-h-0 px-4 py-3" style={props.page ? { paddingBottom: Math.max(12, safeArea().bottom) } : undefined}>
        <View class="flex-col gap-2.5">
          {/* From */}
          <If when={draft() && accountOptions().length > 0}>
            <View class="flex-row items-center gap-2">
              <Text class="w-14 text-[12px] text-ink-muted shrink-0">{m().from}</Text>
              <View class="flex-1 min-w-0">
                <Select
                  value={draft()?.account_id ?? ""}
                  options={accountOptions()}
                  onChange={(accId) => {
                    const acc = mailStore.accounts().find((a) => a.id === accId);
                    if (acc && draft()) {
                      void runtime.client?.patchMailDraft(draft()!.id, {
                        account_id: acc.id,
                        from_address: acc.email,
                        from_name: acc.label,
                      }).then((u) => draft.set(u));
                    }
                  }}
                />
              </View>
            </View>
          </If>

          {/* To / Cc / Bcc / Subject */}
          <View class="flex-row items-center gap-2">
            <Text class="w-14 text-[12px] text-ink-muted shrink-0">{m().to}</Text>
            <Input
              testID="mail-compose-to"
              value={toText()}
              onChange={(e) => toText.set(e.value)}
              placeholder="alice@example.com, bob@example.com"
              class={`flex-1 h-9 px-2.5 text-[13px] ${fieldSurface()} border rounded-(--radius-control-sm) text-ink`}
            />
            <If when={compact() && !showCcBcc()}>
              <Button size="sm" variant="ghost" onPress={() => showCcBcc.set(true)}>
                {m().ccBccToggle}
              </Button>
            </If>
          </View>
          <If when={!compact() || showCcBcc()}>
            <View class="flex-row items-center gap-2">
              <Text class="w-14 text-[12px] text-ink-muted shrink-0">{m().cc}</Text>
              <Input
                testID="mail-compose-cc"
                value={ccText()}
                onChange={(e) => ccText.set(e.value)}
                class={`flex-1 h-9 px-2.5 text-[13px] ${fieldSurface()} border rounded-(--radius-control-sm) text-ink`}
              />
            </View>
            <View class="flex-row items-center gap-2">
              <Text class="w-14 text-[12px] text-ink-muted shrink-0">{m().bcc}</Text>
              <Input
                testID="mail-compose-bcc"
                value={bccText()}
                onChange={(e) => bccText.set(e.value)}
                class={`flex-1 h-9 px-2.5 text-[13px] ${fieldSurface()} border rounded-(--radius-control-sm) text-ink`}
              />
            </View>
          </If>
          <View class="flex-row items-center gap-2">
            <Text class="w-14 text-[12px] text-ink-muted shrink-0">{m().subject}</Text>
            <Input
              testID="mail-compose-subject"
              value={subject()}
              onChange={(e) => subject.set(e.value)}
              class={`flex-1 h-9 px-2.5 text-[13px] ${fieldSurface()} border rounded-(--radius-control-sm) text-ink`}
            />
          </View>

          {/* S/MIME Toggles */}
          <View class="flex-row flex-wrap items-center justify-between gap-3 py-1">
            <View class="flex-row flex-wrap items-center gap-4">
              <Switch
                checked={smimeSign() && hasIdentityCert()}
                disabled={!hasIdentityCert()}
                onChange={(v) => smimeSign.set(v)}
                size="sm"
              >
                <Text class={`text-[12px] ${hasIdentityCert() ? "text-ink-secondary" : "text-ink-muted"}`}>{m().smimeSignToggle}</Text>
              </Switch>
              <Switch
                checked={smimeEncrypt()}
                onChange={(v) => {
                  smimeEncrypt.set(v);
                  void verifyRecipientCerts();
                }}
                size="sm"
              >
                <Text class="text-[12px] text-ink-secondary">{m().smimeEncryptToggle}</Text>
              </Switch>
            </View>
            <If when={compact()}>
              <View class="flex-row items-center gap-1.5">
                <Button testID="mail-compose-save" size="sm" variant="ghost" disabled={busy()} onPress={() => void saveDraftNow().then(() => showToast(m().saveDraft))}>
                  {m().saveDraft}
                </Button>
                <Button testID="mail-compose-discard" size="sm" variant="ghost" disabled={busy()} onPress={() => void handleDiscard()}>
                  {m().discardDraft}
                </Button>
              </View>
            </If>
          </View>

          {/* Message Body */}
          <Input
            testID="mail-compose-body"
            value={body()}
            onChange={(e) => body.set(e.value)}
            placeholder={m().bodyPlaceholder}
            multiline
            class={`min-h-[240px] p-3 text-[14px] leading-[22px] ${fieldSurface()} border rounded-(--radius-card-sm) text-ink`}
          />
        </View>
      </Scroll>
    </View>
  );
}
