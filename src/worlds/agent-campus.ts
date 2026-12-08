import type { WorldProfile } from "../sdk/index.ts";
import { navigation } from "../plugins/navigation/index.ts";
import { agentDialogue, SPEECH_CAPABILITY } from "../plugins/dialogue-agent/index.ts";
import { ruleAgent } from "../plugins/agent-rule/index.ts";
import { decisionAdapter } from "../plugins/decision-v1-adapter/index.ts";
import { turnCoordinator } from "../plugins/turn-coordinator/index.ts";

const capabilities = [SPEECH_CAPABILITY];
export const agentCampus: WorldProfile = { id: "agent-campus", plugins: [
  { module: navigation, config: { start: "教室", locations: { "教室": ["图书馆"], "图书馆": ["教室"] } } },
  { module: agentDialogue, config: { characters: { "同桌": { location: "教室", profile: "热心同桌", reply: "你好！" }, "班长": { location: "教室", profile: "认真负责", reply: "有什么事吗？" }, "管理员": { location: "图书馆", profile: "安静的管理员", reply: "欢迎。" } } } },
  { module: ruleAgent, config: { replies: { "同桌": "放学一起去图书馆吧。", "班长": "记得先完成作业。", "管理员": "欢迎，想找什么书？" } } },
  { module: decisionAdapter, config: null },
  { module: turnCoordinator(capabilities), config: { capabilities } },
] };
