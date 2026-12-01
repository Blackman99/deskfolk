import type { ToolDef } from "../tool-schema";

/** Bot collaboration tools for inspecting and proposing safe edits to workflow engines (Playbook). */

export const LIST_PLAYBOOKS: ToolDef = {
  name: "list_playbooks",
  description: {
    zh: "列出所有分工引擎（内置预设与自定义引擎）、默认引擎、当前对话生效引擎与自定义环节数量。",
    en: "List all workflow engines (built-in presets and custom engines), the default engine, the active engine in this conversation, and custom step counts.",
  },
  properties: {},
};

export const DESCRIBE_PLAYBOOK: ToolDef = {
  name: "describe_playbook",
  description: {
    zh: "读取一个分工引擎的完整配置（内置开关、数值、追加系统守则、自定义环节与最近修订记录）。不填 id 时读取当前对话正在生效的引擎。",
    en: "Read a workflow engine's full configuration (step switches, parameters, system_append, custom_steps, and recent revisions). Defaults to the current conversation's active engine when id is omitted.",
  },
  properties: {
    id: {
      type: "string",
      description: {
        zh: "引擎 id（如 general、coding、plain、video 或自定义引擎 id）；不填则读当前对话生效引擎。",
        en: "Engine id (e.g. general, coding, plain, video, or a custom engine id); defaults to this conversation's active engine.",
      },
    },
  },
};

export const PROPOSE_PLAYBOOK_EDIT: ToolDef = {
  name: "propose_playbook_edit",
  description: {
    zh: "提出新增或修改分工引擎配置（如调整内置环节 steps、停用工具组 tools_off、追加引擎守则 system_append、添加规则或模型类 custom_steps），用户在批准卡上确认后生效且支持一键撤销。Bot 不可提议新增或修改命令类（command）环节。建议定制内置预设时用 create_from 派生副本并配合 bind_session。",
    en: "Propose creating or updating a workflow engine (toggling steps, setting tools_off, adding system_append rules, or adding rule/model custom_steps); gated by a user setup approval card and undoable. Bots cannot propose adding or editing shell command steps. Prefer create_from + bind_session when customizing a built-in preset.",
  },
  properties: {
    id: {
      type: "string",
      description: {
        zh: "要修改的目标引擎 id；传了 create_from 时忽略，不填则改当前对话正在用的引擎。",
        en: "Target engine id to modify; ignored when create_from is set, defaults to this conversation's active engine.",
      },
    },
    create_from: {
      type: "string",
      description: {
        zh: "基于某个已有引擎（如 coding、general）新建一个自定义引擎，避免直接改动内置预设。",
        en: "Fork a new custom engine from an existing engine id (e.g. coding, general) instead of mutating a built-in preset.",
      },
    },
    name: {
      type: "string",
      description: {
        zh: "create_from 新建引擎的名字（必填），或给自定义引擎改名。",
        en: "Name for the newly created engine when create_from is used, or new name for a custom engine.",
      },
    },
    diff: {
      type: "object",
      description: {
        zh: "引擎增量配置：可包含 steps、tools_off、system_append ({zh,en})、system 或非命令类 custom_steps。默认与原 diff 合并（custom_steps 按 id 更新或追加）；传 replace: true 则整份替换。",
        en: "PlaybookDiff patch: may include steps, tools_off, system_append ({zh,en}), system, or non-command custom_steps. Merged into existing diff by default (custom_steps upserted by id); set replace: true to replace wholesale.",
      },
    },
    replace: {
      type: "boolean",
      description: {
        zh: "为 true 时用 diff 整份替换原引擎配置；默认 false 增量合并。",
        en: "When true, replaces the target engine's diff wholesale instead of merging.",
      },
    },
    bind_session: {
      type: "boolean",
      description: {
        zh: "批准后是否把当前对话切换到该引擎。",
        en: "Whether to bind the current conversation to this engine once approved.",
      },
    },
    reason: {
      type: "string",
      description: {
        zh: "简明说明为什么要做这项引擎调整（展示在用户批准卡上）。",
        en: "Concise explanation of why this engine change is proposed (shown on the user approval card).",
      },
    },
  },
  required: ["diff", "reason"],
};
