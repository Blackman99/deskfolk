import type { CopyShape } from "./shape.ts";

/** Translating words you selected (ADR 0121): the menu row, the card it opens, and its section in Settings › Models. */
export const zh = {
  /** The right-click menu's row, and the card's title. */
  action: "翻译",
  working: "正在翻译…",
  copy: "复制译文",
  copied: "已复制",
  retry: "再试一次",
  close: "关闭",
  fullscreen: "全屏查看",
  exitFullscreen: "退出全屏（Esc）",
  resize: "拖动改大小",
  /** Under the translation: the model it ran on. */
  on: (model: string) => `由 ${model} 翻译`,
  truncated: "太长了，只译了前面一部分。",
  failed: "没译出来，模型没有给出译文。",
  noModel: "还没有能用的模型：在 设置 › 模型 › 翻译 里选一个。",
  tooLong: "选中的文字太长，选短一些再试。",
  offline: "连不上运行时，没法翻译。",
  /** The section in Settings › Models. */
  section: "翻译",
  intro: "在对话里选中文字，右键选「翻译」，就用这里选的模型把它译成中文（英文界面译成英文）。译成哪种语言、怎么译，都写在下面的提示词里，可以改。",
  unset: "跟随默认模型",
};

export const en: CopyShape<typeof zh> = {
  action: "Translate",
  working: "Translating…",
  copy: "Copy translation",
  copied: "Copied",
  retry: "Try again",
  close: "Close",
  fullscreen: "View full screen",
  exitFullscreen: "Exit full screen (Esc)",
  resize: "Drag to resize",
  on: (model: string) => `Translated by ${model}`,
  truncated: "Too long: only the first part was translated.",
  failed: "No translation: the model gave none.",
  noModel: "No model to translate with yet: choose one in Settings › Models › Translation.",
  tooLong: "The selection is too long; select less and try again.",
  offline: "Can't reach the runtime, so nothing can be translated.",
  section: "Translation",
  intro: "Select words in a conversation, right-click and choose Translate: the model chosen here translates them into English (into Chinese in the Chinese interface). Which language and how is all in the prompt below, which you can change.",
  unset: "Follows the default model",
};
