import type { MailAccount, MailFolder } from "@real-bot/protocol";

/**
 * Total unread messages across Inbox folders (`special_use === "inbox"`).
 * Excludes disabled accounts when the account list is populated; when `accounts` is empty
 * (for example, folders arrived first or a standalone story seeded folders only), counts every inbox folder.
 */
export function mailInboxUnreadCount(
  folders: readonly MailFolder[],
  accounts: readonly MailAccount[] = [],
): number {
  const enabledIds =
    accounts.length > 0
      ? new Set(accounts.filter((a) => a.enabled).map((a) => a.id))
      : null;
  let total = 0;
  for (const folder of folders) {
    if (folder.special_use !== "inbox") continue;
    if (enabledIds && !enabledIds.has(folder.account_id)) continue;
    if (folder.unread_count > 0) total += folder.unread_count;
  }
  return total;
}

/** Total unread messages in Inbox folders (`special_use === "inbox"`) for a single account. */
export function mailAccountInboxUnreadCount(
  folders: readonly MailFolder[],
  accountId: string,
): number {
  let total = 0;
  for (const folder of folders) {
    if (folder.account_id !== accountId || folder.special_use !== "inbox") continue;
    if (folder.unread_count > 0) total += folder.unread_count;
  }
  return total;
}
