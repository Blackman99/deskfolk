/**
 * Settings › Mail tab (ADR 0125):
 * - Direct one-click "Connect Google Account" flow (auto-creates/reconnects Gmail account & syncs
 *   on browser OAuth completion; inline one-time credential setup if no Google OAuth app is configured)
 * - System Default Mail Reader registration (`mailto:` / `.eml`)
 * - Global mail preferences (Block remote images, Undo-Send seconds)
 * - Collapsible "Add Another Email Provider" and "Advanced Settings" sections (collapsed by default)
 */
import { cleanup, effect, signal, Text, untracked, View, type JSX } from "nsh";
import { Input } from "nsh/base";
import type { MailNotifyMode } from "@real-bot/protocol";
import { readShellBridge } from "../../m/desktop-shell.ts";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { openExternalLink } from "../../m/open-link.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { MailProviderLogo } from "../mail/MailProviderLogo";
import { narrowWindow } from "../Modal";
import { Select } from "../Select";
import { Switch } from "../Switch";
import { MailAccountAccessModal } from "./MailAccountAccessModal";
import { MailAdvancedSection } from "./MailAdvancedSection";
import { MailOtherAccountForm } from "./MailOtherAccountForm";
import { SettingsCard } from "./SettingsCard";
import { SettingsCardHeader } from "./SettingsCardHeader";
import { SettingsRow } from "./SettingsRow";

const GOOGLE_CONSOLE_URL = "https://console.cloud.google.com/apis/credentials";

function CollapsibleCard(props: {
  testID: string;
  title: string;
  subtitle: string;
  open: boolean;
  onToggle: () => void;
  children: () => JSX.Element;
}) {
  return (
    <SettingsCard>
      <View
        role="button"
        testID={props.testID}
        accessibilityState={{ expanded: props.open }}
        onPress={props.onToggle}
        class="cursor-pointer select-none flex-row items-center justify-between gap-3"
      >
        <View class="flex-col min-w-0 shrink">
          <Text role="header" class="text-[14px] font-semibold text-ink leading-[1.25]">
            {props.title}
          </Text>
          <Text class="mt-[2px] text-[12px] text-ink-muted leading-[1.35]">{props.subtitle}</Text>
        </View>
        <Icon name={props.open ? "chevron-down" : "chevron-right"} size={16} class="tint-ink-muted shrink-0" />
      </View>
      <If when={props.open}>{props.children()}</If>
    </SettingsCard>
  );
}

export function MailSettingsTab() {
  const m = () => copy().mail;
  const isDefaultMail = signal(false);
  const googleSetupOpen = signal(false);
  const setupClientId = signal("");
  const setupClientSecret = signal("");
  const connecting = signal(false);
  const activeFlowId = signal<string | null>(null);
  const otherOpen = signal(runtime.hosted && mailStore.accounts().length === 0);
  const advancedOpen = signal(false);
  const accessAccountId = signal<string | null>(null);
  const accessAccount = () => mailStore.accounts().find((a) => a.id === accessAccountId()) ?? null;
  const phone = () => narrowWindow();
  const hasDefaultMailBridge = () => !runtime.hosted && Boolean(readShellBridge()?.invoke);

  let flowGeneration = 0;

  const googleCfg = () => mailStore.oauthConfig()?.oauth_google ?? null;
  const googleConfigured = () => Boolean(googleCfg()?.configured);

  effect(() => {
    const api = runtime.client;
    untracked(() => {
      void mailStore.ensureLoaded(api);
      void mailStore.refreshOAuthConfig(api);
      if (api && "getNotificationPolicy" in api) void runtime.loadNotificationPolicy().catch(() => undefined);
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
  });

  cleanup(() => {
    flowGeneration += 1;
    const flowId = activeFlowId();
    if (flowId) void runtime.client?.cancelMailOAuth(flowId).catch(() => undefined);
  });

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

  async function cancelGoogleConnect(): Promise<void> {
    flowGeneration += 1;
    const flowId = activeFlowId();
    activeFlowId.set(null);
    connecting.set(false);
    if (flowId) void runtime.client?.cancelMailOAuth(flowId).catch(() => undefined);
  }

  async function startGoogleConnect(override?: { clientId?: string; clientSecret?: string; loginHint?: string }): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    const myGen = ++flowGeneration;
    connecting.set(true);
    try {
      const flow = await api.startMailOAuth({
        provider: "oauth_google",
        ...(override?.clientId ? { client_id: override.clientId } : {}),
        ...(override?.clientSecret ? { client_secret: override.clientSecret } : {}),
        ...(override?.loginHint ? { login_hint: override.loginHint } : {}),
      });
      if (myGen !== flowGeneration) return;
      activeFlowId.set(flow.id);
      await openExternalLink(flow.auth_url);

      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        if (myGen !== flowGeneration) return;
        const st = await api.mailOAuthStatus(flow.id);
        if (myGen !== flowGeneration) return;
        if (st.status === "completed") {
          const accountEmail = st.email?.trim();
          if (!accountEmail) {
            showToast("Google sign-in completed, but no email address was returned");
            return;
          }
          const normalized = accountEmail.toLowerCase();
          const existing = mailStore.accounts().find((a) => a.email.toLowerCase() === normalized);
          const account = existing
            ? await api.patchMailAccount(existing.id, {
                provider_preset: "gmail",
                auth_kind: "oauth_google",
                oauth_flow_id: flow.id,
              })
            : await api.createMailAccount({
                email: accountEmail,
                label: accountEmail,
                provider_preset: "gmail",
                auth_kind: "oauth_google",
                oauth_flow_id: flow.id,
              });
          void api.syncMailAccount(account.id).catch(() => undefined);
          googleSetupOpen.set(false);
          showToast(`${m().googleConnectedToast}: ${account.email}`);
          return;
        }
        if (st.status === "failed") {
          showToast(st.error ?? "Google sign-in failed");
          return;
        }
      }
      showToast("Google sign-in timed out");
    } catch (err) {
      if (myGen === flowGeneration) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (myGen === flowGeneration) {
        activeFlowId.set(null);
        connecting.set(false);
      }
    }
  }

  async function onPressConnectGoogle(): Promise<void> {
    if (connecting()) return;
    if (!googleConfigured()) {
      googleSetupOpen.set(!googleSetupOpen());
      return;
    }
    await startGoogleConnect();
  }

  async function saveAndConnectGoogle(): Promise<void> {
    const api = runtime.client;
    const cid = setupClientId().trim();
    const csec = setupClientSecret().trim();
    if (!api || !cid) return;
    connecting.set(true);
    let savedToDaemon = false;
    try {
      const updated = await api.patchMailOAuthConfig({
        provider: "oauth_google",
        client_id: cid,
        ...(csec ? { client_secret: csec } : {}),
      });
      mailStore.oauthConfig.set(updated);
      savedToDaemon = true;
      setupClientId.set("");
      setupClientSecret.set("");
    } catch {
      // Older running daemon without `/v1/mail/oauth/config`: pass directly to `startMailOAuth`.
    }
    await startGoogleConnect(savedToDaemon ? undefined : { clientId: cid, clientSecret: csec || undefined });
  }

  return (
    <View testID="settings-mail-tab" class="flex-col gap-[14px]">
      {/* Accounts & Direct Google Connect */}
      <SettingsCard testID="mail-accounts-card">
        <SettingsCardHeader
          title={m().accountsSection}
          subtitle={m().accountsLeadDesc}
          icon={
            <View class="w-[30px] h-[30px] rounded-(--radius-md) bg-accent-tint items-center justify-center shrink-0">
              <Icon name="mail" class="tint-brand" />
            </View>
          }
        />

        <If when={mailStore.accounts().length > 0}>
          <View class="flex-col gap-2">
            <Each of={mailStore.accounts()} key={(a) => a.id}>
              {(acc) => (
                <View class={`p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line ${phone() ? "flex-col gap-2.5" : "flex-row items-center justify-between gap-2"}`}>
                  <View class="flex-row items-center gap-2.5 min-w-0 shrink">
                    <MailProviderLogo preset={acc().provider_preset} size={28} />
                    <View class="flex-col min-w-0 shrink">
                      <Text class="text-[13px] font-semibold text-ink line-clamp-1">{acc().label}</Text>
                      <Text class="text-[12px] text-ink-muted line-clamp-1">
                        {acc().email} · {acc().provider_preset} · {acc().status}
                      </Text>
                    </View>
                  </View>
                  <View class="flex-row flex-wrap items-center gap-1.5 shrink-0">
                    <View class="w-[116px]">
                      <Select
                        testID={`mail-account-notify-${acc().id}`}
                        size="sm"
                        ariaLabel={m().notifyAccountsTitle}
                        value={acc().notify_mode}
                        options={[
                          { value: "off", label: m().notifyModeOff },
                          { value: "vip", label: m().notifyModeVip },
                          { value: "all", label: m().notifyModeAll },
                        ]}
                        onChange={(next) =>
                          void runtime.client?.patchMailAccount(acc().id, { notify_mode: next as MailNotifyMode })
                        }
                      />
                    </View>
                    <If when={!runtime.hosted && acc().auth_kind === "oauth_google" && (!acc().has_credential || acc().status === "auth_required" || acc().status === "error")}>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={connecting()}
                        onPress={() => void startGoogleConnect({ loginHint: acc().email })}
                      >
                        {m().reconnectGoogle}
                      </Button>
                    </If>
                    <Button
                      testID={`mail-account-access-${acc().id}`}
                      size="sm"
                      variant="secondary"
                      onPress={() => accessAccountId.set(acc().id)}
                    >
                      {m().agentAccessBtn}
                    </Button>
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
              )}
            </Each>
          </View>
        </If>

        <If
          when={runtime.hosted}
          else={
            <>
              <If
                when={connecting()}
                else={
                  <View class={`pt-1 ${phone() ? "flex-col gap-2" : "flex-row items-center justify-between gap-3"}`}>
                    <View class="flex-row items-center gap-2 shrink-0">
                      <MailProviderLogo preset="gmail" size={24} />
                      <Button
                        testID="mail-connect-google"
                        size="md"
                        variant="primary"
                        onPress={() => void onPressConnectGoogle()}
                      >
                        {mailStore.accounts().length > 0 ? m().connectAnotherGoogle : m().connectGoogle}
                      </Button>
                    </View>
                    <If when={googleConfigured()}>
                      <Text class="text-[12px] text-ink-muted shrink line-clamp-1">
                        {googleCfg()?.source === "env" ? m().googleConfigSourceEnv : m().googleConfigSourceSaved}
                      </Text>
                    </If>
                  </View>
                }
              >
                <View testID="mail-google-connecting" class="flex-row items-center justify-between gap-3 px-3 py-2.5 rounded-(--radius-card-sm) bg-accent-tint border border-accent-border">
                  <Text class="text-[13px] text-ink shrink">{m().connectingGoogle}</Text>
                  <Button testID="mail-oauth-cancel" size="sm" variant="secondary" onPress={() => void cancelGoogleConnect()}>
                    {m().cancel}
                  </Button>
                </View>
              </If>

              {/* Inline one-time Google OAuth credential setup when not yet configured */}
              <If when={googleSetupOpen() && !googleConfigured() && !connecting()}>
                <View testID="mail-google-setup" class="flex-col gap-2.5 p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <View class="flex-row flex-wrap items-center justify-between gap-2">
                    <Text class="text-[13px] font-semibold text-ink">{m().googleSetupTitle}</Text>
                    <Button
                      size="sm"
                      variant="ghost"
                      trailingIcon="external"
                      onPress={() => void openExternalLink(GOOGLE_CONSOLE_URL)}
                    >
                      {m().openGoogleConsole}
                    </Button>
                  </View>
                  <Text class="text-[12px] leading-[1.45] text-ink-muted">{m().googleSetupDesc}</Text>
                  <Input
                    testID="mail-google-client-id"
                    value={setupClientId()}
                    onChange={(e) => setupClientId.set(e.value)}
                    placeholder={m().googleClientIdPlaceholder}
                    class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                  />
                  <Input
                    testID="mail-google-client-secret"
                    value={setupClientSecret()}
                    onChange={(e) => setupClientSecret.set(e.value)}
                    placeholder={m().googleClientSecretPlaceholder}
                    masked
                    class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
                  />
                  <View class="flex-row items-center justify-end gap-2 pt-0.5">
                    <Button size="sm" variant="ghost" onPress={() => googleSetupOpen.set(false)}>
                      {m().cancel}
                    </Button>
                    <Button
                      testID="mail-google-save-connect"
                      size="sm"
                      variant="primary"
                      disabled={!setupClientId().trim()}
                      onPress={() => void saveAndConnectGoogle()}
                    >
                      {m().saveAndConnectGoogle}
                    </Button>
                  </View>
                </View>
              </If>
            </>
          }
        >
          <View testID="mail-remote-oauth-hint" class="px-3 py-2.5 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
            <Text class="text-[12px] leading-[1.45] text-ink-muted">{m().remoteOAuthHint}</Text>
          </View>
        </If>
      </SettingsCard>

      {/* Pending Mail Action Approvals (timed-out MCP requests / async approvals) */}
      <If when={mailStore.actionRequests().length > 0}>
        <SettingsCard testID="mail-pending-actions-card">
          <SettingsCardHeader title={m().pendingActionsTitle} subtitle={m().pendingActionsDesc} />
          <View class="flex-col gap-2">
            <Each of={mailStore.actionRequests()} key={(r) => r.id}>
              {(req) => (
                <View class="flex-col gap-2 p-3 rounded-(--radius-card-sm) bg-sidebar-bg border border-line">
                  <Text class="text-[12px] text-ink leading-[1.45]">{req().summary}</Text>
                  <View class="flex-row items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() =>
                        void runtime.client
                          ?.rejectMailActionRequest(req().id)
                          .then(() => {
                            showToast(m().pendingActionsRejectedToast);
                            return mailStore.refreshGrantsAndRequests(runtime.client);
                          })
                          .catch((err) => showToast(err instanceof Error ? err.message : String(err)))
                      }
                    >
                      {m().pendingActionsReject}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      onPress={() =>
                        void runtime.client
                          ?.approveMailActionRequest(req().id, req().content_sha256)
                          .then(() => {
                            showToast(m().pendingActionsApprovedToast);
                            return mailStore.refreshGrantsAndRequests(runtime.client);
                          })
                          .catch((err) => showToast(err instanceof Error ? err.message : String(err)))
                      }
                    >
                      {m().pendingActionsApprove}
                    </Button>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </SettingsCard>
      </If>

      {/* Default Mail Reader (desktop shell only) */}
      <If when={hasDefaultMailBridge()}>
        <SettingsCard>
          <View class="flex-col">
            <SettingsRow title={m().defaultMailTitle} desc={m().defaultMailDesc} last>
              <Button
                testID="mail-set-default-btn"
                size="sm"
                variant={isDefaultMail() ? "secondary" : "primary"}
                onPress={() => void setAsDefaultMailApp()}
              >
                {isDefaultMail() ? m().alreadyDefaultMail : m().setAsDefaultMail}
              </Button>
            </SettingsRow>
          </View>
        </SettingsCard>
      </If>

      {/* Global Preferences */}
      <SettingsCard>
        <View class="flex-col">
          <SettingsRow title={m().notifyGlobalLabel} desc={m().notifyGlobalDesc}>
            <Switch
              testID="mail-notify-global-toggle"
              label={m().notifyGlobalLabel}
              checked={runtime.notificationPolicy?.categories.mail ?? true}
              onChange={(v) => {
                if (runtime.notificationPolicy) {
                  void runtime.patchNotificationPolicy({ categories: { mail: v } });
                }
              }}
            />
          </SettingsRow>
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
        </View>
      </SettingsCard>

      {/* Collapsible: Other Email Providers */}
      <CollapsibleCard
        testID="mail-other-providers-toggle"
        title={m().otherProvidersTitle}
        subtitle={m().otherProvidersDesc}
        open={otherOpen()}
        onToggle={() => otherOpen.set(!otherOpen())}
      >
        {() => <MailOtherAccountForm />}
      </CollapsibleCard>

      {/* Collapsible: Advanced Settings (Google OAuth config, S/MIME, local import) */}
      <CollapsibleCard
        testID="mail-advanced-toggle"
        title={m().advancedSettingsTitle}
        subtitle={m().advancedSettingsDesc}
        open={advancedOpen()}
        onToggle={() => advancedOpen.set(!advancedOpen())}
      >
        {() => <MailAdvancedSection />}
      </CollapsibleCard>

      <If when={accessAccount()}>
        {(acc) => <MailAccountAccessModal account={acc()} onClose={() => accessAccountId.set(null)} />}
      </If>
    </View>
  );
}
