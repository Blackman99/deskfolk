import { expect, test } from "bun:test";
import { ANNOTATION_REMOTE_CROP_BASE64_MAX, CLIENT_ONLY_CONTROL_OFFERS, CONTROL_OFFERS } from "@real-bot/protocol";
import { canonicalBytes, MAX_LOGICAL_MESSAGE, type RemoteRequest } from "@real-bot/remote";
import { HttpError } from "../errors";
import { boundDiffResponseBytes } from "../git/diff";
import { validateBusiness } from "./routes";

const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const anchor = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, natural_width: 1000, natural_height: 500 };
const crop = (length: number) => ({ mime: "image/jpeg", base64: "A".repeat(length) });
const create = (length: number): RemoteRequest => ({
  v: 1, id, method: "POST", path: "/v1/annotations",
  body: { target_message_id: id, relpath: "shot.png", anchor_kind: "image_region", anchor, content_sha256: "a".repeat(64), body: "b", crop: crop(length) },
});
const edit = (length: number): RemoteRequest => ({
  v: 1, id, method: "PATCH", path: `/v1/annotations/${id}`, body: { anchor, crop: crop(length), if_revision: "2026-09-24T08:30:00.000Z" },
});

test("a remote crop is admitted only as long as a request carrying it can arrive in one logical message", () => {
  expect(ANNOTATION_REMOTE_CROP_BASE64_MAX).toBeLessThan(MAX_LOGICAL_MESSAGE);
  for (const request of [create, edit]) {
    // The largest crop the whitelist admits still fits, with the request around it, in 1 MiB.
    expect(canonicalBytes(request(ANNOTATION_REMOTE_CROP_BASE64_MAX)).length).toBeLessThanOrEqual(MAX_LOGICAL_MESSAGE);
    expect(() => validateBusiness(request(ANNOTATION_REMOTE_CROP_BASE64_MAX))).not.toThrow();
    // Past it — and the 1.4M characters once allowed, which no device can deliver — is refused before any effect.
    for (const length of [ANNOTATION_REMOTE_CROP_BASE64_MAX + 4, MAX_LOGICAL_MESSAGE, 1_400_000]) {
      let refused: unknown = null;
      try {
        validateBusiness(request(length));
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(HttpError);
      expect((refused as HttpError).status).toBe(422);
      expect((refused as HttpError).code).toBe("invalid_args");
    }
  }
});

test("plans and tickets: reads are whitelisted, a spec edit carries the whole spec, a ticket edit only its fields", () => {
  const ok = (request: RemoteRequest) => expect(() => validateBusiness(request)).not.toThrow();
  const bad = (request: RemoteRequest) => expect(() => validateBusiness(request)).toThrow();
  const spec = { kind: "周报", goal: "写一份周报", acceptance: ["交到 report.md"], rules: [], process: [], progress: { done: [], open: [], blocked: [] }, status: "active" };
  for (const path of [`/v1/tasks/${id}`, `/v1/tasks/${id}/tickets`, `/v1/tasks/${id}/spec-revisions`, `/v1/tasks/${id}/trace`]) {
    ok({ v: 1, id, method: "GET", path });
  }
  bad({ v: 1, id, method: "GET", path: `/v1/tasks/${id}/tickets`, query: { unknown: "1" } });
  // The command card under a finished turn's reply reads its turn's commands, and takes nothing else.
  ok({ v: 1, id, method: "GET", path: `/v1/turns/${id}/commands` });
  bad({ v: 1, id, method: "GET", path: `/v1/turns/${id}/commands`, query: { limit: "5" } });

  const specEdit = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "PATCH", path: `/v1/tasks/${id}/spec`, body });
  ok(specEdit({ spec, if_revision: 3 }));
  ok(specEdit({ spec: { goal: "只有目标" } }));
  bad(specEdit({ spec: { kind: "周报" } }));
  bad(specEdit({ spec: { ...spec, status: "later" } }));
  bad(specEdit({ spec: { ...spec, owner: "me" } }));
  bad(specEdit({ spec: { ...spec, progress: { done: [] } } }));
  bad(specEdit({ spec, if_revision: "3" }));
  bad(specEdit({ spec, note: "x" }));
  bad(specEdit({ spec: "写一份周报" }));
  bad(specEdit({ if_revision: 3 }));

  // Your new name for a job, from the phone too: the name and nothing else.
  const rename = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "PATCH", path: `/v1/tasks/${id}`, body });
  ok(rename({ title: "一拳超人" }));
  bad(rename({ title: "   " }));
  bad(rename({ title: 3 }));
  bad(rename({ title: "一拳超人", goal: "x" }));
  bad(rename({}));
  // Or what size it is (ADR 0060): one of the two at a time.
  ok(rename({ scale: "single" }));
  ok(rename({ scale: "large" }));
  bad(rename({ scale: "huge" }));
  bad(rename({ title: "一拳超人", scale: "single" }));

  const ticketEdit = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "PATCH", path: `/v1/tickets/${id}`, body });
  ok(ticketEdit({ status: "done", if_revision: 1 }));
  ok(ticketEdit({ title: "初稿", spec: "第一版", worker: null }));
  ok(ticketEdit({ worker: id }));
  bad(ticketEdit({ status: "later" }));
  bad(ticketEdit({ assignee: id }));
  bad(ticketEdit({ worker: "bob" }));
  // The tickets it waits for (ADR 0045): ids only, as a list.
  ok(ticketEdit({ depends_on: [id] }));
  ok(ticketEdit({ depends_on: [] }));
  bad(ticketEdit({ depends_on: id }));
  bad(ticketEdit({ depends_on: ["shot 3"] }));
  bad(ticketEdit({ if_revision: 1 }));

  ok({ v: 1, id, method: "GET", path: "/v1/spend", query: { kind: "organize" } });
  bad({ v: 1, id, method: "GET", path: "/v1/spend", query: { kind: "organise" } });
  // A purpose split out of its kind is a line of its own (ADR 0042); a category's whole list fits.
  ok({ v: 1, id, method: "GET", path: "/v1/spend/summary", query: { kind: "composer_suggest,acceptance_check,scribe,vision" } });
  ok({ v: 1, id, method: "GET", path: "/v1/spend", query: { kind: "turn,judgement,route_pick,route_review,route_learn,composer_suggest,organize,acceptance_check,scribe,vision,reflect,reader" } });
  bad({ v: 1, id, method: "GET", path: "/v1/spend", query: { kind: "scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe,scribe" } });
});

test("acceptance checks: create needs item and kind, a patch needs more than just if_revision, run and delete take a bare or revisioned body", () => {
  const ok = (request: RemoteRequest) => expect(() => validateBusiness(request)).not.toThrow();
  const bad = (request: RemoteRequest) => expect(() => validateBusiness(request)).toThrow();

  const create = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "POST", path: `/v1/tasks/${id}/checks`, body });
  ok(create({ item: "交到 report.md", kind: "exists", path: "report.md" }));
  ok(create({ item: "跑测试", kind: "command", command: "bun test", cwd: "work/x", expect_exit: 0, expect_stdout: "ok", timeout_sec: 60 }));
  ok(create({ item: "x", kind: "matches", path: "a.md", pattern: "^ok$", negate: true }));
  bad(create({ kind: "exists", path: "report.md" }));
  bad(create({ item: "交到 report.md" }));
  bad(create({ item: "x", kind: "verify" }));
  bad(create({ item: "x", kind: "exists", path: "report.md", extra: 1 }));
  bad(create({ item: "x", kind: "command", command: "bun test", timeout_sec: 1.5 }));
  bad(create({ item: "x", kind: "exists", ticket_id: "bob" }));

  const patch = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "PATCH", path: `/v1/checks/${id}`, body });
  ok(patch({ item: "换个说法", if_revision: "2026-09-24T08:30:00.000Z" }));
  ok(patch({ negate: true }));
  ok(patch({ ticket_id: null }));
  bad(patch({ if_revision: "2026-09-24T08:30:00.000Z" }));
  bad(patch({ kind: "verify" }));
  bad(patch({ if_revision: 3 }));

  const del = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "DELETE", path: `/v1/checks/${id}`, body });
  ok(del({}));
  ok(del({ if_revision: "2026-09-24T08:30:00.000Z" }));
  bad(del({ if_revision: 3 }));

  const run = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "POST", path: `/v1/tasks/${id}/checks/run`, body });
  ok(run({}));
  ok(run({ check_id: id }));
  bad(run({ check_id: "bob" }));
});

test("an answer to a question: choices by label and text of your own, nothing else", () => {
  const answer = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "POST", path: `/v1/messages/${id}/answer`, body });
  expect(() => validateBusiness(answer({ selected: ["A", "B"], custom: "and why" }))).not.toThrow();
  expect(() => validateBusiness(answer({ custom: null, selected: [] }))).not.toThrow();
  expect(() => validateBusiness(answer({ selected: "A" }))).toThrow();
  expect(() => validateBusiness(answer({ selected: [1] }))).toThrow();
  expect(() => validateBusiness(answer({ custom: "x", body: "x" }))).toThrow();
});

test("a posted message may point at workspace paths, as a list of non-empty strings", () => {
  const post = (body: Record<string, unknown>): RemoteRequest => ({ v: 1, id, method: "POST", path: `/v1/sessions/${id}/messages`, body });
  expect(() => validateBusiness(post({ body: "", paths: ["docs/brief.md", "shots"] }))).not.toThrow();
  expect(() => validateBusiness(post({ body: "", paths: [] }))).not.toThrow();
  expect(() => validateBusiness(post({ body: "", paths: "docs/brief.md" }))).toThrow();
  expect(() => validateBusiness(post({ body: "", paths: [""] }))).toThrow();
  expect(() => validateBusiness(post({ body: "", paths: ["x".repeat(4097)] }))).toThrow();
});

test("a phone can read capabilities: bare GET is whitelisted, a query is not", () => {
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/capabilities" })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/capabilities", query: { engine_level: "1" } })).toThrow();
});

test("a phone cannot raise the engine level past an older installed app, nor take that back: it is the Mac's own", () => {
  expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/capabilities/raise", body: { accept_older_app: true } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "DELETE", path: "/v1/capabilities/raise" })).toThrow();
});

test("a phone can list, make and lift holds, with nothing past their fields", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => validateBusiness({ v: 1, id, ...request });
  expect(() => ok({ method: "GET", path: "/v1/holds" })).not.toThrow();
  expect(() => ok({ method: "GET", path: "/v1/holds", query: { status: "all" } })).not.toThrow();
  expect(() => ok({ method: "GET", path: "/v1/holds", query: { status: "lifted" } })).toThrow();
  expect(() => ok({ method: "GET", path: `/v1/holds/${id}` })).not.toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "global", scope_id: null } })).not.toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "bot_plan", scope_id: `${id}:${id}`, lift_on_next_user_message: true } })).not.toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "plan", scope_id: id, action: "cancel", cascade: false } })).not.toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope_id: id } })).toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "everyone", scope_id: id } })).toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "bot", scope_id: "not-an-id" } })).toThrow();
  // Where a stop came from is the app's to record, never the caller's to claim.
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "bot", scope_id: id, source: "legacy" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/holds/${id}/lift`, body: {} })).not.toThrow();
  expect(() => ok({ method: "POST", path: `/v1/holds/${id}/lift`, body: { by: "organizer" } })).toThrow();
  // The phone's stop menu names the conversation it was in, for the receipt.
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "global", session_id: id } })).not.toThrow();
  expect(() => ok({ method: "POST", path: "/v1/holds", body: { scope: "global", session_id: "here" } })).toThrow();
});

test("a phone can press a button on a line about your stops, one it names, nothing else", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => validateBusiness({ v: 1, id, ...request });
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "undo" } })).not.toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "only_plan", task_id: id } })).not.toThrow();
  // A restart notice's 继续 and 先放着 (ADR 0041).
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "resume" } })).not.toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "leave" } })).not.toThrow();
  // The app's line about checks from your words (ADR 0040 P3).
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "remove_check" } })).not.toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "confirm_check" } })).not.toThrow();
  // 改 is the messenger's own: it fills your composer and is never sent.
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "edit_check" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/checks/${id}/confirm`, body: {} })).not.toThrow();
  expect(() => ok({ method: "POST", path: `/v1/checks/${id}/confirm`, body: { measure: { dimension: "duration", min: 1, max: 2 } } })).toThrow();
  // The app's lines about the requirements ledger (ADR 0040 P3); 逐条看 opens the board and is never sent.
  for (const action of ["confirm_requirements", "make_standing", "keep_project"]) {
    expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action } })).not.toThrow();
  }
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "review_requirements" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: {} })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "lift_everything" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "stop_plan", task_id: "EP01" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/messages/${id}/control`, body: { action: "stop", source: "user_text" } })).toThrow();
});

test("a phone can press every button an app's line offers, the messenger's own two aside", () => {
  // 放行 and 退回 on a hand-over, a ceiling's choices, a complaint's, a lesson's, a Bot's default
  // model: the list here was written out once and fell behind, so every card added after it was
  // refused from the phone.
  const ok = (body: Record<string, unknown>) => validateBusiness({ v: 1, id, method: "POST", path: `/v1/messages/${id}/control`, body });
  for (const action of ["approve", "reject", "confirm_item", "remove_item", "another_way", "another_plan", "relax", "accept", "ignore", "rework", "dismiss", "confirm", "decline"]) {
    expect(() => ok({ action })).not.toThrow();
  }
  for (const action of CONTROL_OFFERS.filter((offer) => !CLIENT_ONLY_CONTROL_OFFERS.includes(offer))) {
    expect(() => ok({ action })).not.toThrow();
  }
  for (const action of CLIENT_ONLY_CONTROL_OFFERS) expect(() => ok({ action })).toThrow();
  // 退回 with what you want changed; the daemon refuses it on any other press.
  expect(() => ok({ action: "reject", note: "第三句太长，改到 8 个字以内" })).not.toThrow();
  expect(() => ok({ action: "reject", note: "长".repeat(2001) })).toThrow();
  expect(() => ok({ action: "reject", note: 3 })).toThrow();
});

test("a phone can confirm new-plan undo or quoted-message merge without forging action provenance", () => {
  const ok = (body: Record<string, unknown>) => validateBusiness({ v: 1, id, method: "POST", path: `/v1/messages/${id}/control`, body });
  expect(() => ok({ action: "undo_plan" })).not.toThrow();
  expect(() => ok({ action: "merge_plan", task_id: id })).not.toThrow();
  expect(() => ok({ action: "merge_plan", task_id: "EP01" })).toThrow();
  expect(() => ok({ action: "undo_plan", user_action_id: id })).toThrow();
});

test("a phone can act on an entry of the requirements ledger from the board, naming the plan", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => validateBusiness({ v: 1, id, ...request });
  for (const action of ["confirm", "reject", "waive", "not_here", "here_again", "whole_project", "keep"]) {
    expect(() => ok({ method: "POST", path: `/v1/requirements/${id}/action`, body: { action, task_id: id } })).not.toThrow();
  }
  expect(() => ok({ method: "POST", path: `/v1/requirements/${id}/action`, body: { action: "confirm" } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/requirements/${id}/action`, body: { action: "purge", task_id: id } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/requirements/${id}/action`, body: { action: "waive", task_id: id, quote: "x" } })).toThrow();
});

test("a phone clearing or deleting a conversation may erase what you said there too, and say nothing else", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => validateBusiness({ v: 1, id, ...request });
  for (const [method, path] of [["POST", `/v1/sessions/${id}/clear`], ["DELETE", `/v1/sessions/${id}`], ["DELETE", `/v1/sessions/${id}/messages`]] as const) {
    expect(() => ok({ method, path, body: { if_revision: "r" } })).not.toThrow();
    expect(() => ok({ method, path, body: { if_revision: "r", erase_quotes: true } })).not.toThrow();
    expect(() => ok({ method, path, body: { erase_quotes: "yes" } })).toThrow();
    expect(() => ok({ method, path, body: { erase_messages: true } })).toThrow();
  }
  // Only conversations: a Bot or an endpoint takes no such field.
  expect(() => ok({ method: "DELETE", path: `/v1/bots/${id}`, body: { if_revision: "r", erase_quotes: true } })).toThrow();
  expect(() => ok({ method: "POST", path: `/v1/sessions/${id}/archive`, body: { if_revision: "r", erase_quotes: true } })).toThrow();
});

test("the organizer's own debug trail is never on the remote whitelist, task_id or not", () => {
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/debug/organizer-runs" })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/debug/organizer-runs", query: { task_id: id } })).toThrow();
});

test("a model entry may carry its output cap, measured speed and reasoning verdict, or null to clear one", () => {
  const save = (models: unknown[]): RemoteRequest => ({ v: 1, id, method: "POST", path: "/v1/providers", body: { name: "p", base_url: "https://x", models } });
  expect(() => validateBusiness(save([{ name: "grok", max_output: 32_768, stream_tps_p10: 42.5, reasoning_effective: false }]))).not.toThrow();
  expect(() => validateBusiness(save([{ name: "grok", max_output: null, stream_tps_p10: null, reasoning_effective: null }]))).not.toThrow();
  expect(() => validateBusiness(save([{ name: "gemini", input_image: true }, { name: "grok", input_image: null }]))).not.toThrow();
  for (const bad of [{ max_output: 0 }, { max_output: 1.5 }, { max_output: "32k" }, { stream_tps_p10: -1 }, { reasoning_effective: "yes" }, { input_image: "yes" }]) {
    expect(() => validateBusiness(save([{ name: "grok", ...bad }]))).toThrow();
  }
});

test("quality events, the report and lessons are readable remotely; a lesson can be retired and a turn marked", () => {
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/quality/events", query: { category: "model", limit: "50" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/quality/events", query: { category: "blame" } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/quality/report", query: { days: "7" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/lessons" })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/lessons/${id}`, body: { status: "retired" } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/lessons/${id}`, body: { status: "candidate" } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "POST", path: `/v1/turns/${id}/mark-model` })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "DELETE", path: `/v1/turns/${id}/mark-model` })).not.toThrow();
});

test("project skills are listed, shared, turned off and unshared remotely; nothing else rides along", () => {
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/shared-skills" })).not.toThrow();
  // The snapshot lists skills without bodies; the phone's editor reads one skill's body by id.
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: `/v1/skills/${id}` })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "GET", path: `/v1/skills/not-an-id` })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "POST", path: `/v1/skills/${id}/share` })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/shared-skills/${id}`, body: { enabled: false } })).not.toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/shared-skills/${id}`, body: { enabled: false, body: "x" } })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "PATCH", path: `/v1/shared-skills/${id}`, body: {} })).toThrow();
  expect(() => validateBusiness({ v: 1, id, method: "DELETE", path: `/v1/shared-skills/${id}` })).not.toThrow();
});

test("a ticket's model is set or cleared remotely, and nothing else rides in it", () => {
  const patch = (body: unknown) => ({ v: 1 as const, id, method: "PATCH" as const, path: `/v1/tickets/${id}`, body: body as Record<string, unknown> });
  expect(() => validateBusiness(patch({ model_override: { provider_id: id, model: "gemini" } }))).not.toThrow();
  expect(() => validateBusiness(patch({ model_override: null }))).not.toThrow();
  expect(() => validateBusiness(patch({ model_override: { provider_id: id } }))).toThrow();
  expect(() => validateBusiness(patch({ model_override: { provider_id: id, model: "m", thinking: "high" } }))).toThrow();
});

test("the model ladder is read and set remotely as a list of rungs, nothing more", () => {
  const put = (body: unknown) => ({ v: 1 as const, id, method: "PUT" as const, path: "/v1/model-ladder", body: body as Record<string, unknown> });
  expect(() => validateBusiness({ v: 1 as const, id, method: "GET" as const, path: "/v1/model-ladder" })).not.toThrow();
  expect(() => validateBusiness(put({ items: [{ provider_id: id, model: "gemini" }] }))).not.toThrow();
  expect(() => validateBusiness(put({ items: [] }))).not.toThrow();
  expect(() => validateBusiness(put({}))).toThrow();
  expect(() => validateBusiness(put({ items: [{ provider_id: id }] }))).toThrow();
  expect(() => validateBusiness(put({ items: [{ provider_id: id, model: "m", thinking: "high" }] }))).toThrow();
});

test("built-in prompts (ADR 0064): read, edit, reset, keep-mine and taking a change back are whitelisted, nothing looser", () => {
  const ok = (request: RemoteRequest) => expect(() => validateBusiness(request)).not.toThrow();
  const refused = (request: RemoteRequest) => {
    let error: unknown = null;
    try {
      validateBusiness(request);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(HttpError);
  };
  ok({ v: 1, id, method: "GET", path: "/v1/prompts" });
  ok({ v: 1, id, method: "GET", path: "/v1/prompts/turn.system/en" });
  ok({ v: 1, id, method: "GET", path: "/v1/prompts/call.read_user_line/zh" });
  ok({ v: 1, id, method: "GET", path: "/v1/prompt-revisions", query: { approval_id: id } });
  ok({ v: 1, id, method: "PUT", path: "/v1/prompts/tool.send_message/zh", body: { text: "发消息。", if_revision: null, edit_session: "s" } });
  ok({ v: 1, id, method: "POST", path: "/v1/prompts/turn.memory/en/reset", body: { if_revision: id } });
  ok({ v: 1, id, method: "POST", path: "/v1/prompts/turn.memory/en/keep-mine", body: { if_revision: id } });
  ok({ v: 1, id, method: "POST", path: `/v1/prompt-revisions/${id}/undo`, body: {} });
  ok({ v: 1, id, method: "POST", path: `/v1/prompt-revisions/${id}/restore`, body: {} });
  refused({ v: 1, id, method: "GET", path: "/v1/prompts/Turn.System/en" });
  refused({ v: 1, id, method: "GET", path: "/v1/prompts/turn.system/fr" });
  refused({ v: 1, id, method: "GET", path: "/v1/prompts/../settings/en" });
  refused({ v: 1, id, method: "PUT", path: "/v1/prompts/turn.system/en", body: { text: "x" } });
  refused({ v: 1, id, method: "PUT", path: "/v1/prompts/turn.system/en", body: { text: "x", if_revision: null, actor: "bot" } });
  refused({ v: 1, id, method: "POST", path: "/v1/prompt-revisions/not-an-id/undo", body: {} });
  refused({ v: 1, id, method: "GET", path: "/v1/prompt-revisions" });
});

test("the phone saves the model that reads lines as an endpoint's, or as a Claude model on an account", () => {
  const patch = (reader_model: unknown): RemoteRequest => ({ v: 1, id, method: "PATCH", path: "/v1/settings", body: { reader_model } });
  for (const good of [null, { provider_id: id, model: "m" }, { runner: "claude_code", model: "haiku", config_dir: null }, { runner: "claude_code", model: "haiku", config_dir: "/opt/claude-b" }]) {
    expect(() => validateBusiness(patch(good))).not.toThrow();
  }
  for (const bad of [{ runner: "claude_code" }, { runner: "other", model: "haiku", config_dir: null }, { runner: "claude_code", model: "haiku", config_dir: 3 },
    { provider_id: id, model: "m", runner: "claude_code" }, { model: "m" }]) {
    expect(() => validateBusiness(patch(bad))).toThrow();
  }
});

test("the phone saves the model that organizes as an endpoint's, or null", () => {
  const patch = (organizer_model: unknown): RemoteRequest => ({ v: 1, id, method: "PATCH", path: "/v1/settings", body: { organizer_model } });
  for (const good of [null, { provider_id: id, model: "m" }]) {
    expect(() => validateBusiness(patch(good))).not.toThrow();
  }
  for (const bad of [{ runner: "claude_code", model: "opus", config_dir: null }, { provider_id: id }, { model: "m" }, "m", { provider_id: id, model: "m", extra: 1 }]) {
    expect(() => validateBusiness(patch(bad))).toThrow();
  }
});

test("the phone saves any built-in call's model (ADR 0077) as an endpoint's, a Claude model on an account, or null", () => {
  const patch = (builtin_models: unknown): RemoteRequest => ({ v: 1, id, method: "PATCH", path: "/v1/settings", body: { builtin_models } });
  for (const good of [{}, { scribe: null }, { judge: { provider_id: id, model: "m" } }, { compaction: { runner: "claude_code", model: "opus", config_dir: "/opt/claude-b" } },
    { reader: null, organizer: null, scribe: null, judge: null, composer: null, judgement: null, reflection: null, retrospective: null, compaction: null }]) {
    expect(() => validateBusiness(patch(good))).not.toThrow();
  }
  for (const bad of [null, [], "m", { route_pick: null }, { scribe: { model: "m" } }, { judge: { runner: "claude_code" } }, { organizer: { provider_id: id, model: "m", extra: 1 } }]) {
    expect(() => validateBusiness(patch(bad))).toThrow();
  }
});

test("engines from the phone: read, change, reset, make, rename and remove one, and choose a conversation's", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).not.toThrow();
  const bad = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).toThrow();
  ok({ method: "GET", path: "/v1/playbooks" });
  for (const engine of ["general", "video", "coding", id]) {
    ok({ method: "GET", path: `/v1/playbooks/${engine}` });
    ok({ method: "GET", path: `/v1/playbooks/${engine}/revisions` });
    ok({ method: "PUT", path: `/v1/playbooks/${engine}`, body: { diff: { v: 1, steps: { scribe: { on: false } } }, if_revision: null } });
    ok({ method: "POST", path: `/v1/playbooks/${engine}/reset`, body: { step: "scribe", if_revision: null } });
    ok({ method: "POST", path: `/v1/playbooks/${engine}/undo`, body: { if_revision: null } });
    ok({ method: "POST", path: `/v1/playbooks/${engine}/undo`, body: {} });
  }
  bad({ method: "POST", path: "/v1/playbooks/video/undo", body: { extra: 1 } });
  bad({ method: "GET", path: "/v1/playbooks/anything" });
  bad({ method: "PUT", path: "/v1/playbooks/video", body: { diff: [] } });
  ok({ method: "POST", path: "/v1/playbooks", body: { from: "video", name: "MV 专用" } });
  ok({ method: "PATCH", path: `/v1/playbooks/${id}`, body: { name: "MV", if_revision: "r1" } });
  ok({ method: "DELETE", path: `/v1/playbooks/${id}` });
  ok({ method: "PUT", path: `/v1/sessions/${id}/playbook`, body: { playbook_id: "video" } });
  ok({ method: "PUT", path: `/v1/sessions/${id}/playbook`, body: { playbook_id: null } });
  bad({ method: "PUT", path: `/v1/sessions/${id}/playbook`, body: {} });
  ok({ method: "POST", path: "/v1/bots", body: { name: "导演", duties: "出片", boundaries: "x", playbook_id: "video" } });
  ok({ method: "POST", path: "/v1/sessions", body: { name: "视频制作", members: [id], playbook_id: "video" } });
  ok({ method: "PATCH", path: "/v1/settings", body: { default_playbook: "coding" } });
});

test("project session Git & GitHub read-only routes are whitelisted with strict bounds, and legacy /git/worktrees stays closed", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).not.toThrow();
  const bad = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).toThrow();

  const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  // All 10 client routes match api-base.ts shapes.
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git`, query: { repo: "packages/app", worktree: "/Users/me/proj", quick: "1", other: "1" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git/tree`, query: { refresh: "1" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git/changes`, query: { base: "merge-base", scope: "dir", repo: ".", worktree: "/Users/me/proj" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { path: "src/app.ts", base: "working", commit: sha, max_bytes: "204800" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git/log`, query: { scope: "all", limit: "60", skip: "0", repo: "." } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/git/commits/${sha}`, query: { repo: ".", worktree: "/Users/me/proj" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github`, query: { refresh: "1" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/related`, query: { repo: "." } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/pulls`, query: { filter: "review_requested", q: "mobile", refresh: "1" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/issues`, query: { filter: "open", q: "bug" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/pulls/42`, query: { repo: "." } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/issues/7`, query: { worktree: "/Users/me/proj" } });
  ok({ method: "GET", path: `/v1/project-sessions/${id}/github/image`, query: { url: "https://github.com/user-attachments/assets/57c7f0ca-03fb-43f2-8883-93192c8e13a0" } });

  // Rejected shapes: legacy worktrees route, missing required path, unknown keys, out-of-range bounds, mutations.
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/worktrees` });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { base: "working" } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { path: "src/app.ts", max_bytes: "1024" } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { path: "src/app.ts", max_bytes: "900000" } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { path: "src/app.ts", extra: "1" } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/diff`, query: { path: "a".repeat(4097) } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/log`, query: { limit: "501" } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/git/commits/not-a-sha` });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/github/pulls`, query: { q: "x".repeat(257) } });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/github/pulls/0` });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/github/image` });
  bad({ method: "GET", path: `/v1/project-sessions/${id}/github/image`, query: { url: `https://github.com/${"a".repeat(4096)}` } });
  bad({ method: "POST", path: `/v1/project-sessions/${id}/git`, body: {} });

  // Bounded diff responses always fit inside one Noise logical message (MAX_LOGICAL_MESSAGE).
  const worst = boundDiffResponseBytes({
    path: "src/big.ts",
    base: "working",
    commit: null,
    patch: `+${"中文\\\"\\\\".repeat(100)}\n`.repeat(1500),
    binary: false,
    truncated: false,
    untracked: false,
    bytes: 1_500_000,
    reason: null,
  });
  expect(canonicalBytes({ v: 1, id, ok: true, status: 200, body: worst }).length).toBeLessThanOrEqual(MAX_LOGICAL_MESSAGE);
});

test("filedrop message filter query params are whitelisted and bounded", () => {
  const ok = (query?: Record<string, string>) =>
    expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/sessions/filedrop/messages", query })).not.toThrow();
  const bad = (query: Record<string, string>) =>
    expect(() => validateBusiness({ v: 1, id, method: "GET", path: "/v1/sessions/filedrop/messages", query })).toThrow();

  ok();
  ok({ category: "image", q: "report", origin: "desktop", limit: "50" });
  ok({ category: "link", origin: "remote" });
  ok({ category: "all", q: "" });
  bad({ category: "video" });
  bad({ q: "x".repeat(201) });
  bad({ origin: "" });
  bad({ origin: "x".repeat(129) });
  bad({ unknown: "1" });
});

test("live_page_html_enabled cannot be toggled over remote access (ADR 0120)", () => {
  expect(() =>
    validateBusiness({
      v: 1,
      id,
      method: "PATCH",
      path: "/v1/settings",
      body: { live_page_html_enabled: true },
    }),
  ).toThrow();
});

test("live page state updates are whitelisted remotely with strict bounds (ADR 0120)", () => {
  const ok = (body: Record<string, unknown>) =>
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/live-pages/state", body })).not.toThrow();
  const bad = (body: Record<string, unknown>) =>
    expect(() => validateBusiness({ v: 1, id, method: "POST", path: "/v1/live-pages/state", body })).toThrow();

  ok({ ids: [id], state: "open" });
  ok({ ids: [id], state: "closed" });
  ok({ ids: [id], state: "removed" });
  ok({ ids: Array.from({ length: 500 }, () => id), state: "removed" });
  bad({ ids: [], state: "closed" });
  bad({ ids: Array.from({ length: 501 }, () => id), state: "removed" });
  bad({ ids: ["not-a-ulid"], state: "closed" });
  bad({ ids: [id], state: "archived" });
  bad({ ids: [id] });
  bad({ state: "closed" });
  bad({ ids: [id], state: "closed", extra: 1 });
});

test("integrated mail client routes are whitelisted over remote with strict bounds (ADR 0125)", () => {
  const ok = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).not.toThrow();
  const bad = (request: Omit<RemoteRequest, "v" | "id">) => expect(() => validateBusiness({ v: 1, id, ...request })).toThrow();

  // Presets & preferences
  ok({ method: "GET", path: "/v1/mail/presets" });
  ok({ method: "GET", path: "/v1/mail/preferences" });
  ok({ method: "PATCH", path: "/v1/mail/preferences", body: { block_remote_images: false, undo_send_seconds: 15 } });
  bad({ method: "PATCH", path: "/v1/mail/preferences", body: {} });
  bad({ method: "PATCH", path: "/v1/mail/preferences", body: { undo_send_seconds: 999 } });

  // Accounts & OAuth
  ok({ method: "GET", path: "/v1/mail/accounts" });
  ok({ method: "POST", path: "/v1/mail/accounts", body: { email: "me@example.com", label: "Work", provider_preset: "gmail", auth_kind: "password", credential: "app-pass" } });
  ok({ method: "PATCH", path: `/v1/mail/accounts/${id}`, body: { notify_mode: "vip", enabled: true } });
  ok({ method: "DELETE", path: `/v1/mail/accounts/${id}` });
  ok({ method: "POST", path: `/v1/mail/accounts/${id}/test`, body: {} });
  ok({ method: "POST", path: `/v1/mail/accounts/${id}/sync`, body: {} });
  ok({ method: "GET", path: "/v1/mail/oauth/config" });
  ok({ method: "PATCH", path: "/v1/mail/oauth/config", body: { provider: "oauth_google", client_id: "abc.apps.googleusercontent.com" } });
  bad({ method: "POST", path: "/v1/mail/accounts", body: { label: "missing email" } });
  bad({ method: "PATCH", path: `/v1/mail/accounts/${id}`, body: { notify_mode: "loud" } });

  // Folders, threads, messages, attachments, search
  ok({ method: "GET", path: "/v1/mail/folders", query: { account_id: id } });
  ok({ method: "POST", path: "/v1/mail/folders", body: { account_id: id, path: "Projects/2026" } });
  ok({ method: "PATCH", path: `/v1/mail/folders/${id}`, body: { path: "Projects/2027" } });
  ok({ method: "DELETE", path: `/v1/mail/folders/${id}` });
  ok({ method: "GET", path: "/v1/mail/threads", query: { view: "unified:inbox", unread: "1", flag_color: "blue", limit: "80", offset: "0" } });
  ok({ method: "GET", path: "/v1/mail/threads/thr_0123456789abcdef0123" });
  ok({ method: "GET", path: `/v1/mail/messages/${id}` });
  ok({ method: "GET", path: `/v1/mail/messages/${id}/export.eml` });
  ok({ method: "POST", path: `/v1/mail/messages/${id}/load-remote-images`, body: {} });
  ok({ method: "POST", path: `/v1/mail/messages/${id}/fetch-body`, body: {} });
  ok({ method: "POST", path: "/v1/mail/messages/batch", body: { message_ids: [id], op: { op: "set_flag", color: "orange" } } });
  ok({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: { view: "unified:inbox" } });
  ok({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: { view: "unified:inbox", account_id: id } });
  ok({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: { account_id: id, folder_id: id } });
  ok({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: { smart_mailbox_id: id } });
  ok({ method: "GET", path: `/v1/mail/attachments/${id}` });
  ok({ method: "GET", path: "/v1/mail/search", query: { q: "from:alice is:unread", limit: "50" } });
  ok({ method: "GET", path: "/v1/mail/contacts", query: { q: "alice" } });
  bad({ method: "GET", path: "/v1/mail/threads", query: { flag_color: "pink" } });
  bad({ method: "GET", path: "/v1/mail/threads/bad/path" });
  bad({ method: "POST", path: "/v1/mail/messages/batch", body: { message_ids: ["not-ulid"], op: { op: "archive" } } });
  bad({ method: "POST", path: "/v1/mail/messages/batch", body: { message_ids: [id], op: { op: "nuke" } } });
  bad({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: {} });
  bad({ method: "POST", path: "/v1/mail/messages/mark-all-read", body: { view: "unified:unknown" } });

  // Drafts & Outbox
  ok({ method: "GET", path: "/v1/mail/outbox", query: { states: "draft,scheduled" } });
  ok({ method: "POST", path: "/v1/mail/drafts", body: { account_id: id, to: [{ name: "Alice", address: "alice@example.com" }], subject: "Hi", text_body: "Hello" } });
  ok({ method: "GET", path: `/v1/mail/drafts/${id}` });
  ok({ method: "PATCH", path: `/v1/mail/drafts/${id}`, body: { subject: "Updated", smime_sign: true } });
  ok({ method: "DELETE", path: `/v1/mail/drafts/${id}` });
  ok({ method: "POST", path: `/v1/mail/drafts/${id}/send`, body: { scheduled_at: null } });
  ok({ method: "POST", path: `/v1/mail/outbox/${id}/undo`, body: {} });
  ok({ method: "POST", path: `/v1/mail/outbox/${id}/reschedule`, body: { scheduled_at: "2026-12-26T09:00:00Z" } });
  ok({ method: "POST", path: `/v1/mail/outbox/${id}/retry`, body: {} });
  bad({ method: "POST", path: "/v1/mail/drafts", body: { subject: "missing account" } });

  // Rules, Smart Mailboxes, VIPs, Signatures, Reminders, Blocked, Trusted Images, S/MIME, Import
  ok({ method: "POST", path: "/v1/mail/rules", body: { name: "Flag VIP", filter: { match: "all", conditions: [{ field: "from", op: "contains", value: "boss@" }] }, actions: [{ type: "set_flag", color: "red" }] } });
  ok({ method: "DELETE", path: `/v1/mail/rules/${id}` });
  ok({ method: "POST", path: "/v1/mail/smart-mailboxes", body: { name: "Unread", filter: { match: "all", conditions: [{ field: "is_unread", op: "is_true" }] } } });
  ok({ method: "DELETE", path: `/v1/mail/smart-mailboxes/${id}` });
  ok({ method: "GET", path: "/v1/mail/vips" });
  ok({ method: "POST", path: "/v1/mail/vips", body: { email: "vip@example.com", name: "VIP" } });
  ok({ method: "DELETE", path: "/v1/mail/vips/vip%40example.com" });
  ok({ method: "POST", path: "/v1/mail/reminders", body: { account_id: id, message_id: id, thread_id: "thr_abc123", subject: "Follow up", from_label: "Alice", remind_at: "2026-12-26T09:00:00Z" } });
  ok({ method: "PATCH", path: `/v1/mail/reminders/${id}`, body: { status: "done" } });
  ok({ method: "POST", path: "/v1/mail/blocked-senders", body: { pattern: "spam@example.com", action: "junk" } });
  ok({ method: "DELETE", path: `/v1/mail/blocked-senders/${id}` });
  ok({ method: "POST", path: "/v1/mail/trusted-image-senders", body: { pattern: "news@example.com" } });
  ok({ method: "DELETE", path: "/v1/mail/trusted-image-senders", body: { pattern: "news@example.com" } });
  ok({ method: "GET", path: "/v1/mail/smime/certs" });
  ok({ method: "POST", path: "/v1/mail/smime/certs", body: { kind: "peer", data_base64: "QUJDRA==" } });
  ok({ method: "PATCH", path: `/v1/mail/smime/certs/${id}/trust`, body: { trusted: true } });
  ok({ method: "POST", path: "/v1/mail/smime/check-recipients", body: { emails: ["alice@example.com"] } });
  ok({ method: "DELETE", path: `/v1/mail/smime/certs/${id}` });
  ok({ method: "POST", path: "/v1/mail/import", body: { account_id: id, format: "eml", file_path: "/tmp/msg.eml" } });
  bad({ method: "POST", path: "/v1/mail/rules", body: { name: "Bad", filter: { match: "all", conditions: [] }, actions: [{ type: "mark_read" }] } });
  bad({ method: "POST", path: "/v1/mail/smime/certs", body: { kind: "peer", data_base64: "A".repeat(600_000) } });
});
