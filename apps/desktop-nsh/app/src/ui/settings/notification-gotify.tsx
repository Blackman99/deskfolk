/**
 * The Gotify push card of Settings › Notifications: self-hosted outbound push for phones without
 * Google FCM, carrying detailed title/summary and a click URL straight to the conversation.
 *
 * Editable on the host computer only; a paired phone reads its status without seeing the token.
 * Test ids: `notif-gotify`, `notif-gotify-state`, `notif-gotify-switch`, `notif-gotify-url`,
 * `notif-gotify-token`, `notif-gotify-clear-token`, `notif-gotify-save`, `notif-gotify-test`,
 * `notif-gotify-feedback`, `notif-gotify-error`.
 */
import { effect, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { ApiError } from "../../m/api.ts";
import type { GotifyPushConfig } from "../../m/notifications/types.ts";
import { copy, runtime } from "../../runtime";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { narrowWindow } from "../Modal";
import { Switch } from "../Switch";
import { SettingsCard } from "./SettingsCard";
import { SettingsCardHeader } from "./SettingsCardHeader";
import { SettingsRow } from "./SettingsRow";
import { Badge, CardIcon } from "./notification-categories";

const FIELD =
  "w-full px-[10px] py-[7px] border border-line rounded-(--radius-md) bg-input-bg text-ink font-mono text-[13px] focus:border-field-focus-border";

function isValidGotifyUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.protocol === "https:") return true;
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "http:" && (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]");
  } catch {
    return false;
  }
}

export function NotificationGotifyCard(props: {
  config: GotifyPushConfig | null;
  loading: boolean;
}) {
  const t = () => copy();
  const n = () => t().notifications;

  const syncedRev = signal<number | null>(null);
  const enabledDraft = signal(false);
  const urlDraft = signal("");
  const tokenDraft = signal("");
  const saving = signal(false);
  const testBusy = signal(false);
  const feedback = signal<{ tone: "ok" | "error"; text: string } | null>(null);

  effect(() => {
    const cfg = props.config;
    if (!cfg) return;
    if (untracked(() => syncedRev()) === cfg.revision) return;
    syncedRev.set(cfg.revision);
    enabledDraft.set(cfg.enabled);
    urlDraft.set(cfg.server_url ?? "");
    tokenDraft.set("");
  });

  const savedUrl = () => props.config?.server_url ?? "";
  const savedEnabled = () => props.config?.enabled ?? false;
  const tokenConfigured = () => props.config?.token_configured ?? false;
  const dirty = () =>
    enabledDraft() !== savedEnabled() ||
    urlDraft().trim().replace(/\/+$/, "") !== savedUrl() ||
    tokenDraft().trim().length > 0;

  const canSave = () => !saving() && !props.loading && Boolean(props.config) && dirty();
  const canTest = () =>
    !testBusy() &&
    !saving() &&
    !dirty() &&
    Boolean(props.config?.server_url) &&
    tokenConfigured();

  async function save(override?: { enabled?: boolean; app_token?: string | null }): Promise<void> {
    if (saving() || !props.config) return;
    const nextUrl = urlDraft().trim();
    if (!isValidGotifyUrl(nextUrl)) {
      feedback.set({ tone: "error", text: n().gotifyInvalidUrl });
      return;
    }
    saving.set(true);
    feedback.set(null);
    try {
      const nextEnabled = override?.enabled ?? enabledDraft();
      const patch: { enabled?: boolean; server_url?: string | null; app_token?: string | null } = {
        enabled: nextEnabled,
        server_url: nextUrl ? nextUrl : null,
      };
      if (override && "app_token" in override) {
        patch.app_token = override.app_token;
      } else if (tokenDraft().trim().length > 0) {
        patch.app_token = tokenDraft().trim();
      }
      await runtime.patchGotifyConfig(patch);
      tokenDraft.set("");
      feedback.set({ tone: "ok", text: n().gotifySaved });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : n().gotifyTestFailed(null);
      feedback.set({ tone: "error", text: msg });
    } finally {
      saving.set(false);
    }
  }

  function handleToggle(checked: boolean): void {
    enabledDraft.set(checked);
    feedback.set(null);
    // Turning off, or turning on when URL and token are already saved, takes effect right away.
    const readyNow = !checked || (Boolean(savedUrl()) && tokenConfigured() && !tokenDraft().trim() && urlDraft().trim().replace(/\/+$/, "") === savedUrl());
    if (readyNow && props.config) {
      void save({ enabled: checked });
    }
  }

  async function handleTest(): Promise<void> {
    if (!canTest()) return;
    testBusy.set(true);
    feedback.set(null);
    try {
      await runtime.testGotifyPush();
      feedback.set({ tone: "ok", text: n().gotifyTestAccepted });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      const text =
        code === "gotify_auth_failed"
          ? n().gotifyTestAuthFailed
          : code === "timeout"
            ? n().gotifyTestTimeout
            : code === "gotify_not_configured" || code === "gotify_token_required"
              ? n().gotifyTestNotConfigured
              : code === "rate_limited"
                ? n().gotifyTestRateLimited
                : n().gotifyTestFailed(code);
      feedback.set({ tone: "error", text });
    } finally {
      testBusy.set(false);
    }
  }

  const remoteView = () => (
    <View class="flex-col gap-2 border-t border-line-subtle pt-3">
      <If
        when={props.config?.server_url}
        else={<Text class="text-[13px] text-ink-muted">{n().gotifyRemoteUnconfigured}</Text>}
      >
        {(url) => (
          <View class="flex-col gap-1">
            <Text class="text-[12px] font-medium text-ink-secondary">{n().gotifyServerUrl}</Text>
            <Text class="text-[13px] font-mono text-ink">{url()}</Text>
          </View>
        )}
      </If>
      <If when={props.config?.last_diagnostics}>
        {(diag) => <Text class="text-[12px] text-ink-muted">{n().gotifyLastDiag(diag())}</Text>}
      </If>
      <Text class="text-[12px] leading-[1.45] text-ink-muted">{n().gotifyRemoteHint}</Text>
    </View>
  );

  const hostView = () => (
    <View class="flex-col gap-3">
      <View class="flex-col border-t border-line-subtle">
        <SettingsRow last title={n().gotifyEnable} desc={n().gotifyEnableDesc} testID="notif-gotify-row">
          <Switch
            testID="notif-gotify-switch"
            label={n().gotifyEnable}
            checked={enabledDraft()}
            disabled={saving() || props.loading || !props.config}
            onChange={(checked) => handleToggle(checked)}
          />
        </SettingsRow>
      </View>

      <View class="flex-col gap-[10px]">
        <View class="flex-col gap-[6px]">
          <Text class="text-[13px] font-semibold text-ink-secondary">{n().gotifyServerUrl}</Text>
          <Input
            testID="notif-gotify-url"
            accessibilityLabel={n().gotifyServerUrl}
            value={urlDraft()}
            placeholder={n().gotifyServerUrlPlaceholder}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            readonly={saving()}
            onChange={(e) => {
              urlDraft.set(e.value);
              feedback.set(null);
            }}
            onSubmit={() => {
              if (canSave()) void save();
            }}
            class={FIELD}
          />
        </View>

        <View class="flex-col gap-[6px]">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[13px] font-semibold text-ink-secondary">{n().gotifyAppToken}</Text>
            <If when={tokenConfigured()}>
              <Button
                size="sm"
                testID="notif-gotify-clear-token"
                disabled={saving()}
                onPress={() => void save({ app_token: null })}
              >
                {n().gotifyClearToken}
              </Button>
            </If>
          </View>
          <Input
            testID="notif-gotify-token"
            accessibilityLabel={n().gotifyAppToken}
            value={tokenDraft()}
            placeholder={tokenConfigured() ? n().gotifyAppTokenSavedPlaceholder : n().gotifyAppTokenPlaceholder}
            masked
            autoCapitalize="none"
            autoCorrect={false}
            readonly={saving()}
            onChange={(e) => {
              tokenDraft.set(e.value);
              feedback.set(null);
            }}
            onSubmit={() => {
              if (canSave()) void save();
            }}
            class={FIELD}
          />
        </View>
      </View>

      <Text class="text-[12px] leading-[1.45] text-ink-muted">
        {props.config?.relay_origin ? n().gotifyClickTarget(props.config.relay_origin) : n().gotifyNoRelayHint}
      </Text>

      <If when={props.config?.last_diagnostics && !feedback()}>
        <Text class="text-[12px] text-ink-muted">{n().gotifyLastDiag(props.config?.last_diagnostics ?? "")}</Text>
      </If>

      <View class={`pt-1 gap-3 ${narrowWindow() ? "flex-col items-start" : "flex-row flex-wrap items-center"}`}>
        <Button
          variant="primary"
          testID="notif-gotify-save"
          disabled={!canSave()}
          onPress={() => void save()}
        >
          {saving() ? n().gotifySaving : n().gotifySave}
        </Button>
        <Button
          testID="notif-gotify-test"
          icon={testBusy() ? "spinner" : "send"}
          disabled={!canTest()}
          onPress={() => void handleTest()}
        >
          {testBusy() ? n().testSubmitting : n().sendTest}
        </Button>
      </View>

      <If when={feedback()}>
        {(item) => (
          <View
            testID={item().tone === "error" ? "notif-gotify-error" : "notif-gotify-feedback"}
            role={item().tone === "error" ? "alert" : "text"}
            class="flex-row items-center gap-[6px]"
          >
            <Icon
              name={item().tone === "error" ? "alert-circle" : "check-circle"}
              size={16}
              class={item().tone === "error" ? "tint-danger-text" : "tint-ok-text"}
            />
            <Text
              class={`flex-1 min-w-0 text-[12px] leading-[1.4] ${
                item().tone === "error" ? "text-danger-text" : "text-ok-text"
              }`}
            >
              {item().text}
            </Text>
          </View>
        )}
      </If>
    </View>
  );

  return (
    <SettingsCard testID="notif-gotify">
      <SettingsCardHeader
        title={n().gotifyTitle}
        subtitle={n().gotifySubtitle}
        icon={<CardIcon name="send" />}
        end={
          <Badge tone={savedEnabled() ? "ok" : "neutral"} testID="notif-gotify-state">
            {savedEnabled() ? n().deviceEnabled : n().deviceDisabled}
          </Badge>
        }
      />
      <If when={runtime.remote} else={hostView()}>
        {remoteView()}
      </If>
    </SettingsCard>
  );
}
