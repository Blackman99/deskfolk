import { parseMailtoUrl, type MailtoDraft } from "@real-bot/protocol";
import { inDesktopShell, readShellBridge, type ShellBridge } from "./desktop-shell.ts";

type InAppMailtoHandler = (draft: MailtoDraft) => boolean | Promise<boolean>;
let inAppMailtoHandler: InAppMailtoHandler | null = null;

/**
 * Registers the desktop workbench's in-app `mailto:` compose handler (ADR 0125).
 * Prevents infinite loopback once Deskfolk is registered as the OS default mail handler.
 */
export function registerInAppMailtoHandler(handler: InAppMailtoHandler | null): void {
  inAppMailtoHandler = handler;
}

/**
 * Open an external link (http:, https:, mailto:) safely.
 * For `mailto:`, routes to Deskfolk's in-app composer when a handler is registered (preventing
 * loopback when Deskfolk is the system default mail app); otherwise opens via system handler.
 */
export async function openExternalLink(
  href: string,
  internals: ShellBridge | undefined = readShellBridge(),
): Promise<boolean> {
  const trimmed = href.trim();
  if (!trimmed.startsWith("https:") && !trimmed.startsWith("http:") && !trimmed.startsWith("mailto:")) {
    return false;
  }

  if (trimmed.toLowerCase().startsWith("mailto:") && inAppMailtoHandler) {
    const parsed = parseMailtoUrl(trimmed);
    if (parsed) {
      // Never fall back to OS openExternalLink when an in-app handler is registered;
      // if Deskfolk is the OS default mail client that would loop infinitely.
      await inAppMailtoHandler(parsed);
      return true;
    }
  }

  if (inDesktopShell(internals) && internals?.invoke) {
    try {
      await internals.invoke("open_external_url", { url: trimmed });
      return true;
    } catch {
      // Fall through to window.open if invoke failed
    }
  }

  if (typeof window !== "undefined" && typeof window.open === "function") {
    try {
      window.open(trimmed, "_blank", "noopener,noreferrer");
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
