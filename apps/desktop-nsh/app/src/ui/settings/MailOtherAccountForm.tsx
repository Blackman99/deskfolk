/**
 * Collapsible "Add another email provider" form inside Settings › Mail (ADR 0125):
 * supports iCloud, Outlook, QQ, 163, 126, enterprise mail, Fastmail, and custom IMAP/SMTP.
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  detectMailPresetForEmail,
  MAIL_PROVIDER_PRESETS,
  type MailAuthKind,
  type MailProviderPresetId,
} from "@real-bot/protocol";
import { openExternalLink } from "../../m/open-link.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Select } from "../Select";
import { MailProviderLogo } from "../mail/MailProviderLogo";

const OTHER_PRESETS = MAIL_PROVIDER_PRESETS.filter((p) => p.id !== "gmail");

const PRESET_LABELS: Record<MailProviderPresetId, string> = {
  icloud: "iCloud Mail",
  gmail: "Gmail",
  outlook: "Outlook / Microsoft 365",
  qq: "QQ 邮箱",
  "163": "163 网易邮箱",
  "126": "126 网易邮箱",
  exmail: "腾讯企业邮",
  alimail: "阿里企业邮",
  feishu_mail: "飞书邮箱",
  lark_mail: "Lark Mail",
  fastmail: "Fastmail",
  custom: "自定义 IMAP / SMTP",
};

export function MailOtherAccountForm() {
  const m = () => copy().mail;
  const preset = signal<MailProviderPresetId>("icloud");
  const email = signal("");
  const label = signal("");
  const authKind = signal<MailAuthKind>("password");
  const credential = signal("");
  const imapHost = signal("imap.mail.me.com");
  const imapPort = signal("993");
  const smtpHost = signal("smtp.mail.me.com");
  const smtpPort = signal("587");
  const oauthClientId = signal("");
  const oauthClientSecret = signal("");
  const oauthFlowId = signal<string | null>(null);
  const busy = signal(false);

  const currentPreset = () => MAIL_PROVIDER_PRESETS.find((p) => p.id === preset()) ?? OTHER_PRESETS[0]!;

  function applyPreset(id: MailProviderPresetId): void {
    preset.set(id);
    const found = MAIL_PROVIDER_PRESETS.find((p) => p.id === id);
    if (!found) return;
    authKind.set(runtime.hosted && found.authKinds.includes("password") ? "password" : found.defaultAuthKind);
    if (found.imap.host) imapHost.set(found.imap.host);
    imapPort.set(String(found.imap.port));
    if (found.smtp.host) smtpHost.set(found.smtp.host);
    smtpPort.set(String(found.smtp.port));
  }

  async function startOAuthSignIn(): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    const provider = authKind() === "oauth_microsoft" ? "oauth_microsoft" : "oauth_google";
    busy.set(true);
    try {
      const flow = await api.startMailOAuth({
        provider,
        client_id: oauthClientId().trim() || undefined,
        client_secret: oauthClientSecret().trim() || undefined,
        login_hint: email().trim() || undefined,
      });
      oauthFlowId.set(flow.id);
      await openExternalLink(flow.auth_url);
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await api.mailOAuthStatus(flow.id);
        if (st.status === "completed") {
          const resolvedEmail = st.email || email().trim();
          if (resolvedEmail && !email().trim()) email.set(resolvedEmail);
          showToast("OAuth connected");
          break;
        }
        if (st.status === "failed") {
          showToast(st.error ?? "OAuth failed");
          oauthFlowId.set(null);
          break;
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  }

  async function addAccount(): Promise<void> {
    const api = runtime.client;
    if (!api || !email().trim()) return;
    busy.set(true);
    try {
      const created = await api.createMailAccount({
        email: email().trim(),
        label: label().trim() || email().trim(),
        provider_preset: preset(),
        auth_kind: authKind(),
        imap: { host: imapHost().trim(), port: Number(imapPort()) || 993 },
        smtp: { host: smtpHost().trim(), port: Number(smtpPort()) || 465 },
        credential: credential().trim() || undefined,
        oauth_flow_id: oauthFlowId() ?? undefined,
        oauth_client_id: oauthClientId().trim() || undefined,
      });
      void api.syncMailAccount(created.id).catch(() => undefined);
      email.set("");
      label.set("");
      credential.set("");
      oauthFlowId.set(null);
      showToast(`Added ${created.email}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  }

  return (
    <View testID="mail-other-providers-panel" class="flex-col gap-2 pt-3 border-t border-line-subtle">
      <Select
        testID="mail-other-preset"
        size="sm"
        value={preset()}
        options={MAIL_PROVIDER_PRESETS.map((p) => ({ value: p.id, label: PRESET_LABELS[p.id] ?? p.id.toUpperCase() }))}
        renderLeading={(value) => <MailProviderLogo preset={value} size={18} />}
        onChange={(v) => applyPreset(v as MailProviderPresetId)}
      />
      <If when={currentPreset().authKinds.length > 1}>
        <Select
          size="sm"
          value={authKind()}
          options={currentPreset().authKinds.map((k) => ({
            value: k,
            label: k === "password" ? m().credentialPlaceholder : k === "oauth_google" ? "Google OAuth 2.0" : "Microsoft OAuth 2.0",
          }))}
          onChange={(v) => authKind.set(v as MailAuthKind)}
        />
      </If>
      <Input
        testID="mail-add-email"
        value={email()}
        onChange={(e) => {
          email.set(e.value);
          const detected = detectMailPresetForEmail(e.value);
          if (detected && detected.id !== preset()) applyPreset(detected.id);
        }}
        placeholder="you@example.com"
        class="h-8 px-2.5 text-[13px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
      />
      <Input
        value={label()}
        onChange={(e) => label.set(e.value)}
        placeholder="Account label (optional)"
        class="h-8 px-2.5 text-[13px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
      />
      <If
        when={authKind() === "password"}
        else={
          <If
            when={runtime.hosted}
            else={
              <View class="flex-col gap-2">
                <Input
                  value={oauthClientId()}
                  onChange={(e) => oauthClientId.set(e.value)}
                  placeholder="Custom OAuth Client ID (optional)"
                  class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                />
                <Input
                  value={oauthClientSecret()}
                  onChange={(e) => oauthClientSecret.set(e.value)}
                  placeholder="OAuth Client Secret (optional)"
                  masked
                  class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                />
                <Button size="sm" variant="secondary" disabled={busy()} onPress={() => void startOAuthSignIn()}>
                  {m().oauthSignIn}
                </Button>
              </View>
            }
          >
            <Text class="text-[12px] leading-[1.45] text-ink-muted">{m().remoteOAuthHint}</Text>
          </If>
        }
      >
        <Input
          testID="mail-add-credential"
          value={credential()}
          onChange={(e) => credential.set(e.value)}
          placeholder={m().credentialPlaceholder}
          masked
          class="h-8 px-2.5 text-[13px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
        />
      </If>
      <If when={preset() === "custom"}>
        <View class="flex-row gap-2">
          <Input value={imapHost()} onChange={(e) => imapHost.set(e.value)} placeholder="IMAP host" class="flex-1 h-8 px-2 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink" />
          <Input value={imapPort()} onChange={(e) => imapPort.set(e.value)} placeholder="993" class="w-20 h-8 px-2 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink" />
        </View>
        <View class="flex-row gap-2">
          <Input value={smtpHost()} onChange={(e) => smtpHost.set(e.value)} placeholder="SMTP host" class="flex-1 h-8 px-2 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink" />
          <Input value={smtpPort()} onChange={(e) => smtpPort.set(e.value)} placeholder="465" class="w-20 h-8 px-2 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink" />
        </View>
      </If>
      <View class="flex-row justify-end pt-1">
        <Button testID="mail-add-submit" size="sm" variant="primary" disabled={busy() || !email().trim()} onPress={() => void addAccount()}>
          {m().addAccount}
        </Button>
      </View>
    </View>
  );
}
