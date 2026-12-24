import type { ModelTaskName, PromptDirective, PromptLayoutConfig } from "../../types.ts";

export const TASK_OPTIONS: { value: "" | ModelTaskName; label: string }[] = [
  { value: "", label: "全部任务" },
  { value: "character", label: "角色对话 (character)" },
  { value: "summary", label: "跨日总结 (summary)" },
  { value: "cognition", label: "认知复查 (cognition)" },
  { value: "identity", label: "人格审核 (identity)" },
  { value: "initialization", label: "首次初始化 (initialization)" },
  { value: "gm", label: "GM 场景规划 (gm)" },
  { value: "routing", label: "GM 回应者选择 (routing)" },
  { value: "opening", label: "GM 开局 (opening)" },
  { value: "passage", label: "通行判断 (passage)" },
];

export const MACROS = ["{{char}}", "{{location}}", "{{task}}"] as const;

export function validateClientLayout(layout: PromptLayoutConfig): string | null {
  const n = layout.historyLines ?? 32;
  if (!Number.isInteger(n) || n < 1 || n > 128) return "即时上下文请输入 1 到 128 的整数";
  if (layout.mode === "legacy") return null;
  const list = layout.instructions ?? [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    const id = d.id.trim();
    if (!id) return `第 ${i + 1} 条提示词的 ID 不能为空。`;
    if (seen.has(id)) return `存在重复的提示词 ID：「${id}」。`;
    seen.add(id);
    if (!d.content.trim()) return `条目「${id}」的正文不能为空。`;
    if (d.content.length > 8000) return `条目「${id}」超过 8000 字上限。`;
    if (/\{\{/.test(d.content.replace(/\{\{(char|task|location)\}\}/g, ""))) {
      return `条目「${id}」包含不支持的宏变量，仅支持 {{char}}、{{location}}、{{task}}。`;
    }
  }
  return null;
}

export function cleanLayoutForApi(raw: PromptLayoutConfig): PromptLayoutConfig {
  if (raw.mode === "legacy") return { mode: "legacy", historyLines: raw.historyLines };
  return {
    mode: "messages",
    historyLines: raw.historyLines,
    ...(raw.mergeConsecutiveUsers ? { mergeConsecutiveUsers: true } : {}),
    ...(raw.wrapHistoryReply ? { wrapHistoryReply: true } : {}),
    ...(raw.sendInstructions === false ? { sendInstructions: false } : {}),
    instructions: (raw.instructions ?? []).map(d => ({
      id: d.id.trim(),
      content: d.content,
      role: d.role ?? "system",
      priority: Number.isFinite(d.priority) ? Math.trunc(d.priority!) : 0,
      enabled: d.enabled !== false,
      ...(d.task ? { task: d.task } : {}),
    })),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseDirective(raw: unknown): PromptDirective | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.content !== "string") return null;
  const role = raw.role === "developer" || raw.role === "system" ? raw.role : undefined;
  const priority = typeof raw.priority === "number" && Number.isFinite(raw.priority) ? raw.priority : undefined;
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : undefined;
  const task = typeof raw.task === "string" ? raw.task : undefined;
  return { id: raw.id, content: raw.content, role, priority, enabled, task };
}

export function parseImportedPromptPreset(
  rawText: string,
  fileName: string,
): { name: string; layout: PromptLayoutConfig } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { error: "导入失败：JSON 解析出错。" };
  }
  if (!isRecord(parsed)) return { error: "导入失败：JSON 根节点必须是对象。" };

  const candidate = isRecord(parsed.layout) ? parsed.layout : parsed;
  if (candidate.mode !== "legacy" && candidate.mode !== "messages") {
    return { error: "导入的 JSON 缺少有效的 mode（messages 或 legacy）。" };
  }

  const instructions: PromptDirective[] = [];
  if (Array.isArray(candidate.instructions)) {
    for (const item of candidate.instructions) {
      const d = parseDirective(item);
      if (d) instructions.push(d);
    }
  }

  const layout: PromptLayoutConfig = {
    mode: candidate.mode,
    ...(typeof candidate.historyLines === "number" ? { historyLines: candidate.historyLines } : {}),
    ...(typeof candidate.mergeConsecutiveUsers === "boolean"
      ? { mergeConsecutiveUsers: candidate.mergeConsecutiveUsers }
      : {}),
    ...(typeof candidate.wrapHistoryReply === "boolean" ? { wrapHistoryReply: candidate.wrapHistoryReply } : {}),
    ...(typeof candidate.sendInstructions === "boolean" ? { sendInstructions: candidate.sendInstructions } : {}),
    ...(candidate.mode === "messages" ? { instructions } : {}),
  };

  const name =
    (typeof parsed.name === "string" && parsed.name.trim()) || fileName.replace(/\.json$/i, "");
  return { name, layout };
}

export function exportPromptPresetJson(name: string, layout: PromptLayoutConfig): void {
  const payload = {
    name,
    layout: cleanLayoutForApi(layout),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "worldseed-prompt-preset.json";
  a.click();
  URL.revokeObjectURL(url);
}

export function buildPromptPreview(layout: PromptLayoutConfig, previewTask: ModelTaskName) {
  if (layout.mode === "legacy") {
    return [
      { role: "system", tag: "系统契约", content: "[引擎内置协议：XML/JSON 输出契约、行动权限与知识访问边界]" },
      { role: "user", tag: "单轮数据包", content: "[静态档案 + 长期记忆 + 历史对话 + 当前场景与玩家输入]" },
    ];
  }
  const vars = { char: "雪之下雪乃", location: "侍奉部部室", task: previewTask };
  const activeDirectives = (layout.sendInstructions === false ? [] : (layout.instructions ?? []))
    .filter(d => d.enabled !== false && (!d.task || d.task === previewTask))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .map(d => ({
      role: d.role ?? "system",
      tag: `自定义 · ${d.id} (P${d.priority ?? 0})`,
      content: d.content.replace(/\{\{(char|task|location)\}\}/g, (_, k: keyof typeof vars) => vars[k]),
    }));

  return [
    ...activeDirectives,
    {
      role: "system",
      tag: "系统维护（不可覆盖）",
      content: "[引擎内置契约：XML/JSON 输出格式、游戏行动权限、角色知识访问权限]",
    },
    { role: "user", tag: "静态设定", content: "[角色 CIF 档案 / 原作语料 corpus / 社交关系 social]" },
    { role: "user", tag: "历史轮次", content: "（玩家上一句发言）" },
    {
      role: "assistant",
      tag: "历史回复",
      content: layout.wrapHistoryReply ? "<reply><dialogue>（角色上一句回复）</dialogue></reply>" : "（角色上一句回复）",
    },
    {
      role: "user",
      tag: layout.mergeConsecutiveUsers ? "当轮输入（相邻 user 已合并）" : "当轮输入",
      content: "[动态召回记忆 + 当前场景与玩家本轮发言 + 可用行动]",
    },
  ];
}
