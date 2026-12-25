/**
 * Collapsible "Advanced Settings" body inside Settings › Mail (ADR 0125):
 * - Saved Google OAuth desktop app credentials management
 * - S/MIME certificate inventory & import
 * - Local `.mbox` / `.eml` archive import
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { mailStore } from "../../m/mail/mail-store.svelte.ts";
import { showToast } from "../../m/toast.svelte.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { narrowWindow } from "../Modal";

export function MailAdvancedSection() {
  const m = () => copy().mail;
  const clientIdInput = signal("");
  const clientSecretInput = signal("");
  const savingOAuth = signal(false);
  const importPath = signal("");
  const p12Path = signal("");
  const p12Pass = signal("");
  const peerCertPath = signal("");
  const phone = () => narrowWindow();

  const googleCfg = () => mailStore.oauthConfig()?.oauth_google ?? null;
  const googleSourceText = () => {
    const cfg = googleCfg();
    if (!cfg || cfg.source === "none") return m().googleConfigSourceNone;
    return cfg.source === "env" ? m().googleConfigSourceEnv : m().googleConfigSourceSaved;
  };

  async function saveGoogleOAuth(): Promise<void> {
    const api = runtime.client;
    const cid = clientIdInput().trim();
    if (!api || !cid) return;
    savingOAuth.set(true);
    try {
      const updated = await api.patchMailOAuthConfig({
        provider: "oauth_google",
        client_id: cid,
        ...(clientSecretInput().trim() ? { client_secret: clientSecretInput().trim() } : {}),
      });
      mailStore.oauthConfig.set(updated);
      clientIdInput.set("");
      clientSecretInput.set("");
      showToast(m().googleConfigSaved);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      savingOAuth.set(false);
    }
  }

  async function clearGoogleOAuth(): Promise<void> {
    const api = runtime.client;
    if (!api) return;
    savingOAuth.set(true);
    try {
      const updated = await api.patchMailOAuthConfig({
        provider: "oauth_google",
        client_id: null,
        client_secret: null,
      });
      mailStore.oauthConfig.set(updated);
      showToast(m().googleConfigCleared);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      savingOAuth.set(false);
    }
  }

  return (
    <View testID="mail-advanced-panel" class="flex-col gap-4 pt-3 border-t border-line-subtle">
      {/* Saved Google OAuth App Credentials */}
      <View class="flex-col gap-2">
        <Text class="text-[13px] font-semibold text-ink">{m().googleConfigSectionTitle}</Text>
        <Text testID="mail-google-config-status" class="text-[12px] text-ink-muted">
          {googleSourceText()}
          {googleCfg()?.client_id ? ` (${googleCfg()!.client_id!.slice(0, 18)}…)` : ""}
        </Text>
        <Input
          testID="mail-google-config-client-id"
          value={clientIdInput()}
          onChange={(e) => clientIdInput.set(e.value)}
          placeholder={m().googleClientIdPlaceholder}
          class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
        />
        <Input
          testID="mail-google-config-client-secret"
          value={clientSecretInput()}
          onChange={(e) => clientSecretInput.set(e.value)}
          placeholder={m().googleClientSecretPlaceholder}
          masked
          class="h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
        />
        <View class="flex-row items-center justify-end gap-2">
          <If when={googleCfg()?.source === "saved"}>
            <Button
              testID="mail-google-config-clear"
              size="sm"
              variant="ghost"
              disabled={savingOAuth()}
              onPress={() => void clearGoogleOAuth()}
            >
              {m().clearGoogleConfig}
            </Button>
          </If>
          <Button
            testID="mail-google-config-save"
            size="sm"
            variant="secondary"
            disabled={savingOAuth() || !clientIdInput().trim()}
            onPress={() => void saveGoogleOAuth()}
          >
            {m().saveGoogleConfig}
          </Button>
        </View>
      </View>

      {/* S/MIME & Local Archive Import */}
      <View class="flex-col gap-2 pt-3 border-t border-line-subtle">
        <Text class="text-[13px] font-semibold text-ink">{m().smimeCertsTitle}</Text>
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

        <View class={phone() ? "flex-col gap-2" : "flex-row items-center gap-2"}>
          <Input
            value={p12Path()}
            onChange={(e) => p12Path.set(e.value)}
            placeholder="/path/to/identity.p12"
            class="flex-1 h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
          />
          <View class="flex-row items-center gap-2">
            <Input
              value={p12Pass()}
              onChange={(e) => p12Pass.set(e.value)}
              placeholder="Passphrase"
              masked
              class={`${phone() ? "flex-1" : "w-32"} h-8 px-2 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink`}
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
        </View>

        <View class={phone() ? "flex-col gap-2" : "flex-row items-center gap-2"}>
          <Input
            value={peerCertPath()}
            onChange={(e) => peerCertPath.set(e.value)}
            placeholder="/path/to/recipient.cer or .pem"
            class="flex-1 h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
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

        <View class={`pt-2 border-t border-line-subtle ${phone() ? "flex-col gap-2" : "flex-row items-center gap-2"}`}>
          <Input
            value={importPath()}
            onChange={(e) => importPath.set(e.value)}
            placeholder="/path/to/archive.mbox or message.eml"
            class="flex-1 h-8 px-2.5 text-[12px] bg-input-bg border border-line rounded-(--radius-control-sm) text-ink"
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
    </View>
  );
}
