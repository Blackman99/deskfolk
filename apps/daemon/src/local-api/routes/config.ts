import type { CreateRoutineRequest, PatchRoutineRequest } from "@real-bot/protocol";
import { displayAvatar } from "../../avatar-display";
import { HttpError } from "../../errors";
import { emptyResponse, jsonResponse, matchPath } from "../../http";
import { occurred, spendFilterFrom } from "../helpers";
import { skillSummary } from "../../store/skills";
import type { RouteCtx } from "../route-ctx";

/** Local API routes: approvals, MCP servers, skills, memories, routines, spend and search. */
export function configRoutes(ctx: RouteCtx): Response | Promise<Response> | null {
  const { url, publish, engine, input, store, method, path } = ctx;
  let params: ReturnType<typeof matchPath>;

  if (method === "GET" && path === "/v1/approvals") {
    return jsonResponse({ items: store.listApprovals(url.searchParams.get("status") ?? undefined) }, 200, null);
  }
  params = matchPath(path, "/v1/approvals/:id/resolve");
  if (params && method === "POST") {
    const body = (input.body) as { action?: string; api_key?: string };
    if (
      body.action !== "allow_once" &&
      body.action !== "allow_from_now" &&
      body.action !== "deny"
    ) {
      throw new HttpError(422, "invalid_args", "action must be allow_once, allow_from_now, or deny");
    }
    if (body.api_key !== undefined && typeof body.api_key !== "string") {
      throw new HttpError(422, "invalid_args", "api_key must be a string");
    }
    return jsonResponse(
      engine.resolveApproval(params.id!, body.action, body.api_key),
      200,
      null,
    );
  }

  if (method === "GET" && path === "/v1/mcp-servers") {
    return store.listMcpServersHydrated().then((items) => jsonResponse({ items }, 200, null));
  }
  if (method === "POST" && path === "/v1/mcp-servers") {
    const body = (input.body) as {
      name: string;
      transport?: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      headers?: Array<{ name: string; value: string }>;
      auth?: string;
      enabled?: boolean;
      usage_note?: string | null;
    };
    const server = store.createMcpServerSync(body);
    return jsonResponse(server, 201, null);
  }
  params = matchPath(path, "/v1/mcp-servers/:id");
  if (params && method === "PATCH") {
    const body = (input.body) as {
      name?: string;
      transport?: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      headers?: Array<{ name: string; value: string }>;
      auth?: string;
      enabled?: boolean;
      usage_note?: string | null;
    };
    const server = store.patchMcpServerSync(params.id!, body);
    return jsonResponse(server, 200, null);
  }
  if (params && method === "DELETE") {
    store.deleteMcpServerSync(params.id!);
    return emptyResponse(204, null);
  }

  if (method === "GET" && path === "/v1/skills") {
    return jsonResponse({ items: store.listSkills() }, 200, null);
  }
  if (method === "POST" && path === "/v1/skills") {
    const body = (input.body) as {
      bot_id: string;
      name: string;
      description: string;
      body: string;
      uses?: string[];
      enabled?: boolean;
    };
    const skill = store.createSkill(body);
    publish({ event: "skill.upsert", occurred_at: occurred(), ...skillSummary(skill) });
    return jsonResponse(skill, 201, null);
  }
  params = matchPath(path, "/v1/skills/:id");
  // The snapshot lists skills without their bodies; the editor asks for the one it opens.
  if (params && method === "GET") {
    return jsonResponse(store.getSkill(params.id!), 200, null);
  }
  if (params && method === "PATCH") {
    const body = (input.body) as {
      name?: string;
      description?: string;
      body?: string;
      uses?: string[];
      enabled?: boolean;
    };
    const skill = store.patchSkill(params.id!, body);
    publish({ event: "skill.upsert", occurred_at: occurred(), ...skillSummary(skill) });
    return jsonResponse(skill, 200, null);
  }
  if (params && method === "DELETE") {
    store.deleteSkill(params.id!);
    publish({ event: "skill.removed", occurred_at: occurred(), id: params.id! });
    return emptyResponse(204, null);
  }

  // Memories have no POST: the Bot writes them, you correct them.
  if (method === "GET" && path === "/v1/memories") {
    return jsonResponse({ items: store.listMemories() }, 200, null);
  }
  params = matchPath(path, "/v1/memories/:id");
  if (params && method === "PATCH") {
    const body = (input.body) as { subject?: string; body?: string; enabled?: boolean };
    const memory = store.patchMemory(params.id!, body);
    publish({ event: "memory.upsert", occurred_at: occurred(), ...memory });
    return jsonResponse(memory, 200, null);
  }
  if (params && method === "DELETE") {
    store.deleteMemory(params.id!);
    publish({ event: "memory.removed", occurred_at: occurred(), id: params.id! });
    return emptyResponse(204, null);
  }

  if (method === "GET" && path === "/v1/routines") {
    return jsonResponse({ items: store.listRoutines() }, 200, null);
  }
  if (method === "POST" && path === "/v1/routines") {
    const body = input.body as CreateRoutineRequest;
    const routine = store.createRoutine(body);
    publish({ event: "routine.upsert", occurred_at: occurred(), ...routine });
    engine.fireRoutine(routine.id);
    return jsonResponse(store.getRoutine(routine.id), 201, null);
  }
  params = matchPath(path, "/v1/routines/:id");
  if (params && method === "PATCH") {
    const body = input.body as PatchRoutineRequest;
    const routine = store.patchRoutine(params.id!, body);
    publish({ event: "routine.upsert", occurred_at: occurred(), ...routine });
    engine.fireRoutine(routine.id);
    return jsonResponse(store.getRoutine(routine.id), 200, null);
  }
  if (params && method === "DELETE") {
    store.deleteRoutine(params.id!, input.body.if_revision as string | undefined);
    publish({ event: "routine.removed", occurred_at: occurred(), id: params.id! });
    return emptyResponse(204, null);
  }

  if (method === "GET" && (path === "/v1/spend" || path === "/v1/spend/summary")) {
    const filter = spendFilterFrom(url);
    if (path === "/v1/spend/summary") {
      const groupBy = url.searchParams.get("group_by");
      const tz = url.searchParams.get("tz");
      return jsonResponse(
        store.spendSummary({
          ...filter,
          ...(groupBy ? { group_by: groupBy as "model" | "session" | "bot" | "kind" | "day" } : {}),
          ...(tz ? { tz } : {}),
        }),
        200,
        null,
      );
    }
    const limitText = url.searchParams.get("limit");
    const limit = limitText ? Number(limitText) : undefined;
    if (limitText && (!Number.isInteger(limit) || limit! < 1 || limit! > 200)) {
      throw new HttpError(422, "invalid_args", "limit must be an integer between 1 and 200");
    }
    return jsonResponse(
      store.spendPage({ ...filter, ...(limit ? { limit } : {}), cursor: url.searchParams.get("cursor") }),
      200,
      null,
    );
  }

  if (method === "GET" && path === "/v1/search") {
    const q = url.searchParams.get("q") ?? "";
    const limitText = url.searchParams.get("limit");
    const limit = limitText ? Number(limitText) : undefined;
    if (limitText && (!Number.isInteger(limit) || limit! < 1 || limit! > 1000)) {
      throw new HttpError(422, "invalid_args", "limit must be an integer between 1 and 1000");
    }
    const cursor = url.searchParams.get("cursor");
    const page = store.searchPage(q, { ...(limit ? { messageLimit: limit } : {}), ...(cursor ? { cursor } : {}) });
    const items = page.items.map((hit) => (hit.kind === "bot" && hit.avatar ? { ...hit, avatar: displayAvatar(hit.avatar) } : hit));
    return jsonResponse({ items, ...(page.next ? { next: page.next } : {}) }, 200, null);
  }

  return null;
}
