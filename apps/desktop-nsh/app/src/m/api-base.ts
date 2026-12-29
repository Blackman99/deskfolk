import type {
  AcceptanceCheckInput,
  LivePageRecord,
  LivePageState,
  LivePageStateRequest,
  LivePageStateResponse,
  MailAccount,
  MailActionRequest,
  MailActionRequestStatus,
  MailAddress,
  MailAgentGrant,
  MailBatchOp,
  MailBlockedSender,
  MailFlagColor,
  MailFolder,
  MailGlobalPreferences,
  MailGrantScopeMode,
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
  InterfaceCatalog,
  InterfacePatch,
  InterfaceResponse,
  InterfaceRevision,
  InterfaceRevisionHead,
  InterfaceWindowReport,
  AnswerAskRequest,
  ApiFormat,
  Approval,
  ControlActionRequest,
  ControlActionResult,
  CreateBotRequest,
  CreateBotResponse,
  ClaudeCodeModelList,
  ClaudeCodeSessionListing,
  AgentSessionList,
  ProjectAgent,
  CreateGroupRequest,
  CreateProjectSessionRequest,
  PatchProjectSessionRequest,
  ProjectPathLookup,
  ClaudeCodeCommandList,
  AgentReplay,
  GitChangesResponse,
  GitCommitDetail,
  GitDiffBase,
  GitDiffResponse,
  GitHubIssueDetail,
  GitHubIssueListResponse,
  GitHubListFilter,
  GitHubPrDetail,
  GitHubPrListResponse,
  GitHubRelatedResponse,
  GitHubRepoStatus,
  GitLogResponse,
  GitProjectTreeResponse,
  GitRepoSummary,
  GitWorktreesResponse,
  PlanReplay,
  SessionReplay,
  AgentRun,
  AgentRunTask,
  AgentTaskDetail,
  CreateHoldRequest,
  CreateProviderRequest,
  CreateRoutineRequest,
  CreateSkillRequest,
  CredentialOperation,
  DelegationView,
  EditMessageRequest,
  InsertMessageResponse,
  GroupLeadState,
  Hold,
  Lesson,
  LessonPatch,
  ListPage,
  Locale,
  McpServer,
  ModelSpeed,
  Message,
  MessageVersionsResponse,
  ModelLadderResponse,
  ModelLadderRung,
  PatchAcceptanceCheckRequest,
  PatchTaskSpecRequest,
  PatchTicketRequest,
  Playbook,
  PlaybookDiff,
  CustomStep,
  CustomStepSample,
  CustomStepTry,
  PlaybookImpact,
  PlaybookList,
  PlaybookRevision,
  PlaybookStepId,
  ProbeModelsResponse,
  TranscribeRequest,
  TranscribeResponse,
  TranslateRequest,
  TranslateResponse,
  PromptDetail,
  PromptRevisionRef,
  PromptSummary,
  Provider,
  PutPromptRequest,
  QualityReportRow,
  RenamePlanRequest,
  RequirementActionRequest,
  ResolveApprovalRequest,
  Routine,
  SequencedEvent,
  SessionDetail,
  SessionSummary,
  SetPlanScaleRequest,
  Settings,
  SharedSkill,
  SharedSkillsResponse,
  Skill,
  TaskDetail,
  Terminal,
  TerminalColors,
  TerminalScreenSnapshot,
  TerminalScrollback,
  TerminalSignal,
  Ticket,
  Turn,
  WorkAnswerResult,
  WorkspaceFileStat,
  WorkspaceImportResult,
  WorkspaceMoveResult,
  WorkspaceTrashResult,
  WorkspaceTreePage,
} from "@real-bot/protocol";
import type { RemoteRequest } from "@real-bot/remote";
import type { AttributionPlan } from "./chat/attribution.ts";
import type {
  NotificationDevice,
  NotificationDevicePatch,
  NotificationFilter,
  GotifyPushConfig,
  NotificationItem,
  NotificationListPage,
  NotificationPolicy,
  NotificationPolicyPatch,
  NotificationPresence,
  SessionNotificationPreference,
} from "./notifications/types.ts";
import {
  listNotifications,
  getNotification,
  markNotificationsRead,
  acknowledgeNotification,
  markSessionReadThrough,
  getNotificationPolicy,
  patchNotificationPolicy,
  putSessionNotificationPreference,
  getNotificationDevice,
  patchNotificationDevice,
  postNotificationPresence,
  getGotifyConfig,
} from "./notifications/client.ts";

/** What the shared members read and write on a row of a client's pending map. */
type PendingRow = {
  id: string;
  method: string;
  path: string;
  pending: boolean;
  supersedes?: string | null;
  credential?: { operationId: string; instance: string; seq: number };
};

/**
 * What the loopback client and the relay client send the same way. Each keeps its own pending map
 * and its own `request`; everything here goes through those.
 */
export abstract class ApiBase<Row extends PendingRow> {
  protected abstract readonly pending: Map<string, Row>;

  /**
   * Called as each answer comes back, before whoever asked goes on. The connection applies the
   * events still waiting in its inbox (`connection/event-inbox.ts`), so what reads the snapshot
   * after a write finds what that write's own events did, as when every event applied on arrival.
   */
  answered: (() => void) | null = null;

  abstract credentialOperations(): Promise<{ items: CredentialOperation[] }>;

  abstract forgetResolvedRequest(id: string): void;

  protected abstract request<T>(
    method: RemoteRequest["method"],
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    conditional?: Record<string, string>,
    returnEtag?: boolean,
    supersedes?: string | null,
    id?: string,
  ): Promise<T>;

  pendingRequests(): Array<{ id: string; method: string; path: string }> {
    return [...this.pending.values()].filter((row) => row.pending).map(({ id, method, path }) => ({ id, method, path }));
  }

  hasPendingRequest(id: string): boolean {
    return [...this.pending.values()].some((row) => row.id === id);
  }

  /** Only an accepted stream transition after this request's own operation proves retirement. */
  observeCredentialFrame(frame: SequencedEvent): void {
    if (frame.payload.event !== "credential_operations.changed") return;
    for (const row of this.pending.values()) {
      const seen = row.credential;
      if (seen && (seen.instance !== frame.event_instance_id || frame.seq <= seen.seq)) continue;
      const operation = frame.payload.items.find((op) => op.request_id === row.id);
      if (seen && operation?.id !== seen.operationId) this.retireSuperseded(row.id);
      else if (operation) row.credential = { operationId: operation.id, instance: frame.event_instance_id, seq: frame.seq };
    }
  }

  async resolveCredential(id: string, action: "repair" | "cancel", value?: string): Promise<void> {
    const predecessor = (await this.credentialOperations()).items.find((op) => op.id === id)?.request_id;
    await this.request("POST", `/v1/credential-operations/${id}/resolve`, { action, ...(action === "repair" ? { value } : {}) }, undefined, {}, false, predecessor);
  }

  protected retireSuperseded(id: string): void {
    const row = [...this.pending.values()].find((item) => item.id === id);
    if (!row) return;
    this.forgetResolvedRequest(id);
    if (row.supersedes) this.retireSuperseded(row.supersedes);
  }

  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.request<T>("GET", path, undefined, signal);
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PATCH", path, body);
  }

  async post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  async put<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>("PUT", path, body);
  }

  async routines(): Promise<Routine[]> {
    return (await this.get<ListPage<Routine>>("/v1/routines")).items;
  }

  async createRoutine(body: CreateRoutineRequest): Promise<Routine> {
    return this.post<Routine>("/v1/routines", body);
  }

  async deleteRoutine(id: string, ifRevision: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/routines/${encodeURIComponent(id)}`, { if_revision: ifRevision });
  }

  async settings(): Promise<Settings> {
    return this.get<Settings>("/v1/settings");
  }

  async probeModels(body: {
    endpoint_base_url?: string;
    endpoint_api_key?: string;
    api_format?: ApiFormat;
    /** Anthropic's `wrkspc_…`; "" or null for none, absent for the named endpoint's own. */
    workspace_id?: string | null;
    provider_id?: string;
  }): Promise<ProbeModelsResponse> {
    return this.post<ProbeModelsResponse>("/v1/models/probe", body);
  }

  /** One recording to the speech endpoint, its text back (ADR 0073). Stores nothing, carries no receipt. */
  async transcribe(body: TranscribeRequest, signal?: AbortSignal): Promise<TranscribeResponse> {
    return this.request<TranscribeResponse>("POST", "/v1/speech/transcribe", body, signal);
  }

  /** Times one enabled model and checks it calls tools; the speed is recorded on the endpoint (ADR 0067). */
  /** Words you selected, translated on the model chosen for it (ADR 0121). */
  async translate(body: TranslateRequest, signal?: AbortSignal): Promise<TranslateResponse> {
    return this.request<TranslateResponse>("POST", "/v1/translate", body, signal);
  }

  async speedTest(providerId: string, model: string): Promise<ModelSpeed> {
    return this.post<ModelSpeed>(`/v1/providers/${providerId}/speed-test`, { model });
  }

  async createProvider(body: CreateProviderRequest): Promise<Provider> {
    return this.post<Provider>("/v1/providers", body);
  }

  async createBot(body: CreateBotRequest): Promise<CreateBotResponse> {
    return this.post<CreateBotResponse>("/v1/bots", body);
  }

  /** The models one Claude account offers, as Claude Code's own `/model` lists them (ADR 0095). */
  async claudeCodeModels(configDir: string | null): Promise<ClaudeCodeModelList> {
    return this.get<ClaudeCodeModelList>(`/v1/runtime/claude-code/models${configDir ? `?config_dir=${encodeURIComponent(configDir)}` : ""}`);
  }

  /** Claude Code sessions the Mac holds, newest first (ADR 0095). */
  async claudeCodeSessions(limit = 40): Promise<ClaudeCodeSessionListing[]> {
    const page = await this.get<{ items: ClaudeCodeSessionListing[] }>(`/v1/runtime/claude-code/sessions?limit=${limit}`);
    return page.items;
  }

  /** An agent's terminal sessions the Mac could carry on, newest first (ADR 0095; Codex, ADR 0099). */
  async agentSessions(agent: ProjectAgent, limit = 40): Promise<AgentSessionList> {
    return this.get<AgentSessionList>(`/v1/runtime/agents/${agent}/sessions?limit=${limit}`);
  }

  /** A project session (ADR 0095): new in a directory, or carrying a terminal session on. */
  async createProjectSession(body: CreateProjectSessionRequest): Promise<SessionDetail> {
    return this.post<SessionDetail>("/v1/project-sessions", body);
  }

  /** The model or thinking level a project session's runs ask for (ADR 0095); null: the agent's own default. */
  async tuneProjectSession(sessionId: string, change: PatchProjectSessionRequest): Promise<SessionDetail> {
    return this.patch<SessionDetail>(`/v1/project-sessions/${encodeURIComponent(sessionId)}`, change);
  }

  /** The newest run of a project session; the event stream carries only changes after it. */
  async projectRun(sessionId: string): Promise<AgentRun | null> {
    return (await this.get<{ run: AgentRun | null }>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/run`)).run;
  }

  /** Every tool call a project session's agent made, read back from its own session files (ADR 0095), for the task map. */
  async projectReplay(sessionId: string): Promise<AgentReplay> {
    return this.get<AgentReplay>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/replay`);
  }

  /** A plan's tool calls wherever its turns ran, each with where it worked and its conversation (ADR 0097), for the task map. */
  async planReplay(taskId: string): Promise<PlanReplay> {
    return this.get<PlanReplay>(`/v1/tasks/${encodeURIComponent(taskId)}/replay`);
  }

  /** Where a path a project session's agent cites is on the Mac (ADR 0095): under its directory, or found there by name. */
  async locateProjectPath(sessionId: string, path: string): Promise<ProjectPathLookup> {
    return this.get<ProjectPathLookup>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/locate?path=${encodeURIComponent(path)}`);
  }

  /** The slash commands Claude Code offers in a project session (ADR 0098), for the composer's `/`. */
  async projectCommands(sessionId: string): Promise<ClaudeCodeCommandList> {
    return this.get<ClaudeCodeCommandList>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/commands`);
  }

  /** A Bot conversation's tool calls with where each worked, as the app recorded them (ADR 0097), for the task map. */
  async sessionReplay(sessionId: string): Promise<SessionReplay> {
    return this.get<SessionReplay>(`/v1/sessions/${encodeURIComponent(sessionId)}/replay`);
  }

  /** `approvalId`: the card you pressed; refused when another has taken its place meanwhile. */
  async answerAgentRun(runId: string, allow: boolean, approvalId?: string): Promise<AgentRun> {
    return this.post<AgentRun>(`/v1/agent-runs/${encodeURIComponent(runId)}/${allow ? "approve" : "deny"}`, approvalId ? { approval_id: approvalId } : undefined);
  }

  async stopAgentRun(runId: string): Promise<AgentRun> {
    return this.post<AgentRun>(`/v1/agent-runs/${encodeURIComponent(runId)}/stop`);
  }

  /** What the session's runs have sent to the background and their subagents, newest run first (ADR 0095, 25). */
  async projectTasks(sessionId: string): Promise<AgentRunTask[]> {
    return (await this.get<{ tasks: AgentRunTask[] }>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/tasks`)).tasks;
  }

  /** One task opened: what it printed, or what a subagent did so far. */
  async agentTaskDetail(runId: string, taskId: string): Promise<AgentTaskDetail> {
    return this.get<AgentTaskDetail>(`/v1/agent-runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}`);
  }

  async stopAgentTask(runId: string, taskId: string): Promise<AgentRun> {
    return this.post<AgentRun>(`/v1/agent-runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/stop`);
  }

  async createGroup(body: CreateGroupRequest): Promise<SessionDetail> {
    return this.post<SessionDetail>("/v1/sessions", body);
  }

  async addMember(sessionId: string, botId: string): Promise<SessionDetail> {
    return this.post<SessionDetail>(`/v1/sessions/${sessionId}/members`, { bot_id: botId });
  }

  async session(id: string): Promise<SessionDetail> {
    return this.get<SessionDetail>(`/v1/sessions/${id}`);
  }

  async markSessionRead(id: string): Promise<SessionSummary> {
    return this.post<SessionSummary>(`/v1/sessions/${id}/read`);
  }

  /** Your 「记为模型问题」 on a board card (ADR 0050), or taking it back. */
  async markTurnModel(turnId: string, marked: boolean): Promise<{ turn_id: string; marked: boolean }> {
    return this.request<{ turn_id: string; marked: boolean }>(marked ? "POST" : "DELETE", `/v1/turns/${encodeURIComponent(turnId)}/mark-model`);
  }

  /** The quality report (ADR 0050): per Bot × model × plan kind over the last `days`. */
  async qualityReport(days = 7): Promise<QualityReportRow[]> {
    return (await this.get<ListPage<QualityReportRow>>(`/v1/quality/report?days=${days}`)).items;
  }

  /** The model ladder you ordered (ADR 0054), and whether this engine level has one (level 7). */
  async modelLadder(): Promise<ModelLadderResponse> {
    return this.get<ModelLadderResponse>("/v1/model-ladder");
  }

  async setModelLadder(items: ModelLadderRung[]): Promise<ModelLadderResponse> {
    return this.request<ModelLadderResponse>("PUT", "/v1/model-ladder", { items });
  }

  /** The project skills (ADR 0052), and whether sharing is on (engine level 8). */
  async listSharedSkills(): Promise<SharedSkillsResponse> {
    return this.get<SharedSkillsResponse>("/v1/shared-skills");
  }

  /** Your 共享 on a Bot's skill: a copy every Bot reads, or the copy brought up to date. */
  async shareSkill(skillId: string): Promise<SharedSkill> {
    return this.request<SharedSkill>("POST", `/v1/skills/${encodeURIComponent(skillId)}/share`);
  }

  async setSharedSkillEnabled(id: string, enabled: boolean): Promise<SharedSkill> {
    return this.patch<SharedSkill>(`/v1/shared-skills/${encodeURIComponent(id)}`, { enabled });
  }

  async unshareSkill(id: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/shared-skills/${encodeURIComponent(id)}`);
  }

  /** What the app learned from failures and checks itself (ADR 0050), newest first. */
  async listLessons(): Promise<Lesson[]> {
    return (await this.get<ListPage<Lesson>>("/v1/lessons")).items;
  }

  /** Your edit of a lesson: retire it, bring it back, warn or block, reword it. */
  async patchLesson(id: string, patch: LessonPatch): Promise<Lesson> {
    return this.patch<Lesson>(`/v1/lessons/${encodeURIComponent(id)}`, patch);
  }

  /** Your new name for a job; its folder keeps its name. */
  async renamePlan(taskId: string, body: RenamePlanRequest): Promise<TaskDetail> {
    return this.patch<TaskDetail>(`/v1/tasks/${encodeURIComponent(taskId)}`, body);
  }

  /** Your word on a job's size (ADR 0060): a large one is laid out with a sample first; single, it is not. */
  async setPlanScale(taskId: string, body: SetPlanScaleRequest): Promise<TaskDetail> {
    return this.patch<TaskDetail>(`/v1/tasks/${encodeURIComponent(taskId)}`, body);
  }

  /** Takes back one change a retrospective made to its Bot's memories or skills (ADR 0062); the plan it is shown on comes back. */
  async undoRetrospectiveChange(retrospectiveId: string, index: number): Promise<TaskDetail> {
    return this.post<TaskDetail>(`/v1/retrospectives/${encodeURIComponent(retrospectiveId)}/changes/${index}/undo`, {});
  }

  /** Every engine and the default (ADR 0085). */
  async listPlaybooks(): Promise<PlaybookList> {
    return this.get<PlaybookList>("/v1/playbooks");
  }

  /** The System section an engine's Bots read when it says nothing of its own, and the one it has. */
  async playbookSystem(id: string, locale: Locale): Promise<{ text: string; own: string | null; append?: string | null }> {
    return this.get<{ text: string; own: string | null; append?: string | null }>(`/v1/playbooks/${encodeURIComponent(id)}/system?locale=${locale}`);
  }

  /** What moving to an engine with no jobs would leave standing: one conversation, or every one following the default. */
  async playbookImpact(sessionId?: string | null): Promise<PlaybookImpact> {
    return this.get<PlaybookImpact>(`/v1/playbooks/impact${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ""}`);
  }

  /** Your changes to an engine, as a whole diff from its built-in, guarded by the change you last saw. */
  async savePlaybook(id: string, diff: PlaybookDiff, ifRevision: string | null): Promise<Playbook> {
    return this.put<Playbook>(`/v1/playbooks/${encodeURIComponent(id)}`, { diff, if_revision: ifRevision });
  }

  /** A step of your own judged on a sample (ADR 0105): nothing is refused, sent back or recorded. Left out, the sample is the newest of its kind. */
  async tryCustomStep(playbookId: string, step: CustomStep, sample?: CustomStepSample): Promise<CustomStepTry> {
    return this.post<CustomStepTry>(`/v1/playbooks/${encodeURIComponent(playbookId)}/custom-steps/try`, { step, ...(sample ? { sample } : {}) });
  }

  /** One step of an engine back to its built-in, or the whole engine when `step` is null. */
  async resetPlaybook(id: string, step: PlaybookStepId | null, ifRevision: string | null): Promise<Playbook> {
    return this.post<Playbook>(`/v1/playbooks/${encodeURIComponent(id)}/reset`, { step, if_revision: ifRevision });
  }

  /** Undoes the latest change to an engine using its recorded snapshot. */
  async undoPlaybook(id: string, ifRevision: string | null): Promise<Playbook> {
    return this.post<Playbook>(`/v1/playbooks/${encodeURIComponent(id)}/undo`, { if_revision: ifRevision });
  }

  /** A new engine of your own, starting from another's changes. */
  async createPlaybook(from: string, name: string): Promise<Playbook> {
    return this.post<Playbook>("/v1/playbooks", { from, name });
  }

  async renamePlaybook(id: string, name: string, ifRevision: string | null): Promise<Playbook> {
    return this.patch<Playbook>(`/v1/playbooks/${encodeURIComponent(id)}`, { name, if_revision: ifRevision });
  }

  /** A custom engine removed; the conversations that ran it follow the default again. */
  async deletePlaybook(id: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/playbooks/${encodeURIComponent(id)}`);
  }

  /** An engine's changes, newest first. */
  async playbookRevisions(id: string): Promise<PlaybookRevision[]> {
    return (await this.get<{ items: PlaybookRevision[] }>(`/v1/playbooks/${encodeURIComponent(id)}/revisions`)).items;
  }

  /** The engine a conversation runs; null follows the default. */
  async setSessionPlaybook(sessionId: string, playbookId: string | null): Promise<SessionDetail> {
    return this.put<SessionDetail>(`/v1/sessions/${encodeURIComponent(sessionId)}/playbook`, { playbook_id: playbookId });
  }

  /** Every built-in prompt and its state (ADR 0064). */
  async listPrompts(): Promise<PromptSummary[]> {
    return (await this.get<{ items: PromptSummary[] }>("/v1/prompts")).items;
  }

  /** One built-in prompt in one of its languages, in full: the text in force, the fixed format, the default, its history. */
  async getPrompt(id: string, locale: Locale): Promise<PromptDetail> {
    return this.get<PromptDetail>(`/v1/prompts/${encodeURIComponent(id)}/${locale}`);
  }

  /** Your version of a prompt, guarded by the latest change you saw (`if_revision`, null on one nobody changed). */
  async putPrompt(id: string, locale: Locale, body: PutPromptRequest): Promise<PromptDetail> {
    return this.put<PromptDetail>(`/v1/prompts/${encodeURIComponent(id)}/${locale}`, body);
  }

  async resetPrompt(id: string, locale: Locale, ifRevision: string | null): Promise<PromptDetail> {
    return this.post<PromptDetail>(`/v1/prompts/${encodeURIComponent(id)}/${locale}/reset`, { if_revision: ifRevision });
  }

  /** Your version against a newer default that did not merge: keep yours. */
  async keepMyPrompt(id: string, locale: Locale, ifRevision: string | null): Promise<PromptDetail> {
    return this.post<PromptDetail>(`/v1/prompts/${encodeURIComponent(id)}/${locale}/keep-mine`, { if_revision: ifRevision });
  }

  /** The change an approval card let through, for the card's own Undo; null when it made none. */
  async promptRevisionForApproval(approvalId: string): Promise<PromptRevisionRef | null> {
    return (await this.get<{ items: PromptRevisionRef[] }>(`/v1/prompt-revisions?approval_id=${encodeURIComponent(approvalId)}`)).items[0] ?? null;
  }

  async undoPromptRevision(revisionId: string): Promise<PromptDetail> {
    return this.post<PromptDetail>(`/v1/prompt-revisions/${encodeURIComponent(revisionId)}/undo`, {});
  }

  async restorePromptRevision(revisionId: string): Promise<PromptDetail> {
    return this.post<PromptDetail>(`/v1/prompt-revisions/${encodeURIComponent(revisionId)}/restore`, {});
  }

  /** Your interface profile (ADR 0106) with what each kind of window last found after applying it. */
  async getInterface(): Promise<InterfaceResponse> {
    return this.get<InterfaceResponse>("/v1/interface");
  }

  /** A change to it as Settings makes one: a sitting (`edit_session`) folds into one revision; `if_revision` guards a stale page. */
  async patchInterface(body: { patch: InterfacePatch; if_revision?: string | null; edit_session?: string; reason?: string }): Promise<InterfaceResponse> {
    return this.patch<InterfaceResponse>("/v1/interface", body);
  }

  /** Its changes, newest first; those one turn or one card made when asked. */
  async listInterfaceRevisions(filter: { turn_id?: string; approval_id?: string; limit?: number } = {}): Promise<InterfaceRevisionHead[]> {
    const query = new URLSearchParams();
    if (filter.turn_id) query.set("turn_id", filter.turn_id);
    if (filter.approval_id) query.set("approval_id", filter.approval_id);
    if (filter.limit) query.set("limit", String(filter.limit));
    const suffix = query.size ? `?${query.toString()}` : "";
    return (await this.get<{ items: InterfaceRevisionHead[] }>(`/v1/interface/revisions${suffix}`)).items;
  }

  async getInterfaceRevision(revisionId: string): Promise<InterfaceRevision> {
    return this.get<InterfaceRevision>(`/v1/interface/revisions/${encodeURIComponent(revisionId)}`);
  }

  async undoInterfaceRevision(revisionId: string): Promise<InterfaceResponse> {
    return this.post<InterfaceResponse>(`/v1/interface/revisions/${encodeURIComponent(revisionId)}/undo`, {});
  }

  async restoreInterfaceRevision(revisionId: string): Promise<InterfaceResponse> {
    return this.post<InterfaceResponse>(`/v1/interface/revisions/${encodeURIComponent(revisionId)}/restore`, {});
  }

  /** What this window found after applying the interface, and on the desktop what the app has. */
  async reportInterfaceWindow(body: { report: Omit<InterfaceWindowReport, "at">; catalog?: InterfaceCatalog }): Promise<void> {
    await this.post<unknown>("/v1/interface/window", body);
  }

  /** Your edit of a plan's spec: the whole spec, guarded by the revision you edited from. */
  async patchTaskSpec(taskId: string, body: PatchTaskSpecRequest): Promise<TaskDetail> {
    return this.patch<TaskDetail>(`/v1/tasks/${encodeURIComponent(taskId)}/spec`, body);
  }

  /** Your edit of one ticket: only the fields sent change. */
  async patchTicket(ticketId: string, body: PatchTicketRequest): Promise<Ticket> {
    return this.patch<Ticket>(`/v1/tickets/${encodeURIComponent(ticketId)}`, body);
  }

  /** Adds an acceptance check that proves one line of the plan; the plan comes back whole with it. */
  async createCheck(taskId: string, body: AcceptanceCheckInput): Promise<TaskDetail> {
    return this.post<TaskDetail>(`/v1/tasks/${encodeURIComponent(taskId)}/checks`, body);
  }

  /** Your edit of one check: redefining it drops its past runs and starts a fresh one. */
  async patchCheck(checkId: string, body: PatchAcceptanceCheckRequest): Promise<TaskDetail> {
    return this.patch<TaskDetail>(`/v1/checks/${encodeURIComponent(checkId)}`, body);
  }

  /** Puts a check from your words in force (ADR 0040 P3); a replacement takes the place of the check it replaces. */
  async confirmCheck(checkId: string): Promise<TaskDetail> {
    return this.post<TaskDetail>(`/v1/checks/${encodeURIComponent(checkId)}/confirm`, {});
  }

  /**
   * Your choice on an entry of the requirements ledger, from the plan's board (ADR 0040 P3): take it
   * up, turn it down, let it go, set it not to hold for this plan (or back), or make it hold for the
   * whole conversation. The plan it was shown on comes back whole.
   */
  async requirementAction(requirementId: string, body: RequirementActionRequest): Promise<TaskDetail> {
    return this.post<TaskDetail>(`/v1/requirements/${encodeURIComponent(requirementId)}/action`, body);
  }

  /** Runs one check, or every active check of the plan when none is named. */
  async runChecks(taskId: string, checkId?: string): Promise<TaskDetail> {
    return this.post<TaskDetail>(
      `/v1/tasks/${encodeURIComponent(taskId)}/checks/run`,
      checkId ? { check_id: checkId } : {},
    );
  }

  /** Follow a running command's output. The id is `<turn_id>:<tool_call_id>`. */
  async watchCommand(id: string, from: number): Promise<void> {
    await this.post<void>("/v1/streams/watch", { id, from });
  }

  async unwatchCommand(id: string): Promise<void> {
    await this.post<void>("/v1/streams/unwatch", { id });
  }

  async terminals(): Promise<Terminal[]> {
    return (await this.get<{ items: Terminal[] }>("/v1/terminals")).items;
  }

  /**
   * Put live pages in one state (ADR 0120, addendum 1): 结束, 移除, or open again. A runtime older
   * than the lists answers 404 for the path; `livePageListOn` on the snapshot says beforehand.
   */
  async setLivePageState(ids: string[], state: LivePageState): Promise<LivePageRecord[]> {
    return (await this.post<LivePageStateResponse>("/v1/live-pages/state", { ids, state } satisfies LivePageStateRequest)).items;
  }

  async openTerminal(cwd: string, rows: number, cols: number): Promise<Terminal> {
    return this.post<Terminal>("/v1/terminals", { cwd, rows, cols });
  }

  async terminalInput(id: string, data: string): Promise<void> {
    await this.post<void>(`/v1/terminals/${id}/input`, { data });
  }

  async terminalResize(id: string, rows: number, cols: number): Promise<Terminal> {
    return this.post<Terminal>(`/v1/terminals/${id}/resize`, { rows, cols });
  }

  async terminalSignal(id: string, signal: TerminalSignal): Promise<void> {
    await this.post<void>(`/v1/terminals/${id}/signal`, { signal });
  }

  /** Start receiving this terminal's bytes on the event socket, from a byte offset. */
  async watchTerminal(id: string, from: number): Promise<Terminal> {
    return this.post<Terminal>(`/v1/terminals/${id}/watch`, { from });
  }

  async unwatchTerminal(id: string): Promise<void> {
    await this.post<void>(`/v1/terminals/${id}/unwatch`, {});
  }

  async terminalScrollback(id: string, from: number): Promise<TerminalScrollback> {
    return this.get<TerminalScrollback>(`/v1/terminals/${id}/scrollback?from=${from}`);
  }

  /** The screen as the daemon holds it, and the offset live bytes resume at. What a pane attaches to. */
  async terminalScreen(id: string, _options?: { mode?: "shm" }): Promise<TerminalScreenSnapshot> {
    return this.get<TerminalScreenSnapshot>(`/v1/terminals/${id}/screen`);
  }

  /** ⌘K for the session, so a pane that attaches later does not bring the history back. */
  async clearTerminalScreen(id: string): Promise<void> {
    await this.post<void>(`/v1/terminals/${id}/clear`, {});
  }

  /** This pane's colours, which the daemon answers a program's colour requests with. */
  async terminalColors(id: string, colors: TerminalColors): Promise<void> {
    await this.post<void>(`/v1/terminals/${id}/colors`, colors);
  }

  async closeTerminal(id: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/terminals/${id}`);
  }

  async workspaceTree(path = ""): Promise<WorkspaceTreePage> {
    const query = path ? `?path=${encodeURIComponent(path)}` : "";
    return this.get<WorkspaceTreePage>(`/v1/workspace/tree${query}`);
  }

  /** What a file is now, without its bytes: an open preview polls it to see whether the file changed. */
  async fileStat(target: { path: string } | { attachmentId: string }, signal?: AbortSignal): Promise<WorkspaceFileStat> {
    return this.get<WorkspaceFileStat>(
      "attachmentId" in target ? `/v1/attachments/${target.attachmentId}/stat` : `/v1/workspace/stat?path=${encodeURIComponent(target.path)}`,
      signal,
    );
  }

  async putWorkspaceFile(path: string, content: string, ifMatch?: string | null): Promise<string | null> {
    return this.request<string | null>("PUT", "/v1/workspace/file", { path, content }, undefined, ifMatch ? { "If-Match": ifMatch } : {}, true);
  }
  /** Into the Mac's Trash; a path already gone comes back as trashed. */
  async trashWorkspacePaths(paths: string[]): Promise<WorkspaceTrashResult> {
    return this.post<WorkspaceTrashResult>("/v1/workspace/trash", { paths });
  }
  /**
   * Files dropped on the file tree from Finder (absolute paths on the Mac), copied into `dir`: a
   * workspace folder (`""` for the workspace itself) or a project's folder written absolute. Only
   * the Mac's own window can: through the relay the Mac has no such route.
   */
  async importIntoWorkspace(dir: string, sources: string[]): Promise<WorkspaceImportResult> {
    return this.post<WorkspaceImportResult>("/v1/workspace/import", { dir, sources });
  }
  /** Rows dragged inside a file tree, moved into `dir`; each written as the tree writes it. The Mac's own window only. */
  async moveInWorkspace(dir: string, sources: string[]): Promise<WorkspaceMoveResult> {
    return this.post<WorkspaceMoveResult>("/v1/workspace/move", { dir, sources });
  }

  async stop(turnId?: string): Promise<void> {
    await this.post("/v1/turns/stop", turnId ? { turn_id: turnId } : {});
  }

  /** A stop you chose from a menu; `session_id` is where you chose it, for the work log. Nothing is said in it (ADR 0101). */
  async createHold(body: CreateHoldRequest): Promise<Hold> {
    return this.post<Hold>("/v1/holds", body);
  }

  /** Your lift of one stop; the work it ended opens again. */
  async liftHold(holdId: string): Promise<Hold> {
    return this.post<Hold>(`/v1/holds/${encodeURIComponent(holdId)}/lift`, {});
  }

  /** A button on a line about your stops: your line's stop or go on, or an older receipt's undo, widen, narrow, or go on. */
  async controlAction(messageId: string, body: ControlActionRequest): Promise<ControlActionResult> {
    return this.post<ControlActionResult>(`/v1/messages/${encodeURIComponent(messageId)}/control`, body);
  }

  async continueInterrupt(messageId: string): Promise<Turn> {
    return this.post<Turn>("/v1/turns/continue", { message_id: messageId });
  }

  /** Your answer to a Bot's question, written onto the question; returns it as it now reads. */
  async answerAsk(messageId: string, answer: AnswerAskRequest, opts: { requestId?: string } = {}): Promise<Message> {
    return this.request<Message>("POST", `/v1/messages/${messageId}/answer`, answer, undefined, {}, false, null, opts.requestId);
  }

  async putReaction(messageId: string, emoji: string): Promise<void> {
    await this.request<void>("PUT", `/v1/messages/${messageId}/reactions`, { emoji });
  }

  async deleteReaction(messageId: string, emoji: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/messages/${messageId}/reactions`, { emoji });
  }

  async createSkill(body: CreateSkillRequest): Promise<Skill> {
    return this.post<Skill>("/v1/skills", body);
  }

  async createMcpServer(body: {
    name: string;
    transport?: "stdio" | "http";
    command?: string;
    args?: string[];
    url?: string;
    headers?: Array<{ name: string; value: string }>;
    auth?: string;
    enabled: boolean;
    usage_note?: string;
  }): Promise<McpServer> {
    return this.post<McpServer>("/v1/mcp-servers", body);
  }

  async resolveApproval(id: string, body: ResolveApprovalRequest): Promise<Approval> {
    return this.post<Approval>(`/v1/approvals/${id}/resolve`, body);
  }

  async listNotifications(opts: {
    filter: NotificationFilter;
    limit?: number;
    cursor?: string | null;
    signal?: AbortSignal;
  }): Promise<NotificationListPage> {
    return listNotifications(this, opts);
  }

  async getNotification(id: string): Promise<NotificationItem> {
    return getNotification(this, id);
  }

  async markNotificationsRead(
    body: { ids: string[] } | { through_ordinal: number; filter: "all" },
  ): Promise<void> {
    return markNotificationsRead(this, body);
  }

  async acknowledgeNotification(id: string, ifRevision: number): Promise<void> {
    return acknowledgeNotification(this, id, ifRevision);
  }

  async markSessionReadThrough(sessionId: string, throughMessageId: string): Promise<SessionSummary> {
    return markSessionReadThrough(this, sessionId, throughMessageId);
  }

  async getNotificationPolicy(): Promise<NotificationPolicy> {
    return getNotificationPolicy(this);
  }

  async patchNotificationPolicy(patch: NotificationPolicyPatch): Promise<NotificationPolicy> {
    return patchNotificationPolicy(this, patch);
  }

  async putSessionNotificationPreference(
    sessionId: string,
    body: { muted: boolean; if_revision: number },
  ): Promise<SessionNotificationPreference> {
    return putSessionNotificationPreference(this, sessionId, body);
  }

  async getNotificationDevice(): Promise<NotificationDevice> {
    return getNotificationDevice(this);
  }

  async patchNotificationDevice(patch: NotificationDevicePatch): Promise<NotificationDevice> {
    return patchNotificationDevice(this, patch);
  }

  async postNotificationPresence(body: NotificationPresence): Promise<void> {
    return postNotificationPresence(this, body);
  }

  async getGotifyConfig(): Promise<GotifyPushConfig> {
    return getGotifyConfig(this);
  }

  delegations(sessionId: string): Promise<{ items: DelegationView[] }> {
    return this.get<{ items: DelegationView[] }>(`/v1/sessions/${encodeURIComponent(sessionId)}/delegations`);
  }

  groupLead(sessionId: string): Promise<GroupLeadState> {
    return this.get<GroupLeadState>(`/v1/sessions/${encodeURIComponent(sessionId)}/lead`);
  }

  confirmGroupLead(sessionId: string, botId: string | null): Promise<GroupLeadState> {
    return this.put<GroupLeadState>(`/v1/sessions/${encodeURIComponent(sessionId)}/lead`, { bot_id: botId, confirmed: true });
  }

  attributionPlans(messageId: string): Promise<{ items: AttributionPlan[] }> {
    return this.get<{ items: AttributionPlan[] }>(`/v1/messages/${encodeURIComponent(messageId)}/attribution`);
  }

  editMessage(id: string, body: string): Promise<Message> {
    return this.patch<Message>(`/v1/messages/${encodeURIComponent(id)}`, { body } satisfies EditMessageRequest);
  }

  // --- Project session Git & GitHub views (ADR 0118) ---

  gitSummary(
    sessionId: string,
    opts: { repo?: string | null; worktree?: string | null; quick?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitRepoSummary> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.quick) q.set("quick", "1");
    const qs = q.toString();
    return this.get<GitRepoSummary>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/git${qs ? `?${qs}` : ""}`, signal);
  }

  gitChanges(
    sessionId: string,
    opts: { base?: GitDiffBase; repo?: string | null; worktree?: string | null; scope?: "repo" | "dir" } = {},
    signal?: AbortSignal,
  ): Promise<GitChangesResponse> {
    const q = new URLSearchParams();
    if (opts.base) q.set("base", opts.base);
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.scope) q.set("scope", opts.scope);
    const qs = q.toString();
    return this.get<GitChangesResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/git/changes${qs ? `?${qs}` : ""}`, signal);
  }

  gitDiff(
    sessionId: string,
    opts: { path: string; base?: GitDiffBase; commit?: string | null; repo?: string | null; worktree?: string | null; maxBytes?: number | null },
    signal?: AbortSignal,
  ): Promise<GitDiffResponse> {
    const q = new URLSearchParams({ path: opts.path });
    if (opts.base) q.set("base", opts.base);
    if (opts.commit) q.set("commit", opts.commit);
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.maxBytes) q.set("max_bytes", String(opts.maxBytes));
    return this.get<GitDiffResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/git/diff?${q.toString()}`, signal);
  }

  gitTree(
    sessionId: string,
    opts: { refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitProjectTreeResponse> {
    const q = new URLSearchParams();
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitProjectTreeResponse>(
      `/v1/project-sessions/${encodeURIComponent(sessionId)}/git/tree${qs ? `?${qs}` : ""}`,
      signal,
    );
  }

  gitWorktrees(
    sessionId: string,
    opts: { repo?: string | null } = {},
    signal?: AbortSignal,
  ): Promise<GitWorktreesResponse> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    const qs = q.toString();
    return this.get<GitWorktreesResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/git/worktrees${qs ? `?${qs}` : ""}`, signal);
  }

  gitLog(
    sessionId: string,
    opts: { scope?: "branch" | "all"; limit?: number; skip?: number; repo?: string | null; worktree?: string | null } = {},
    signal?: AbortSignal,
  ): Promise<GitLogResponse> {
    const q = new URLSearchParams();
    if (opts.scope) q.set("scope", opts.scope);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    if (opts.skip !== undefined && opts.skip > 0) q.set("skip", String(opts.skip));
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    const qs = q.toString();
    return this.get<GitLogResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/git/log${qs ? `?${qs}` : ""}`, signal);
  }

  gitCommit(
    sessionId: string,
    oid: string,
    opts: { repo?: string | null; worktree?: string | null } = {},
    signal?: AbortSignal,
  ): Promise<GitCommitDetail> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    const qs = q.toString();
    return this.get<GitCommitDetail>(
      `/v1/project-sessions/${encodeURIComponent(sessionId)}/git/commits/${encodeURIComponent(oid)}${qs ? `?${qs}` : ""}`,
      signal,
    );
  }

  githubStatus(
    sessionId: string,
    opts: { repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubRepoStatus> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubRepoStatus>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/github${qs ? `?${qs}` : ""}`, signal);
  }

  githubRelated(
    sessionId: string,
    opts: { repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubRelatedResponse> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubRelatedResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/github/related${qs ? `?${qs}` : ""}`, signal);
  }

  githubPulls(
    sessionId: string,
    opts: { filter?: GitHubListFilter; q?: string; repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubPrListResponse> {
    const q = new URLSearchParams();
    if (opts.filter) q.set("filter", opts.filter);
    if (opts.q) q.set("q", opts.q);
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubPrListResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/github/pulls${qs ? `?${qs}` : ""}`, signal);
  }

  githubIssues(
    sessionId: string,
    opts: { filter?: GitHubListFilter; q?: string; repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubIssueListResponse> {
    const q = new URLSearchParams();
    if (opts.filter) q.set("filter", opts.filter);
    if (opts.q) q.set("q", opts.q);
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubIssueListResponse>(`/v1/project-sessions/${encodeURIComponent(sessionId)}/github/issues${qs ? `?${qs}` : ""}`, signal);
  }

  githubPrDetail(
    sessionId: string,
    number: number,
    opts: { repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubPrDetail> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubPrDetail>(
      `/v1/project-sessions/${encodeURIComponent(sessionId)}/github/pulls/${number}${qs ? `?${qs}` : ""}`,
      signal,
    );
  }

  githubIssueDetail(
    sessionId: string,
    number: number,
    opts: { repo?: string | null; worktree?: string | null; refresh?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<GitHubIssueDetail> {
    const q = new URLSearchParams();
    if (opts.repo) q.set("repo", opts.repo);
    if (opts.worktree) q.set("worktree", opts.worktree);
    if (opts.refresh) q.set("refresh", "1");
    const qs = q.toString();
    return this.get<GitHubIssueDetail>(
      `/v1/project-sessions/${encodeURIComponent(sessionId)}/github/issues/${number}${qs ? `?${qs}` : ""}`,
      signal,
    );
  }

  /** Takes back a line of yours no Bot has read yet (ADR 0069): it comes back marked so. */
  withdrawMessage(id: string): Promise<Message> {
    return this.post<Message>(`/v1/messages/${encodeURIComponent(id)}/withdraw`, {});
  }

  /** Has the working Bot read a line of yours now, cutting short the step it is on (ADR 0069). */
  insertMessageNow(id: string): Promise<InsertMessageResponse> {
    return this.post<InsertMessageResponse>(`/v1/messages/${encodeURIComponent(id)}/insert`, {});
  }

  messageVersions(id: string): Promise<MessageVersionsResponse> {
    return this.get<MessageVersionsResponse>(`/v1/messages/${encodeURIComponent(id)}/versions`);
  }

  answerWorkQuestion(id: string, body: string): Promise<WorkAnswerResult> {
    return this.post<WorkAnswerResult>(`/v1/messages/${encodeURIComponent(id)}/work-answer`, { body });
  }

  // Integrated mail client (ADR 0125) -------------------------------------------------------
  mailPresets(): Promise<{ items: MailProviderPreset[] }> {
    return this.get<{ items: MailProviderPreset[] }>("/v1/mail/presets");
  }
  mailPreferences(): Promise<MailGlobalPreferences> {
    return this.get<MailGlobalPreferences>("/v1/mail/preferences");
  }
  patchMailPreferences(patch: Partial<MailGlobalPreferences>): Promise<MailGlobalPreferences> {
    return this.patch<MailGlobalPreferences>("/v1/mail/preferences", patch);
  }
  mailAccounts(): Promise<{ items: MailAccount[] }> {
    return this.get<{ items: MailAccount[] }>("/v1/mail/accounts");
  }
  createMailAccount(body: Record<string, unknown>): Promise<MailAccount> {
    return this.post<MailAccount>("/v1/mail/accounts", body);
  }
  patchMailAccount(id: string, body: Record<string, unknown>): Promise<MailAccount> {
    return this.patch<MailAccount>(`/v1/mail/accounts/${encodeURIComponent(id)}`, body);
  }
  deleteMailAccount(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/accounts/${encodeURIComponent(id)}`);
  }
  testMailAccount(id: string, credential?: string): Promise<{ ok: boolean; folderCount?: number; error?: string }> {
    return this.post(`/v1/mail/accounts/${encodeURIComponent(id)}/test`, credential ? { credential } : {});
  }
  syncMailAccount(id: string): Promise<{ started?: boolean; syncedFolders?: number; newMessages?: number }> {
    return this.post(`/v1/mail/accounts/${encodeURIComponent(id)}/sync`, {});
  }
  mailOAuthConfig(): Promise<MailOAuthConfigResponse> {
    return this.get<MailOAuthConfigResponse>("/v1/mail/oauth/config");
  }
  patchMailOAuthConfig(body: { provider?: "oauth_google"; client_id?: string | null; client_secret?: string | null }): Promise<MailOAuthConfigResponse> {
    return this.patch<MailOAuthConfigResponse>("/v1/mail/oauth/config", body);
  }
  startMailOAuth(body: { provider: "oauth_google" | "oauth_microsoft"; client_id?: string; client_secret?: string; login_hint?: string }): Promise<{ id: string; auth_url: string; status: string; expires_at: number }> {
    return this.post("/v1/mail/oauth/start", body);
  }
  mailOAuthStatus(id: string): Promise<{ id: string; status: "pending" | "completed" | "failed"; email: string | null; name?: string | null; error: string | null }> {
    return this.get(`/v1/mail/oauth/status/${encodeURIComponent(id)}`);
  }
  cancelMailOAuth(id: string): Promise<{ ok: boolean }> {
    return this.post(`/v1/mail/oauth/cancel/${encodeURIComponent(id)}`, {});
  }
  mailFolders(accountId?: string): Promise<{ items: MailFolder[] }> {
    const qs = accountId ? `?account_id=${encodeURIComponent(accountId)}` : "";
    return this.get(`/v1/mail/folders${qs}`);
  }
  createMailFolder(accountId: string, path: string): Promise<MailFolder> {
    return this.post("/v1/mail/folders", { account_id: accountId, path });
  }
  mailThreads(params: { view?: string; accountId?: string; folderId?: string; smartMailboxId?: string; flagColor?: MailFlagColor; unread?: boolean; flagged?: boolean; hasAttachment?: boolean; limit?: number; offset?: number } = {}): Promise<{ items: MailThreadSummary[] }> {
    const q = new URLSearchParams();
    if (params.view) q.set("view", params.view);
    if (params.accountId) q.set("account_id", params.accountId);
    if (params.folderId) q.set("folder_id", params.folderId);
    if (params.smartMailboxId) q.set("smart_mailbox_id", params.smartMailboxId);
    if (params.flagColor) q.set("flag_color", params.flagColor);
    if (params.unread) q.set("unread", "1");
    if (params.flagged) q.set("flagged", "1");
    if (params.hasAttachment) q.set("has_attachment", "1");
    if (params.limit) q.set("limit", String(params.limit));
    if (params.offset) q.set("offset", String(params.offset));
    const qs = q.toString();
    return this.get(`/v1/mail/threads${qs ? `?${qs}` : ""}`);
  }
  mailThread(threadId: string): Promise<{ thread_id: string; messages: MailMessageDetail[] }> {
    return this.get(`/v1/mail/threads/${encodeURIComponent(threadId)}`);
  }
  mailBatchOp(messageIds: string[], op: MailBatchOp): Promise<{ ok: boolean; count: number }> {
    return this.post("/v1/mail/messages/batch", { message_ids: messageIds, op });
  }
  mailMarkAllRead(scope: {
    view?: string;
    accountId?: string;
    folderId?: string;
    smartMailboxId?: string;
    flagColor?: MailFlagColor;
  }): Promise<{ ok: boolean; count: number }> {
    const body: Record<string, unknown> = {};
    if (scope.view) body.view = scope.view;
    if (scope.accountId) body.account_id = scope.accountId;
    if (scope.folderId) body.folder_id = scope.folderId;
    if (scope.smartMailboxId) body.smart_mailbox_id = scope.smartMailboxId;
    if (scope.flagColor) body.flag_color = scope.flagColor;
    return this.post("/v1/mail/messages/mark-all-read", body);
  }
  mailLoadRemoteImages(messageId: string): Promise<{ html: string | null; loadedCount: number }> {
    return this.post(`/v1/mail/messages/${encodeURIComponent(messageId)}/load-remote-images`, {});
  }
  mailFetchMessageBody(messageId: string): Promise<MailMessageDetail> {
    return this.post<MailMessageDetail>(`/v1/mail/messages/${encodeURIComponent(messageId)}/fetch-body`, {});
  }
  rescheduleMailOutbox(id: string, scheduledAt: string): Promise<MailOutboxItem> {
    return this.post<MailOutboxItem>(`/v1/mail/outbox/${encodeURIComponent(id)}/reschedule`, { scheduled_at: scheduledAt });
  }
  renameMailFolder(id: string, path: string): Promise<MailFolder> {
    return this.patch<MailFolder>(`/v1/mail/folders/${encodeURIComponent(id)}`, { path });
  }
  deleteMailFolder(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/folders/${encodeURIComponent(id)}`);
  }
  mailGrants(accountId?: string): Promise<{ items: MailAgentGrant[] }> {
    const qs = accountId ? `?account_id=${encodeURIComponent(accountId)}` : "";
    return this.get<{ items: MailAgentGrant[] }>(`/v1/mail/grants${qs}`);
  }
  upsertMailAccountGrant(
    accountId: string,
    body: {
      surface: MailGrantSurface;
      can_read?: boolean;
      can_compose?: boolean;
      can_organize?: boolean;
      can_manage?: boolean;
      scope_mode?: MailGrantScopeMode;
      scope_ids?: string[];
      send_without_card?: boolean;
      send_allowlist?: string[];
      send_hourly_limit?: number;
      allow_ungated_agents?: boolean;
    },
  ): Promise<MailAgentGrant> {
    return this.request<MailAgentGrant>("PUT", `/v1/mail/accounts/${encodeURIComponent(accountId)}/grants`, body);
  }
  mailActionRequests(params?: { status?: MailActionRequestStatus; accountId?: string }): Promise<{ items: MailActionRequest[] }> {
    const q = new URLSearchParams();
    if (params?.status) q.set("status", params.status);
    if (params?.accountId) q.set("account_id", params.accountId);
    const qs = q.toString();
    return this.get<{ items: MailActionRequest[] }>(`/v1/mail/action-requests${qs ? `?${qs}` : ""}`);
  }
  approveMailActionRequest(id: string, contentSha256?: string): Promise<{ request: MailActionRequest; result: Record<string, unknown> }> {
    return this.post(`/v1/mail/action-requests/${encodeURIComponent(id)}/approve`, contentSha256 ? { content_sha256: contentSha256 } : {});
  }
  rejectMailActionRequest(id: string): Promise<MailActionRequest> {
    return this.post(`/v1/mail/action-requests/${encodeURIComponent(id)}/reject`, {});
  }
  mailSearch(q: string, accountId?: string): Promise<{ items: MailThreadSummary[] }> {
    const p = new URLSearchParams({ q });
    if (accountId) p.set("account_id", accountId);
    return this.get(`/v1/mail/search?${p.toString()}`);
  }
  mailContacts(q = ""): Promise<{ items: MailAddress[] }> {
    return this.get(`/v1/mail/contacts?q=${encodeURIComponent(q)}`);
  }
  mailOutbox(accountId?: string, states?: string[]): Promise<{ items: MailOutboxItem[] }> {
    const p = new URLSearchParams();
    if (accountId) p.set("account_id", accountId);
    if (states?.length) p.set("states", states.join(","));
    const qs = p.toString();
    return this.get(`/v1/mail/outbox${qs ? `?${qs}` : ""}`);
  }
  createMailDraft(body: Record<string, unknown>): Promise<MailOutboxItem> {
    return this.post("/v1/mail/drafts", body);
  }
  getMailDraft(id: string): Promise<MailOutboxItem> {
    return this.get(`/v1/mail/drafts/${encodeURIComponent(id)}`);
  }
  patchMailDraft(id: string, body: Record<string, unknown>): Promise<MailOutboxItem> {
    return this.patch(`/v1/mail/drafts/${encodeURIComponent(id)}`, body);
  }
  deleteMailDraft(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/drafts/${encodeURIComponent(id)}`);
  }
  sendMailDraft(id: string, opts: { scheduled_at?: string | null; skip_undo?: boolean } = {}): Promise<MailOutboxItem> {
    return this.post(`/v1/mail/drafts/${encodeURIComponent(id)}/send`, opts);
  }
  undoMailSend(id: string): Promise<MailOutboxItem> {
    return this.post(`/v1/mail/outbox/${encodeURIComponent(id)}/undo`, {});
  }
  retryMailOutbox(id: string): Promise<MailOutboxItem> {
    return this.post(`/v1/mail/outbox/${encodeURIComponent(id)}/retry`, {});
  }
  mailRules(): Promise<{ items: MailRule[] }> {
    return this.get("/v1/mail/rules");
  }
  saveMailRule(body: Record<string, unknown>): Promise<MailRule> {
    return this.post("/v1/mail/rules", body);
  }
  deleteMailRule(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/rules/${encodeURIComponent(id)}`);
  }
  mailSmartMailboxes(): Promise<{ items: MailSmartMailbox[] }> {
    return this.get("/v1/mail/smart-mailboxes");
  }
  saveMailSmartMailbox(body: Record<string, unknown>): Promise<MailSmartMailbox> {
    return this.post("/v1/mail/smart-mailboxes", body);
  }
  deleteMailSmartMailbox(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/smart-mailboxes/${encodeURIComponent(id)}`);
  }
  mailVips(): Promise<{ items: MailVip[] }> {
    return this.get("/v1/mail/vips");
  }
  addMailVip(email: string, name = ""): Promise<MailVip> {
    return this.post("/v1/mail/vips", { email, name });
  }
  deleteMailVip(idOrEmail: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/vips/${encodeURIComponent(idOrEmail)}`);
  }
  mailSignatures(): Promise<{ items: MailSignature[] }> {
    return this.get("/v1/mail/signatures");
  }
  saveMailSignature(body: Record<string, unknown>): Promise<MailSignature> {
    return this.post("/v1/mail/signatures", body);
  }
  deleteMailSignature(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/signatures/${encodeURIComponent(id)}`);
  }
  mailReminders(): Promise<{ items: MailReminder[] }> {
    return this.get("/v1/mail/reminders");
  }
  createMailReminder(body: Record<string, unknown>): Promise<MailReminder> {
    return this.post("/v1/mail/reminders", body);
  }
  updateMailReminder(id: string, body: { status: MailReminder["status"]; remind_at?: string }): Promise<MailReminder> {
    return this.patch(`/v1/mail/reminders/${encodeURIComponent(id)}`, body);
  }
  mailBlockedSenders(): Promise<{ items: MailBlockedSender[] }> {
    return this.get("/v1/mail/blocked-senders");
  }
  addMailBlockedSender(pattern: string, action: "junk" | "trash" = "junk"): Promise<MailBlockedSender> {
    return this.post("/v1/mail/blocked-senders", { pattern, action });
  }
  deleteMailBlockedSender(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/blocked-senders/${encodeURIComponent(id)}`);
  }
  addMailTrustedImageSender(pattern: string): Promise<{ ok: boolean }> {
    return this.post("/v1/mail/trusted-image-senders", { pattern });
  }
  mailSmimeCerts(): Promise<{ items: MailSmimeCert[] }> {
    return this.get("/v1/mail/smime/certs");
  }
  importMailSmimeCert(body: { kind: "identity" | "peer"; data_base64?: string; file_path?: string; passphrase?: string; email?: string }): Promise<MailSmimeCert> {
    return this.post("/v1/mail/smime/certs", body);
  }
  setMailSmimeCertTrusted(id: string, trusted: boolean): Promise<MailSmimeCert> {
    return this.patch(`/v1/mail/smime/certs/${encodeURIComponent(id)}/trust`, { trusted });
  }
  deleteMailSmimeCert(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v1/mail/smime/certs/${encodeURIComponent(id)}`);
  }
  checkMailSmimeRecipients(emails: string[]): Promise<{ ready: boolean; missing: string[] }> {
    return this.post("/v1/mail/smime/check-recipients", { emails });
  }
  importMailFile(body: { account_id: string; folder_id?: string; format: "eml" | "mbox"; file_path: string }): Promise<{ imported: number }> {
    return this.post("/v1/mail/import", body);
  }
}
