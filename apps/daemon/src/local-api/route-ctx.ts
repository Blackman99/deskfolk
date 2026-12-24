import type { ProjectRunner } from "../project-runner";
import type { ClientEvent } from "@real-bot/protocol";
import type { McpHost } from "../mcp-host";
import { NotificationDeliveryScheduler, PresenceManager } from "../notifications";
import type { GotifyPushService } from "../remote/gotify";
import type { MailSupervisor } from "../mail/supervisor";
import type { Store } from "../store";
import type { RequestScope } from "../store/receipts";
import type { TurnEngine } from "../turn-engine";
import type { ParsedMutation } from "./parse";
import type { LocalApiOptions } from "./types";

/** What every route group of `dispatch` gets: the request, its parsed body and the services it may use. */
export type RouteCtx = {
  request: Request;
  url: URL;
  options: LocalApiOptions;
  publish: (event: ClientEvent) => void;
  engine: TurnEngine;
  projects: ProjectRunner;
  mcp: McpHost;
  input: ParsedMutation;
  scope?: RequestScope;
  notificationScheduler?: NotificationDeliveryScheduler;
  gotify?: GotifyPushService;
  mail: MailSupervisor;
  presence?: PresenceManager;
  store: Store;
  onQuit?: () => void;
  method: string;
  path: string;
};
