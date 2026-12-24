import { AsyncLocalStorage } from "node:async_hooks";
import { boot } from "../host/boot.ts";
import { jevDecisions } from "../adapters/decision-gateway.ts";
import { journalDecision } from "../adapters/debug-journal.ts";
import { model, reserve } from "../adapters/jev-pricing.ts";
import type { WebModelsConfig } from "../adapters/web-models.ts";
import { DECISION_USAGE_V1, type DecisionUsageV1 } from "../sdk/services/decision-gateway.ts";
import type {
  TypedDecisionV1,
  TypedDecisionRequest,
  DecisionQuestion,
} from "../sdk/services/typed-decision.ts";
import { declaredActionInterpreter } from "../plugins/player-action-interpreter/public.ts";
import type { WorldProfile } from "../sdk/index.ts";

type Settings = { config: WebModelsConfig["decision"]; apiKey: string };
type Task = "intent" | "recall" | "plot";
const port = (task: Task) => "world.typed-decision.web-" + task + ".v1";
const feedback = new AsyncLocalStorage<{ recipients?: string[] }>();

export async function webDecisions(settings: Settings, online: boolean, transport?: typeof fetch) {
  const { config: c, apiKey } = settings;
  const budget = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(c.budgetUsd * 1e9));
  const warning =
    !online || !c.enabled || (!c.useForIntent && !c.useForRerank && !c.useForPlot)
      ? undefined
      : !apiKey
        ? "JEV 未填写密钥"
        : c.supplier !== "typesafe" || c.model !== model
          ? "JEV 运行时仅支持已配置计费规则的 TypeSafe " + model
          : budget < reserve
            ? "JEV 预算不足一次请求预留额"
            : undefined;
  const intent = online && c.enabled && !warning && c.useForIntent;
  const recall = online && c.enabled && !warning && c.useForRerank;
  const plot = online && c.enabled && !warning && c.useForPlot === true;
  const tasks: Task[] = [];
  if (intent) tasks.push("intent");
  if (plot) tasks.push("plot");
  if (recall) tasks.push("recall");
  const host = tasks.length
    ? await boot({
        id: "web-decisions",
        plugins: jevDecisions(
          { supplier: "typesafe", apiKey, transport },
          tasks.map((task) => ({
            task: "web." + task,
            service: port(task),
            priority: task === "intent" ? 90 : 60,
            timeoutMs: task === "plot" ? Math.min(1500, c.timeoutMs) : c.timeoutMs,
            allow: () => true,
          })),
          { maxCalls: c.maxCalls, budgetNanoUsd: budget },
        ),
      })
    : null;
  const usage = host?.service<DecisionUsageV1>(DECISION_USAGE_V1);
  async function ask(task: Task, request: TypedDecisionRequest, signal?: AbortSignal) {
    const start = performance.now();
    try {
      const service = host?.service<TypedDecisionV1>(port(task));
      if (!service) throw Error("decision_disabled");
      const result = await service.evaluate(request, signal);
      journalDecision(task, performance.now() - start, "ok", result.usage?.inputTokens);
      return result;
    } catch (e) {
      const error = usage?.snapshot().lastErrors["web." + task];
      journalDecision(task, performance.now() - start, error ?? "unavailable");
      throw e;
    }
  }
  function route(local: TypedDecisionV1): TypedDecisionV1 {
    return {
      async evaluate(request, signal) {
        const data = request.state as { input: string; context?: { visibleCharacters?: string[] }[] };
        const first = !!request.questions.action;
        const input = data.input.trim();
        if (first && (/^[（(【*]/u.test(input) || /^(?:心想|内心|心理活动)[：:]/.test(input))) {
          return localClarification(request);
        }
        if (!intent) {
          if (
            first &&
            /昨天|曾经|假如|如果|没打算|不想|不去|他说|她说|刚才|以前|并没有/.test(input) &&
            /去|等|走到|前往/.test(input)
          ) {
            if (/现在|随后|然后|但是|不过/.test(input)) return localClarification(request);
            return localSpeech(request);
          }
          return local.evaluate(request, signal);
        }
        const names = first ? (data.context?.find((x) => x.visibleCharacters)?.visibleCharacters ?? []) : [];
        const questions = { ...request.questions };
        if (names.length > 1 && names.length <= 16) {
          questions.audience = {
            type: "choice",
            instructions: "仅选被直接询问或明确呼唤的唯一对象。转述、提到名字、面向多人或不明确时选 group。",
            criteria: { group: "多人或不明确", ...Object.fromEntries(names.map((n, i) => ["n" + i, n])) },
          };
        }
        try {
          const result = await ask("intent", { state: request.state, questions }, signal);
          const { audience, ...answers } = result.answers;
          const target = feedback.getStore();
          if (
            target &&
            audience?.type === "choice" &&
            audience.choice.startsWith("n") &&
            audience.probabilities[audience.choice] >= 0.85
          ) {
            const name = names[Number(audience.choice.slice(1))];
            if (name) target.recipients = [name];
          }
          // If JEV is unsure on conversational input while characters are present, treat as speech rather than blocking.
          if (
            first &&
            names.length > 0 &&
            answers.action?.type === "choice" &&
            answers.action.choice === "unclear" &&
            !/^(?:等|前往|去|离开)/u.test(input)
          ) {
            return localSpeech(request);
          }
          return { ...result, answers };
        } catch {
          signal?.throwIfAborted();
          return local.evaluate(request, signal);
        }
      },
    };
  }
  function bind(profile: WorldProfile): WorldProfile {
    return {
      ...profile,
      plugins: profile.plugins.map((p) => {
        if (p.module.id !== "player-action-interpreter" || p.module.version !== "2.0.0") return p;
        const { services } = p.config as { services: string[] };
        return { ...p, module: declaredActionInterpreter(services, route) };
      }),
    };
  }
  async function rank<T extends { text: string }>(query: string, items: T[], signal: AbortSignal) {
    if (!recall || items.length < 2 || !query.trim()) return items;
    const shortlist = items.slice(0, 8);
    const questions: Record<string, DecisionQuestion> = {};
    const candidates: Record<string, string> = {};
    shortlist.forEach((v, i) => {
      const key = "m" + i;
      candidates[key] = v.text.slice(0, 320);
      questions[key] = {
        type: "score",
        instructions: "判断 " + key + " 对理解当前话语的帮助，依据事件语义而非关键词。",
        criteria: ["无关", "背景相关", "直接解释所指"],
      };
    });
    try {
      const result = await ask(
        "recall",
        { state: { query: query.slice(0, 600), candidates }, questions },
        signal,
      );
      const ranked = shortlist.map((v, i) => {
        const a = result.answers["m" + i];
        return { v, score: a.type === "score" ? a.score : 0 };
      });
      return [...ranked.sort((a, b) => b.score - a.score).map((r) => r.v), ...items.slice(8)];
    } catch {
      signal.throwIfAborted();
      return items;
    }
  }
  async function relevant(title: string, lines: string[], signal: AbortSignal) {
    if (!plot) return true;
    try {
      const answer = (
        await ask(
          "plot",
          {
            state: { title, lines: lines.slice(-6).map((l) => l.slice(0, 240)) },
            questions: {
              related: {
                type: "boolean",
                instructions: "这轮交流是否可能涉及该事件进展、拒绝或完成？不确定时视为可能。",
              },
            },
          },
          signal,
        )
      ).answers.related;
      return answer.type !== "boolean" || answer.probability >= 0.1;
    } catch {
      signal.throwIfAborted();
      return true;
    }
  }
  async function chooseResponder(
    actors: readonly string[],
    text: string,
    lead: string | undefined,
    signal: AbortSignal,
    recentLines: readonly string[] = [],
  ): Promise<string[] | null> {
    const task = intent ? "intent" : plot ? "plot" : null;
    if (!task || actors.length < 2 || actors.length > 16 || !text.trim()) return null;
    try {
      // Companion Noul + recent context: only lock a single responder when clearly addressed or implied.
      const result = await ask(
        task,
        {
          state: {
            text: text.slice(0, 320),
            lead: lead ?? "",
            actors: [...actors],
            recent: recentLines.slice(-2).map(l => l.slice(0, 160)),
          },
          questions: {
            responder: {
              type: "choice",
              instructions: "根据最近对话与主导者(lead)，选出最自然回应的玩家对象；面向多人或不明确选 group。",
              criteria: { group: "多人或大家", ...Object.fromEntries(actors.map((n, i) => ["n" + i, n])) },
            },
            direct: {
              type: "boolean",
              instructions: "玩家这句话是否明确指向其中某一位特定角色（而非泛泛对大家说）？",
            },
          },
        },
        signal,
      );
      const ans = result.answers.responder;
      const direct = result.answers.direct;
      const isSpecific = direct?.type !== "boolean" || direct.probability >= 0.6;
      if (isSpecific && ans?.type === "choice" && ans.choice.startsWith("n") && ans.probabilities[ans.choice] >= 0.7) {
        const picked = actors[Number(ans.choice.slice(1))];
        if (picked) return [picked];
      }
      return null;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }
  return {
    bind,
    rank,
    relevant,
    chooseResponder,
    recall,
    warning,
    same: (next: Settings, enabled: boolean) =>
      online === enabled && apiKey === next.apiKey && JSON.stringify(c) === JSON.stringify(next.config),
    status: () => ({ intent, recall, plot, warning, usage: usage?.snapshot() }),
    async interpret<T>(run: () => Promise<T>) {
      const ctx: { recipients?: string[] } = {};
      const r = await feedback.run(ctx, run);
      return { ...r, ...ctx };
    },
    close: async () => {
      await host?.close();
    },
  };
}

function localIntent(request: TypedDecisionRequest, choice: string) {
  const action = request.questions.action;
  if (action.type !== "choice") throw Error("invalid_action");
  return {
    model: "offline-rule",
    answers: {
      action: {
        type: "choice" as const,
        choice,
        confidence: 1,
        probabilities: Object.fromEntries(Object.keys(action.criteria).map((k) => [k, k === choice ? 1 : 0])),
      },
      ...("silence" in request.questions ? {silence:{type:"boolean" as const,probability:0}}:{}),
      speech: { type: "boolean" as const, probability: choice === "none" ? 1 : 0 },
    },
  };
}
const localClarification = (request: TypedDecisionRequest) => localIntent(request, "unclear");
const localSpeech = (request: TypedDecisionRequest) => localIntent(request, "none");
