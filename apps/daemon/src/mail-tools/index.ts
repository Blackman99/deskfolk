/**
 * Unified Mail Tools Core (ADR 0126) shared by Bots and Project Sessions.
 */
import type { ToolResult } from "../collab-tools";
import { HttpError } from "../errors";
import type { MailService } from "../mail/service";
import type { MailSupervisor } from "../mail/supervisor";
import type { Store } from "../store";
import { toolFail as fail } from "../tool-result";
import { executeApprovedMailActionRequest, runMailManage, runMailSend } from "./high-risk-handlers";
import { availableMailToolsFor, type MailCaller } from "./policy";
import { runMailOverview, runMailRead, runMailSearch } from "./read-handlers";
import { ALL_MAIL_TOOL_DEFS, mailToolDefToAgentTool, READ_ONLY_MAIL_TOOLS } from "./schemas";
import { runMailDraft, runMailOrganize, runMailSaveAttachment } from "./write-handlers";

export {
  ALL_MAIL_TOOL_DEFS,
  READ_ONLY_MAIL_TOOLS,
  availableMailToolsFor,
  executeApprovedMailActionRequest,
  mailToolDefToAgentTool,
};
export type { MailCaller };

export type ExecuteMailToolDeps = {
  store: Store;
  mail: MailSupervisor;
  service: MailService;
  caller: MailCaller;
  markTainted: () => void;
  approved?: boolean;
};

export async function executeMailTool(
  name: string,
  args: Record<string, unknown>,
  deps: ExecuteMailToolDeps,
): Promise<ToolResult> {
  try {
    switch (name) {
      case "mail_overview":
        return await runMailOverview(args, deps);
      case "mail_search":
        return runMailSearch(args, deps);
      case "mail_read":
        return await runMailRead(args, deps);
      case "mail_draft":
        return await runMailDraft(args, deps);
      case "mail_organize":
        return runMailOrganize(args, deps);
      case "mail_save_attachment":
        return await runMailSaveAttachment(args, deps);
      case "mail_send":
        return runMailSend(args, deps);
      case "mail_manage":
        return runMailManage(args, deps);
      default:
        return fail("unknown_tool", `unknown mail tool: ${name}`);
    }
  } catch (err) {
    if (err instanceof HttpError) return fail(err.code, err.message);
    return fail("failed", err instanceof Error ? err.message : String(err));
  }
}
