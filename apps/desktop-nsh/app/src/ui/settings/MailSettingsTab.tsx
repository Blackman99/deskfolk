/**
 * Settings > Mail tab (ADR 0125):
 * - System Default Mail Reader registration (`mailto:` / `.eml`)
 * - Connected email accounts (Provider preset wizard, password/auth code, Google & Microsoft OAuth2 PKCE,
 *   Test Connection, Sync Now, per-account Bot access gate)
 * - Global preferences (Undo-Send seconds, Block remote images)
 * - S/MIME certificate inventory & `.mbox`/`.eml` import
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  detectMailPresetForEmail,
  MAIL_PROVIDER_PRESETS,
  type MailAuthKind,
  type MailProviderPresetId,
} from "@real-bot/protocol";
import { readShellBridge } from "../../m/desktop-shell.ts";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { openExternalLink } from "../../m/open-link.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Select } from "../Select";
import { Switch } from "../Switch";
import { SettingsCard } from "./SettingsCard";
import { SettingsCardHeader } from "./SettingsCardHeader";
import { SettingsRow } from "./SettingsRow";

export function MailSettingsTab() {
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
  const isDefaultMail = signal(false);
  const importPath = signal("");
  const p12Path = signal("");
  const p12Pass = signal("");
  const peerCertPath = signal("");

  const currentPreset = () => MAIL_PROVIDER_PRESETS.find((p) => p.id === preset()) ?? MAIL_PROVIDER_PRESETS[0]!;

  effect(() => {
    void mailStore.ensureLoaded(runtime.client);
    const bridge = readShellBridge();
    if (bridge?.invoke) {
      void bridge
        .invoke("mail_default_status")
        .then((res) => {
          if (res && typeof res === "object" && (res as { is_default?: boolean }).is_default) {
            isDefaultMail.set(true);
          }
        })
        .catch(() => undefined);
    }
  });

  function applyPreset(id: MailProviderPresetId): void {
    preset.set(id);
    const found = MAIL_PROVIDER_PRESETS.find((p) => p.id === id);
    if (!found) return;
    authKind.set(found.defaultAuthKind);
    if (found.imap.host) imapHost.set(found.imap.host);
    imapPort.set(String(found.imap.port));
    if (found.smtp.host) smtpHost.set(found.smtp.host);
    smtpPort.set(String(found.smtp.port));
  }

  async function setAsDefaultMailApp(): Promise<void> {
    const bridge = readShellBridge();
    if (!bridge?.invoke) return;
    try {
      await bridge.invoke("mail_set_as_default");
      isDefaultMail.set(true);
      showToast(m().alreadyDefaultMail);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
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
      // Poll until completed or timeout
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await api.mailOAuthStatus(flow.id);
        if (st.status === "completed") {
          if (st.email && !email().trim()) email.set(st.email);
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
    <Scroll testID="settings-mail-tab" class="flex-1 min-h-0">
      <View class="flex-col gap-4 pb-6">
        {/* Default Mail Reader */}
        <SettingsCard>
          <SettingsCardHeader title={m().defaultMailTitle} subtitle={m().defaultMailDesc} />
          <View class="px-4 pb-3 flex-row items-center justify-between">
            <Text class="text-[13px] text-ink-secondary">
              {isDefaultMail() ? m().alreadyDefaultMail : m().defaultMailTitle}
            </Text>
            <Button
              testID="mail-set-default-btn"
              size="sm"
              variant={isDefaultMail() ? "secondary" : "primary"}
              onPress={() => void setAsDefaultMailApp()}
            >
              {isDefaultMail() ? m().alreadyDefaultMail : m().setAsDefaultMail}
            </Button>
          </View>
        </SettingsCard>

        {/* Connected Accounts */}
        <SettingsCard>
          <SettingsCardHeader title={m().accountsSection} subtitle={m().emptyAccountsDesc} />
          <View class="px-4 pb-3 flex-col gap-3">
            <Each of={mailStore.accounts()} key={(a) => a.id}>
              {(acc) => (
                <View class="flex-col gap-2 p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-col">
                      <Text class="text-[13px] font-semibold text-ink">{acc().label}</Text>
                      <Text class="text-[12px] text-ink-muted">
                        {acc().email} · {acc().provider_preset} · {acc().status}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          void runtime.client?.testMailAccount(acc().id).then((r) =>
                            showToast(r.ok ? `OK (${r.folderCount ?? 0} folders)` : `Failed: ${r.error ?? "error"}`),
                          )
                        }
                      >
                        {m().testConnection}
                      </Button>
                      <Button size="sm" variant="secondary" onPress={() => void runtime.client?.syncMailAccount(acc().id)}>
                        {m().syncNow}
                      </Button>
                      <Button size="sm" variant="ghost" onPress={() => void runtime.client?.deleteMailAccount(acc().id)}>
                        {m().delete}
                      </Button>
                    </View>
                  </View>
                </View>
              )}
            </Each>

            {/* Add Account Form */}
            <View class="flex-col gap-2 pt-2 border-t border-line">
              <Text class="text-[13px] font-semibold text-ink">{m().addAccount}</Text>
              <Select
                value={preset()}
                options={MAIL_PROVIDER_PRESETS.map((p) => ({ value: p.id, label: p.id.toUpperCase() }))}
                onChange={(v) => applyPreset(v as MailProviderPresetId)}
              />
              <If when={currentPreset().authKinds.length > 1}>
                <Select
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
                class="h-8 px-2.5 text-[13px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <Input
                value={label()}
                onChange={(e) => label.set(e.value)}
                placeholder="Account label (optional)"
                class="h-8 px-2.5 text-[13px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <If
                when={authKind() === "password"}
                else={
                  <View class="flex-col gap-2">
                    <Input
                      value={oauthClientId()}
                      onChange={(e) => oauthClientId.set(e.value)}
                      placeholder="Custom OAuth Client ID (optional)"
                      class="h-8 px-2.5 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
                    />
                    <Input
                      value={oauthClientSecret()}
                      onChange={(e) => oauthClientSecret.set(e.value)}
                      placeholder="OAuth Client Secret (optional, required by some Google Desktop clients)"
                      masked
                      class="h-8 px-2.5 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
                    />
                    <Button size="sm" variant="secondary" disabled={busy()} onPress={() => void startOAuthSignIn()}>
                      {m().oauthSignIn}
                    </Button>
                  </View>
                }
              >
                <Input
                  testID="mail-add-credential"
                  value={credential()}
                  onChange={(e) => credential.set(e.value)}
                  placeholder={m().credentialPlaceholder}
                  masked
                  class="h-8 px-2.5 text-[13px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
                />
              </If>
              <If when={preset() === "custom"}>
                <View class="flex-row gap-2">
                  <Input value={imapHost()} onChange={(e) => imapHost.set(e.value)} placeholder="IMAP host" class="flex-1 h-8 px-2 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink" />
                  <Input value={imapPort()} onChange={(e) => imapPort.set(e.value)} placeholder="993" class="w-20 h-8 px-2 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink" />
                </View>
                <View class="flex-row gap-2">
                  <Input value={smtpHost()} onChange={(e) => smtpHost.set(e.value)} placeholder="SMTP host" class="flex-1 h-8 px-2 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink" />
                  <Input value={smtpPort()} onChange={(e) => smtpPort.set(e.value)} placeholder="465" class="w-20 h-8 px-2 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink" />
                </View>
              </If>
              <View class="flex-row justify-end">
                <Button testID="mail-add-submit" size="sm" variant="primary" disabled={busy() || !email().trim()} onPress={() => void addAccount()}>
                  {m().addAccount}
                </Button>
              </View>
            </View>
          </View>
        </SettingsCard>

        {/* Global Preferences */}
        <SettingsCard>
          <SettingsRow title={m().blockRemoteImagesLabel} desc={m().remoteImagesBlocked}>
            <Switch
              checked={mailStore.preferences().block_remote_images}
              onChange={(v) => void runtime.client?.patchMailPreferences({ block_remote_images: v })}
            />
          </SettingsRow>
          <SettingsRow title={m().undoSecondsLabel} desc={m().undoSendBanner} last>
            <View class="w-[120px]">
              <Select
                value={String(mailStore.preferences().undo_send_seconds)}
                options={[
                  { value: "0", label: "0s" },
                  { value: "5", label: "5s" },
                  { value: "10", label: "10s" },
                  { value: "20", label: "20s" },
                  { value: "30", label: "30s" },
                ]}
                onChange={(v) => void runtime.client?.patchMailPreferences({ undo_send_seconds: Number(v) })}
              />
            </View>
          </SettingsRow>
        </SettingsCard>

        {/* S/MIME & Local Archive Import */}
        <SettingsCard>
          <SettingsCardHeader title={m().smimeCertsTitle} subtitle={m().importMbox} />
          <View class="px-4 pb-3 flex-col gap-2">
            <Each of={mailStore.smimeCerts()} key={(c) => c.id}>
              {(cert) => (
                <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <View class="flex-col min-w-0 shrink">
                    <Text class="text-[12px] font-medium text-ink">
                      {cert().email} ({cert().kind}) · {cert().trusted ? "Trusted" : "Untrusted"}
                    </Text>
                    <Text class="text-[11px] text-ink-muted line-clamp-1">{cert().subject}</Text>
                  </View>
                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <If when={cert().kind === "peer"}>
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => void runtime.client?.setMailSmimeCertTrusted(cert().id, !cert().trusted)}
                      >
                        {cert().trusted ? "Untrust" : "Trust"}
                      </Button>
                    </If>
                    <Button size="sm" variant="ghost" onPress={() => void runtime.client?.deleteMailSmimeCert(cert().id)}>
                      {m().delete}
                    </Button>
                  </View>
                </View>
              )}
            </Each>
            {/* Import S/MIME identity (.p12/.pfx) */}
            <View class="flex-row items-center gap-2 pt-2 border-t border-line">
              <Input
                value={p12Path()}
                onChange={(e) => p12Path.set(e.value)}
                placeholder="/path/to/identity.p12"
                class="flex-1 h-8 px-2.5 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <Input
                value={p12Pass()}
                onChange={(e) => p12Pass.set(e.value)}
                placeholder="Passphrase"
                masked
                class="w-32 h-8 px-2 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!p12Path().trim()}
                onPress={() => {
                  void runtime.client
                    ?.importMailSmimeCert({ kind: "identity", file_path: p12Path().trim(), passphrase: p12Pass() })
                    .then(() => {
                      p12Path.set("");
                      p12Pass.set("");
                      showToast(m().importP12);
                    })
                    .catch((e) => showToast(e instanceof Error ? e.message : String(e)));
                }}
              >
                {m().importP12}
              </Button>
            </View>
            {/* Import S/MIME peer certificate (.cer/.pem) */}
            <View class="flex-row items-center gap-2">
              <Input
                value={peerCertPath()}
                onChange={(e) => peerCertPath.set(e.value)}
                placeholder="/path/to/recipient.cer or .pem"
                class="flex-1 h-8 px-2.5 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!peerCertPath().trim()}
                onPress={() => {
                  void runtime.client
                    ?.importMailSmimeCert({ kind: "peer", file_path: peerCertPath().trim() })
                    .then(() => {
                      peerCertPath.set("");
                      showToast(m().importPeerCert);
                    })
                    .catch((e) => showToast(e instanceof Error ? e.message : String(e)));
                }}
              >
                {m().importPeerCert}
              </Button>
            </View>
            <View class="flex-row items-center gap-2 pt-2 border-t border-line">
              <Input
                value={importPath()}
                onChange={(e) => importPath.set(e.value)}
                placeholder="/path/to/archive.mbox or message.eml"
                class="flex-1 h-8 px-2.5 text-[12px] bg-pane border border-line rounded-(--radius-control-sm) text-ink"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!importPath().trim() || mailStore.accounts().length === 0}
                onPress={() => {
                  const acc = mailStore.accounts()[0];
                  if (!acc) return;
                  const p = importPath().trim();
                  const format = p.toLowerCase().endsWith(".mbox") ? "mbox" : "eml";
                  void runtime.client
                    ?.importMailFile({ account_id: acc.id, format, file_path: p })
                    .then((r) => {
                      importPath.set("");
                      showToast(`Imported ${r.imported} message(s)`);
                    })
                    .catch((e) => showToast(e instanceof Error ? e.message : String(e)));
                }}
              >
                {m().importMbox}
              </Button>
            </View>
          </View>
        </SettingsCard>
      </View>
    </Scroll>
  );
}
