/**
 * Reactive mail state store for desktop workbench & mobile views (ADR 0125).
 */
import type {
  ClientEvent,
  MailAccount,
  MailActionRequest,
  MailAgentGrant,
  MailBatchOp,
  MailFlagColor,
  MailFolder,
  MailGlobalPreferences,
  MailGrantSurface,
  MailMessageDetail,
  MailOAuthConfigResponse,
  MailOutboxItem,
  MailProviderPreset,
  MailReminder,
  MailRule,
  MailSignature,
  MailSmartMailbox,
  MailSmimeCert,
  MailThreadSummary,
  MailVip,
} from "@real-bot/protocol";
import { computed, signal } from "nsh";
import type { MessengerApi } from "../messenger-api.ts";
import { mailInboxUnreadCount } from "./mail-unread.ts";

export type MailSelection =
  | { kind: "unified"; view: string; accountId?: string; flagColor?: MailFlagColor }
  | { kind: "folder"; accountId: string; folderId: string }
  | { kind: "smart"; smartMailboxId: string };

export type MailMarkAllReadScope = {
  view?: string;
  accountId?: string;
  folderId?: string;
  smartMailboxId?: string;
  flagColor?: MailFlagColor;
};

export class MailStore {
  readonly presets = signal<MailProviderPreset[]>([]);
  readonly accounts = signal<MailAccount[]>([]);
  readonly folders = signal<MailFolder[]>([]);
  readonly threads = signal<MailThreadSummary[]>([]);
  readonly activeThreadId = signal<string | null>(null);
  readonly activeMessages = signal<MailMessageDetail[]>([]);
  readonly outbox = signal<MailOutboxItem[]>([]);
  readonly rules = signal<MailRule[]>([]);
  readonly smartMailboxes = signal<MailSmartMailbox[]>([]);
  readonly vips = signal<MailVip[]>([]);
  readonly signatures = signal<MailSignature[]>([]);
  readonly reminders = signal<MailReminder[]>([]);
  readonly smimeCerts = signal<MailSmimeCert[]>([]);
  readonly grants = signal<MailAgentGrant[]>([]);
  readonly actionRequests = signal<MailActionRequest[]>([]);
  readonly oauthConfig = signal<MailOAuthConfigResponse | null>(null);
  readonly preferences = signal<MailGlobalPreferences>({
    undo_send_seconds: 10,
    block_remote_images: true,
    default_sync_days: 90,
    attachment_cache_mb: 1024,
    thread_sort: "newest_first",
    flag_names: {},
  });

  readonly selection = signal<MailSelection>({ kind: "unified", view: "unified:inbox" });
  readonly searchQuery = signal<string>("");
  readonly filterUnread = signal<boolean>(false);
  readonly filterFlagged = signal<boolean>(false);
  readonly filterAttachment = signal<boolean>(false);
  readonly loadingList = signal<boolean>(false);
  readonly loadingThread = signal<boolean>(false);
  readonly syncing = signal<boolean>(false);
  /** True once the connected daemon responds to `/v1/mail/presets` (gates UI against older daemons). */
  readonly supported = signal<boolean>(false);
  /** Total unread messages across enabled accounts' Inbox folders. */
  readonly inboxUnread = computed(() => mailInboxUnreadCount(this.folders(), this.accounts()));

  private loaded = false;
  private probedClient: MessengerApi | null = null;

  async probeSupport(api: MessengerApi | null): Promise<boolean> {
    if (!api) {
      this.supported.set(false);
      this.probedClient = null;
      return false;
    }
    if (this.probedClient === api) return this.supported();
    this.probedClient = api;
    try {
      const presets = await api.mailPresets();
      if (this.probedClient !== api) return false;
      this.presets.set(presets.items);
      this.supported.set(true);
      // Hydrate accounts and folders right away so unread badges on Tools / Mail stay accurate before Mail is opened.
      void this.refreshBadgeState(api);
      return true;
    } catch {
      if (this.probedClient === api) this.supported.set(false);
      return false;
    }
  }

  async refreshBadgeState(api: MessengerApi | null): Promise<void> {
    if (!api) return;
    const [accounts, folders] = await Promise.all([
      api.mailAccounts().catch(() => null),
      api.mailFolders().catch(() => null),
    ]);
    if (this.probedClient && this.probedClient !== api) return;
    if (accounts) this.accounts.set(accounts.items);
    if (folders) this.folders.set(folders.items);
  }

  async bootstrap(api: MessengerApi | null): Promise<void> {
    if (!api) return;
    const [presets, accounts, folders, outbox, rules, smarts, vips, sigs, rems, certs, prefs, oauthCfg, grants, actionReqs] = await Promise.all([
      api.mailPresets().catch(() => ({ items: [] })),
      api.mailAccounts().catch(() => ({ items: [] })),
      api.mailFolders().catch(() => ({ items: [] })),
      api.mailOutbox().catch(() => ({ items: [] })),
      api.mailRules().catch(() => ({ items: [] })),
      api.mailSmartMailboxes().catch(() => ({ items: [] })),
      api.mailVips().catch(() => ({ items: [] })),
      api.mailSignatures().catch(() => ({ items: [] })),
      api.mailReminders().catch(() => ({ items: [] })),
      api.mailSmimeCerts().catch(() => ({ items: [] })),
      api.mailPreferences().catch(() => this.preferences()),
      api.mailOAuthConfig().catch(() => null),
      api.mailGrants().catch(() => ({ items: [] })),
      api.mailActionRequests({ status: "pending" }).catch(() => ({ items: [] })),
    ]);
    this.presets.set(presets.items);
    this.accounts.set(accounts.items);
    this.folders.set(folders.items);
    this.outbox.set(outbox.items);
    this.rules.set(rules.items);
    this.smartMailboxes.set(smarts.items);
    this.vips.set(vips.items);
    this.signatures.set(sigs.items);
    this.reminders.set(rems.items);
    this.smimeCerts.set(certs.items);
    this.preferences.set(prefs);
    this.oauthConfig.set(oauthCfg);
    this.grants.set(grants.items);
    this.actionRequests.set(actionReqs.items);
    this.loaded = true;
    await this.refreshThreads(api);
  }

  grantFor(accountId: string, surface: MailGrantSurface): MailAgentGrant {
    return (
      this.grants().find((g) => g.account_id === accountId && g.surface === surface) ?? {
        account_id: accountId,
        surface,
        can_read: false,
        can_compose: false,
        can_organize: false,
        can_manage: false,
        scope_mode: "selected",
        scope_ids: [],
        send_without_card: false,
        send_allowlist: [],
        send_hourly_limit: 10,
        allow_ungated_agents: false,
        updated_at: "",
      }
    );
  }

  async refreshGrantsAndRequests(api: MessengerApi | null): Promise<void> {
    if (!api) return;
    const [grants, actionReqs] = await Promise.all([
      api.mailGrants().catch(() => ({ items: this.grants() })),
      api.mailActionRequests({ status: "pending" }).catch(() => ({ items: this.actionRequests() })),
    ]);
    this.grants.set(grants.items);
    this.actionRequests.set(actionReqs.items);
  }

  async refreshOAuthConfig(api: MessengerApi | null): Promise<MailOAuthConfigResponse | null> {
    if (!api) return null;
    const cfg = await api.mailOAuthConfig().catch(() => null);
    if (cfg) this.oauthConfig.set(cfg);
    return cfg;
  }

  async ensureLoaded(api: MessengerApi | null): Promise<void> {
    if (!this.loaded) await this.bootstrap(api);
  }

  async select(api: MessengerApi | null, next: MailSelection): Promise<void> {
    this.selection.set(next);
    this.activeThreadId.set(null);
    this.activeMessages.set([]);
    await this.refreshThreads(api);
  }

  async refreshThreads(api: MessengerApi | null): Promise<void> {
    if (!api) return;
    this.loadingList.set(true);
    try {
      const q = this.searchQuery().trim();
      if (q) {
        const res = await api.mailSearch(q);
        this.threads.set(res.items);
        return;
      }
      const sel = this.selection();
      const common = {
        unread: this.filterUnread(),
        flagged: this.filterFlagged(),
        hasAttachment: this.filterAttachment(),
      };
      if (sel.kind === "unified") {
        const res = await api.mailThreads({
          view: sel.view,
          accountId: sel.accountId,
          flagColor: sel.flagColor,
          ...common,
        });
        this.threads.set(res.items);
      } else if (sel.kind === "folder") {
        const res = await api.mailThreads({ accountId: sel.accountId, folderId: sel.folderId, ...common });
        this.threads.set(res.items);
      } else {
        const res = await api.mailThreads({ smartMailboxId: sel.smartMailboxId, ...common });
        this.threads.set(res.items);
      }
    } finally {
      this.loadingList.set(false);
    }
  }

  async openThread(api: MessengerApi | null, threadId: string): Promise<void> {
    const switching = this.activeThreadId() !== threadId;
    this.activeThreadId.set(threadId);
    if (switching) this.activeMessages.set([]);
    if (!api) return;
    this.loadingThread.set(true);
    try {
      const res = await api.mailThread(threadId);
      if (this.activeThreadId() !== threadId) return;
      this.activeMessages.set(res.messages);
      // Automatically mark unread messages read on open.
      const unreadMsgs = res.messages.filter((m) => m.is_unread);
      const unreadIds = unreadMsgs.map((m) => m.id);
      if (unreadIds.length) {
        const ok = await api
          .mailBatchOp(unreadIds, { op: "mark_read" })
          .then(() => true)
          .catch(() => false);
        if (ok && this.activeThreadId() === threadId) {
          this.activeMessages.set(res.messages.map((m) => ({ ...m, is_unread: false })));
          this.threads.set(this.threads().map((t) => (t.thread_id === threadId ? { ...t, unread_count: 0 } : t)));
          const dec = new Map<string, number>();
          for (const m of unreadMsgs) dec.set(m.folder_id, (dec.get(m.folder_id) ?? 0) + 1);
          this.folders.set(
            this.folders().map((f) => {
              const d = dec.get(f.id);
              return d ? { ...f, unread_count: Math.max(0, f.unread_count - d) } : f;
            }),
          );
        }
      }
    } finally {
      if (this.activeThreadId() === threadId || this.activeThreadId() === null) {
        this.loadingThread.set(false);
      }
    }
  }

  async batchOp(api: MessengerApi | null, messageIds: string[], op: MailBatchOp): Promise<void> {
    if (!api || !messageIds.length) return;
    await api.mailBatchOp(messageIds, op);
    await Promise.all([
      api.mailFolders().then((r) => this.folders.set(r.items)).catch(() => undefined),
      this.refreshThreads(api),
    ]);
    const tid = this.activeThreadId();
    if (tid) {
      const res = await api.mailThread(tid).catch(() => null);
      if (res) this.activeMessages.set(res.messages);
    }
  }

  async markAllRead(api: MessengerApi | null, scope: MailMarkAllReadScope): Promise<{ ok: boolean; count: number }> {
    if (!api) return { ok: false, count: 0 };
    const res = await api.mailMarkAllRead(scope);
    await Promise.all([
      api.mailFolders().then((r) => this.folders.set(r.items)).catch(() => undefined),
      this.refreshThreads(api),
    ]);
    const tid = this.activeThreadId();
    if (tid && res.count > 0) {
      const detail = await api.mailThread(tid).catch(() => null);
      if (detail) this.activeMessages.set(detail.messages);
    }
    return res;
  }

  async syncAccount(api: MessengerApi | null, accountId: string): Promise<void> {
    if (!api) return;
    this.syncing.set(true);
    try {
      await api.syncMailAccount(accountId).catch(() => undefined);
      const folders = await api.mailFolders().catch(() => ({ items: this.folders() }));
      this.folders.set(folders.items);
      await this.refreshThreads(api);
    } finally {
      this.syncing.set(false);
    }
  }

  async syncAll(api: MessengerApi | null): Promise<void> {
    if (!api) return;
    this.syncing.set(true);
    try {
      for (const acc of this.accounts()) {
        if (!acc.enabled || !acc.has_credential) continue;
        await api.syncMailAccount(acc.id).catch(() => undefined);
      }
      const folders = await api.mailFolders().catch(() => ({ items: this.folders() }));
      this.folders.set(folders.items);
      await this.refreshThreads(api);
    } finally {
      this.syncing.set(false);
    }
  }

  handleEvent(api: MessengerApi | null, event: ClientEvent): void {
    switch (event.event) {
      case "mail.account.upsert": {
        const list = this.accounts().filter((a) => a.id !== event.id);
        this.accounts.set([...list, event]);
        break;
      }
      case "mail.account.removed":
        this.accounts.set(this.accounts().filter((a) => a.id !== event.id));
        this.folders.set(this.folders().filter((f) => f.account_id !== event.id));
        break;
      case "mail.folder.changed":
        if (api) {
          void api.mailFolders().then((r) => this.folders.set(r.items)).catch(() => undefined);
          if (this.loaded) void this.refreshThreads(api).catch(() => undefined);
        }
        break;
      case "mail.outbox.upsert": {
        // Slim metadata event (no body/recipients/attachments); patch in place if known, refresh list to stay complete.
        const existing = this.outbox().find((o) => o.id === event.id);
        if (existing) {
          const updated: MailOutboxItem = {
            ...existing,
            state: event.state,
            undo_until: event.undo_until,
            scheduled_at: event.scheduled_at,
            attempts: event.attempts,
            last_error: event.last_error,
            updated_at: event.updated_at,
          };
          this.outbox.set([updated, ...this.outbox().filter((o) => o.id !== event.id)]);
        } else if (api) {
          void api.mailOutbox().then((r) => this.outbox.set(r.items)).catch(() => undefined);
        }
        break;
      }
      case "mail.outbox.removed":
        this.outbox.set(this.outbox().filter((o) => o.id !== event.id));
        break;
      case "mail.sync.state":
        this.accounts.set(
          this.accounts().map((a) =>
            a.id === event.state.account_id
              ? { ...a, status: event.state.status, last_sync_at: event.state.last_sync_at, last_error: event.state.last_error }
              : a,
          ),
        );
        break;
      case "mail.meta.changed":
        if (!api) break;
        if (event.area === "rules") void api.mailRules().then((r) => this.rules.set(r.items)).catch(() => undefined);
        else if (event.area === "smart_mailboxes") void api.mailSmartMailboxes().then((r) => this.smartMailboxes.set(r.items)).catch(() => undefined);
        else if (event.area === "vips") void api.mailVips().then((r) => this.vips.set(r.items)).catch(() => undefined);
        else if (event.area === "signatures") void api.mailSignatures().then((r) => this.signatures.set(r.items)).catch(() => undefined);
        else if (event.area === "reminders") void api.mailReminders().then((r) => this.reminders.set(r.items)).catch(() => undefined);
        else if (event.area === "smime") void api.mailSmimeCerts().then((r) => this.smimeCerts.set(r.items)).catch(() => undefined);
        else if (event.area === "preferences") {
          void api.mailPreferences().then((p) => this.preferences.set(p)).catch(() => undefined);
          void api.mailOAuthConfig().then((c) => this.oauthConfig.set(c)).catch(() => undefined);
          void this.refreshGrantsAndRequests(api);
        }
        break;
    }
  }
}

export const mailStore = new MailStore();
