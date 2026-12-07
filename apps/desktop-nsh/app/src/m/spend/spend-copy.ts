/** Spend view strings. `zh` is the default, `en` the other. */
import type { Locale, SpendCategory, SpendLine } from "@real-bot/protocol";

/** The quality report under the spend view (ADR 0050). */
export type QualityCopy = {
  title: string; hint: string; bot: string; model: string; kind: string; handOvers: string; approved: string; turnedBack: string;
  complaints: string; shapes: string; misses: string; perApproved: string; deleted: string; none: string; turnedBackTitle: string;
  /** Approved out of handed over, as a share. */
  approvalRate: string;
  /** One Bot's row count under its name: its model × plan kind lines. */
  lines: (n: number) => string;
  showLines: string; hideLines: string;
  showAll: (n: number) => string; showFewer: string;
};

/** The day's spend cap on the overview (ADR 0088). */
export type SpendCapCopy = {
  title: string; hint: string; off: string; inputLabel: string; clear: string; failed: string; invalid: string;
};

export type SpendCopy = {
  quality: QualityCopy;
  cap: SpendCapCopy;
  subtitle: string;
  overview: string;
  period: string;
  refresh: string;
  refreshing: string;
  clearAll: string;
  usageDetails: string;
  coverage: string;
  recordedCalls: (n: number) => string;
  coveredCalls: (n: number) => string;
  breakdownHint: string;
  distribution: string;
  sort: string;
  ascending: string;
  descending: string;
  openTrigger: string;
  detailHint: string;
  loadedCalls: (n: number) => string;
  loadingMore: string;
  title: string;
  open: string;
  loading: string;
  error: string;
  retry: string;
  empty: string;
  emptyHint: string;
  ranges: { today: string; last7: string; last30: string; all: string; custom: string };
  from: string;
  to: string;
  rangeBlank: string;
  rangeInvalid: string;
  rangeReversed: string;
  totals: string;
  input: string;
  cached: string;
  output: string;
  reasoning: string;
  totalTokens: string;
  /** A token count with its unit, for a row's muted second line. */
  tokens: (count: string) => string;
  /** Input's cached part, under the input figure: cached tokens are inside input. */
  cachedWithin: (count: string) => string;
  /** Output's reasoning part, under the output figure: reasoning tokens are inside output. */
  reasoningWithin: (count: string) => string;
  /** A call's input and output, under its total. */
  inOut: (input: string, output: string) => string;
  /** The bar that splits the range's tokens into cached input, the rest of input, output and its reasoning. */
  tokenMix: string;
  /** Input that was not served from cache. */
  freshInput: string;
  /** Output other than reasoning. */
  plainOutput: string;
  /** Cached tokens as a share of input. */
  cacheHit: string;
  cacheHitOf: (cached: string, input: string) => string;
  /** What the category bars are measured in. */
  barsByTokens: string;
  calls: string;
  reported: string;
  estimated: string;
  estimatedHint: string;
  estimateCoverage: (reported: number, estimated: number) => string;
  estimateUnavailable: string;
  /** Shown when a missing amount could be an unset rate, short usage, or both. */
  estimateUnknown: string;
  estimateUnconfigured: string;
  estimateIncompleteUsage: string;
  missingUsage: (n: number) => string;
  missingAmount: (n: number) => string;
  categories: string;
  expand: string;
  collapse: string;
  category: Record<SpendCategory, string>;
  /** Every line of the breakdown: the kinds, and the purposes split out of them. */
  kind: Record<SpendLine, string>;
  trend: string;
  metricTokens: string;
  metricMoney: string;
  reportedStack: string;
  estimatedStack: string;
  dayAmount: (day: string, category: string, amount: string) => string;
  dayTokens: (day: string, category: string, tokens: string) => string;
  dimension: string;
  dimensions: { model: string; session: string; bot: string };
  unrecordedModel: string;
  unassignedBot: string;
  deleted: string;
  sortBy: (column: string) => string;
  clearFilter: (label: string) => string;
  filters: string;
  openSession: string;
  details: string;
  time: string;
  session: string;
  bot: string;
  model: string;
  amount: string;
  loadMore: string;
  /** A long list shows its first rows; this opens the rest. */
  showAllRows: (n: number) => string;
  showFewerRows: string;
  dash: string;
};

const zh: SpendCopy = {
  quality: {
    title: "质量（近 7 天）",
    hint: "按 Bot、模型、规划类型：交付的结果，以及每个通过的交付花了多少。这里不改 Bot 跑在哪个模型上——要改，钉一个模型。",
    bot: "Bot", model: "模型", kind: "规划类型", handOvers: "交付", approved: "通过", turnedBack: "打回", complaints: "投诉", shapes: "回复失败",
    misses: "误放行", perApproved: "每次通过", deleted: "已删除的 Bot", none: "—", turnedBackTitle: "审查打回 · 你退回 · 检查没过",
    approvalRate: "通过率", lines: (n) => `${n} 组模型 × 规划`, showLines: "展开明细", hideLines: "收起明细",
    showAll: (n) => `显示全部 ${n} 个 Bot`, showFewer: "收起",
  },
  cap: {
    title: "每日上限",
    hint: "今天花到这个数，就停下所有 Bot，等你在侧栏解除。",
    off: "不设",
    inputLabel: "每日花费上限（美元）",
    clear: "不设上限",
    failed: "没存上，再试一次",
    invalid: "填一个大于 0 的数，或者清空",
  },
  subtitle: "用量与调用成本",
  overview: "概览",
  period: "时间范围",
  refresh: "刷新花费",
  refreshing: "更新中…",
  clearAll: "清除全部",
  usageDetails: "用量分项",
  coverage: "金额与用量说明",
  recordedCalls: (n) => `${n.toLocaleString('zh-CN')} 次调用`,
  coveredCalls: (n) => `${n.toLocaleString('zh-CN')} 次调用有记录`,
  breakdownHint: "选择一项，查看它的全部用量",
  distribution: "用量分布",
  sort: "排序",
  ascending: "升序",
  descending: "降序",
  openTrigger: "查看触发消息",
  detailHint: "逐次查看调用的归属、用量和金额",
  loadedCalls: (n) => `已载入 ${n.toLocaleString('zh-CN')} 次调用`,
  loadingMore: "正在载入…",
  title: "花费",
  open: "花费",
  loading: "正在读取花费…",
  error: "花费没有读出来。",
  retry: "重试",
  empty: "这段时间没有花费。",
  emptyHint: "试试其他时间范围，或清除当前筛选。",
  ranges: { today: "今天", last7: "近 7 天", last30: "近 30 天", all: "全部", custom: "自定义" },
  from: "从",
  to: "到",
  rangeBlank: "请填写开始和结束日期。",
  rangeInvalid: "日期无效。",
  rangeReversed: "结束日期不能早于开始日期。",
  totals: "总计",
  input: "输入",
  cached: "缓存",
  output: "输出",
  reasoning: "推理",
  totalTokens: "总 token",
  tokens: (count) => `${count} token`,
  cachedWithin: (count) => `其中缓存 ${count}`,
  reasoningWithin: (count) => `其中推理 ${count}`,
  inOut: (input, output) => `入 ${input} · 出 ${output}`,
  tokenMix: "Token 构成",
  freshInput: "未缓存输入",
  plainOutput: "正文输出",
  cacheHit: "缓存命中",
  cacheHitOf: (cached, input) => `${cached} / ${input} 输入`,
  barsByTokens: "占比按总 token",
  calls: "调用",
  reported: "实报",
  estimated: "估算",
  estimatedHint: "端点没报金额，按模型单价估算。实报和估算分开合计。",
  estimateCoverage: (reported, estimated) => `${reported} 次实报，${estimated} 次估算`,
  estimateUnavailable: "没有可估算的金额。",
  estimateUnknown: "未配置单价或输入/输出用量不足",
  estimateUnconfigured: "没有实报，模型也没配计费单价，所以没有估算。",
  estimateIncompleteUsage: "没有实报，用量也不全，所以没有估算。",
  missingUsage: (n) => `${n} 次调用端点没给用量`,
  missingAmount: (n) => `${n} 次调用没有金额`,
  categories: "调用类别",
  expand: "展开细分",
  collapse: "收起细分",
  category: { turn: "轮次", judgement: "判断", decision: "决策路由", feedback: "反馈路由", other: "其他" },
  kind: {
    turn: "轮次补全",
    judgement: "判断",
    route_pick: "选路",
    route_review: "复盘",
    route_learn: "学习跳",
    composer_suggest: "输入建议",
    organize: "整理",
    acceptance_check: "验收检查",
    scribe: "书记员",
    vision: "看图判断",
    reflect: "反思",
    reader: "读句",
    retrospect: "完工复盘",
    compact: "上下文压缩",
    project: "项目会话",
    step: "自定义环节",
    translate: "翻译",
  },
  trend: "按日趋势",
  metricTokens: "Token",
  metricMoney: "金额",
  reportedStack: "实报",
  estimatedStack: "估算",
  dayAmount: (day, category, amount) => `${day} ${category} ${amount}`,
  dayTokens: (day, category, tokens) => `${day} ${category} ${tokens}`,
  dimension: "用量分布",
  dimensions: { model: "模型", session: "会话", bot: "Bot" },
  unrecordedModel: "未记录模型",
  unassignedBot: "未归属 Bot",
  deleted: "已删除",
  sortBy: (column) => `按${column}排序`,
  clearFilter: (label) => `清除${label}`,
  filters: "当前筛选",
  openSession: "打开会话",
  details: "调用明细",
  time: "时间",
  session: "会话",
  bot: "Bot",
  model: "模型",
  amount: "金额",
  loadMore: "载入更多调用",
  showAllRows: (n) => `显示全部 ${n} 项`,
  showFewerRows: "收起",
  dash: "—",
};

const en: SpendCopy = {
  quality: {
    title: "Quality, last 7 days",
    hint: "Per Bot, model and kind of plan: how hand-overs fared and what an approved one cost. Nothing here changes what a Bot runs on — pin a model for that.",
    bot: "Bot", model: "Model", kind: "Plan kind", handOvers: "Hand-overs", approved: "Approved", turnedBack: "Turned back", complaints: "Complaints",
    shapes: "Failed replies", misses: "Review misses", perApproved: "Per approval", deleted: "Deleted Bot", none: "—", turnedBackTitle: "By a reviewer · by you · by checks",
    approvalRate: "Approval rate", lines: (n) => `${n} model × plan ${n === 1 ? "line" : "lines"}`, showLines: "Show lines", hideLines: "Hide lines",
    showAll: (n) => `Show all ${n} Bots`, showFewer: "Show fewer",
  },
  cap: {
    title: "Daily cap",
    hint: "Once today costs this much, every Bot stops until you lift it in the sidebar.",
    off: "None",
    inputLabel: "Daily spend cap (USD)",
    clear: "No cap",
    failed: "Not saved, try again",
    invalid: "Enter a number above 0, or clear it",
  },
  subtitle: "Usage and call costs",
  overview: "Overview",
  period: "Date range",
  refresh: "Refresh spend",
  refreshing: "Updating…",
  clearAll: "Clear all",
  usageDetails: "Token breakdown",
  coverage: "About amounts and usage",
  recordedCalls: (n) => `${n.toLocaleString('en-US')} calls`,
  coveredCalls: (n) => `${n.toLocaleString('en-US')} calls recorded`,
  breakdownHint: "Choose a row to explore its usage",
  distribution: "Usage breakdown",
  sort: "Sort",
  ascending: "Ascending",
  descending: "Descending",
  openTrigger: "View trigger message",
  detailHint: "Inspect the attribution, usage and amount of each call",
  loadedCalls: (n) => `${n.toLocaleString('en-US')} calls loaded`,
  loadingMore: "Loading more…",
  title: "Spend",
  open: "Spend",
  loading: "Loading spend…",
  error: "Spend could not be loaded.",
  retry: "Retry",
  empty: "No spend in this range.",
  emptyHint: "Try another date range or clear the active filters.",
  ranges: { today: "Today", last7: "Last 7 days", last30: "Last 30 days", all: "All", custom: "Custom" },
  from: "From",
  to: "To",
  rangeBlank: "Enter both a start and an end date.",
  rangeInvalid: "That date is not valid.",
  rangeReversed: "The end date cannot be earlier than the start date.",
  totals: "Totals",
  input: "Input",
  cached: "Cached",
  output: "Output",
  reasoning: "Reasoning",
  totalTokens: "Total tokens",
  tokens: (count) => `${count} tokens`,
  cachedWithin: (count) => `incl. ${count} cached`,
  reasoningWithin: (count) => `incl. ${count} reasoning`,
  inOut: (input, output) => `in ${input} · out ${output}`,
  tokenMix: "Token mix",
  freshInput: "Uncached input",
  plainOutput: "Answer output",
  cacheHit: "Cache hits",
  cacheHitOf: (cached, input) => `${cached} of ${input} input`,
  barsByTokens: "Shares of total tokens",
  calls: "Calls",
  reported: "Reported",
  estimated: "Estimated",
  estimatedHint: "The endpoint did not report an amount, so this is priced from the model. Reported and estimated stay separate.",
  estimateCoverage: (reported, estimated) => `${reported} reported, ${estimated} estimated`,
  estimateUnavailable: "No amount could be estimated.",
  estimateUnknown: "No billing rate is set, or the input and output usage is incomplete.",
  estimateUnconfigured: "Nothing was reported, and the model has no billing rate, so there is no estimate.",
  estimateIncompleteUsage: "Nothing was reported, and the usage is incomplete, so there is no estimate.",
  missingUsage: (n) => `${n} ${n === 1 ? "call" : "calls"} came back without usage`,
  missingAmount: (n) => `${n} ${n === 1 ? "call has" : "calls have"} no amount`,
  categories: "By category",
  expand: "Show kinds",
  collapse: "Hide kinds",
  category: { turn: "Turns", judgement: "Judgement", decision: "Decision routing", feedback: "Feedback routing", other: "Other" },
  kind: {
    turn: "Turn completion",
    judgement: "Judgement",
    route_pick: "Route pick",
    route_review: "Review",
    route_learn: "Learning hop",
    composer_suggest: "Composer suggestion",
    organize: "Organizer",
    acceptance_check: "Acceptance check",
    scribe: "Scribe",
    vision: "Picture judgement",
    reflect: "Reflection",
    reader: "Line reading",
    retrospect: "Retrospective",
    compact: "Context compaction",
    project: "Project sessions",
    step: "Steps of your own",
    translate: "Translation",
  },
  trend: "Daily trend",
  metricTokens: "Tokens",
  metricMoney: "Amount",
  reportedStack: "Reported",
  estimatedStack: "Estimated",
  dayAmount: (day, category, amount) => `${day} ${category} ${amount}`,
  dayTokens: (day, category, tokens) => `${day} ${category} ${tokens}`,
  dimension: "Dimension",
  dimensions: { model: "Model", session: "Session", bot: "Bot" },
  unrecordedModel: "Unrecorded model",
  unassignedBot: "Unassigned bot",
  deleted: "Deleted",
  sortBy: (column) => `Sort by ${column}`,
  clearFilter: (label) => `Clear ${label}`,
  filters: "Filters",
  openSession: "Open session",
  details: "Call details",
  time: "Time",
  session: "Session",
  bot: "Bot",
  model: "Model",
  amount: "Amount",
  loadMore: "Load more calls",
  showAllRows: (n) => `Show all ${n}`,
  showFewerRows: "Show fewer",
  dash: "—",
};

export function spendCopyFor(locale: Locale): SpendCopy {
  return locale === "en" ? en : zh;
}
