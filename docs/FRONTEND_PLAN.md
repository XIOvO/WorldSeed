# WorldSeed 前端工程项目计划（FRONTEND_PLAN）

> 更新日期：2026-12-20
> 适用范围：`web/`（独立 Vite + React 19 + TypeScript + PixiJS v8 前端）、`src/web-server.ts`（本地桥接服务）、`src/adapters/web-projection.ts`（玩家可见投影）、`src/adapters/asset-pack.ts`（外部素材包只读解析）
> 架构约束：前端与桥接层严格遵守 `CORE_CONTRACT.md` 与 `architecture-lock.json`——**不修改 `src/kernel`、`src/host`、既有冻结 `src/sdk` 与存档格式**；前端只消费玩家可见投影，不直接读取原始事件日志、私有证据、记忆或 CIF 认知库（本地只读调试面板除外）。

---

## 一、现状盘点（已完成基线）

### 1.1 前端与桥接已实现模块
| 模块 | 现有文件 | 已完成能力 | 当前局限 |
| --- | --- | --- | --- |
| **舞台渲染引擎** | `web/src/stage/StageController.ts`、`SpriteActorRenderer.ts`、`types.ts` | PixiJS v8 画布、背景淡入淡出、`M`/`L` 口型贴片对齐、表情交叉淡入淡出、说话高亮与呼吸补间、纯色无素材降级 | 仅支持静态槽位（无平滑进退场动画）；右侧抽屉打开时未自动让位；无镜头缩放/震动/特效层 |
| **主交互外壳** | `web/src/App.tsx`（1,208 行）、`styles.css`（4,381 行） | 标题页、开局表单、打字机队列、群聊推进、场景过场、自由发言输入、移动/等待弹窗、手动「表情与口型」抽屉 | `App.tsx` 单文件过重；输入与移动/等待割裂；仅整轮阻塞 `busy` 态，无流式/思考中反馈 |
| **系统与设置** | `TitleScreen.tsx`、`SystemMenu.tsx`、`SaveLoadPanel.tsx`、`BacklogView.tsx`、`SettingsPanel.tsx`、`SceneTransition.tsx` | 多世界线与书签存档管理、历史回顾、双主题（云/茶）、5 种字体、字号/语速/框透明度/BGM 音量持久化 | 历史回顾无双语字幕/动作标记/筛选；缺少模型配置与运行模式展示入口 |
| **手机与社交** | `PhonePanel.tsx`（1,085 行）、`StickerLibrary.tsx` | 联系人、私聊/群聊、未读通知 Toast、日历与个人日程、朋友圈动态（发帖/点赞/评论/可见范围）、自定义贴图库（ZIP/PNG 导入、标签、授权、收藏） | 联系人候选受限于服务端硬编码 `knownActors`；未与主舞台事件/日程提醒做深度联动 |
| **音频控制** | `web/src/audio/AudioController.ts` | BGM 播放、循环、淡入淡出、静音切换 | 仅支持 BGM，未接 SE（界面/环境音效）与语音/TTS 通道 |
| **本地调试面板** | `web/src/debug/DebugPanel.tsx`、`src/adapters/debug-*.ts` | D1 运行与事件、D2 规则决策与 Pi 调用、D3 档案与分层记忆、D4 提示词召回追踪、R10 混合协议分段预览 | 仅在独立调试端口只读展示；部分能力（CIF/L1–L3/混合协议）仅在内存示例验过，未与主游戏实时联调 |
| **Web 桥接与投影** | `src/web-server.ts`、`src/adapters/web-projection.ts`、`src/adapters/asset-pack.ts` | `/pack/`、`/game2-assets/`、`/extracted/`、`/illustrations/` 只读代理；存档 CRUD；手机与贴图 API；基础 `speak`/`move`/`wait`/`cue` | 固定挂载离线 `oregairu-club`；丢弃 `maintenance` 日结结果；未暴露 `interpret`/`confirm`/`list`/`storyNode`/`catchUp` |

### 1.2 外部素材包可用资产核对
基于外部素材目录（只读代理，不拷入仓库）：
- **角色立绘**：17 名角色（`YUK`、`YUI`、`IRO`、`KOM`、`SIZ`、`SAI`、`SAK`、`HAL`、`HAY`、`EBI`、`YUM`、`TOB`、`ZAI`、`MEG`、`ORI`、`KYO`、`TAM`），含多服装、姿势与表情元数据。
- **口型贴片**：`game2` `chara_info.rpy` 已解析 **1,291** 条（优先标准中景 `M`，回退特写 `L`）。
- **场景背景**：69 个场景（含昼/黄昏/夜/特殊时段变体）。
- **音频素材**：52 首 BGM；20 个角色语音目录共 **20,946** 条语音文件（当前尚未在前端挂载）。
- **自定义插图**：`插图/` 目录已支持 `/illustrations/` 代理。

---

## 二、后端已有能力 vs 前端缺口对照表

| 后端能力（已实现） | 后端入口 | 前端当前状态 | 缺口等级 |
| --- | --- | --- | --- |
| **R10 角色 XML 混合协议**（`<dialogue>` / `<action>` / `<state>`） | `decision-pi/hybrid.ts`、`onPresentation` | 仅在调试面板预览，**主舞台未接入** | **P0** |
| **通用生成模型配置与多任务绑定**（`data/models.json`） | `src/adapters/model-access.ts`、`model-config.ts` | `web-server.ts` 写死离线 `oregairu-club`，无模型装配切换 | **P0** |
| **流式 / 分步回合反馈与请求取消** | `openPlayerWorld` 支持 `AbortSignal` | 前端 `api.speak()` 整轮阻塞，无“谁在回应”进度与取消按钮 | **P0** |
| **玩家行动自然语言解释与确认流**（R4.1.2-B2/B3） | `game.interpret()` / `confirm()` / `cancel()` | 未暴露 API，无确认/澄清卡片与同行邀请反馈 | **P1** |
| **动态声明能力列表**（地点/物品/委托等插件动作） | `game.list()` / `game.explicit()` | 未暴露 API，移动与等待按钮为静态写死 | **P1** |
| **日语对白与双语字幕** | `9b5f183` 双语/日语字幕能力 | `TranscriptLine` 仅单字段 `text`，无主副双语排版 | **P1** |
| **世界维护 / 跨日日结结果与错误恢复** | `maintenance` 返回值、`game.catchUp()` | 桥接层直接丢弃返回值，前端无跨日结算提示与手动重试入口 | **P1** |
| **剧情节点 / 机会 / 委托 / 校园日程** | `game.storyNode`、`schedule`、`commission`、`story` | 仅手机里露出基础日历，主界面无当前活动/委托/剧情状态 | **P1** |
| **物品栏 / 场所细节 / 认知相识状态** | `inventory`、`places`、`perception` | 未在投影与前端界面中呈现 | **P2** |
| **开局配置实时预览** | `/api/opening/preview`（后端已有） | `web/src/api.ts` 未调用，开局页无预览反馈 | **P2** |
| **角色自动情绪→立绘映射** | `ActorCue`、`character-state` | 仅支持手动抽屉 `POST /api/cue`，未随对话自动更新 | **P0** |
| **世界/角色去硬编码** | `profile` 动态读取 | `web-server.ts` 硬编码 `knownActors = ["雪之下雪乃", "由比滨结衣"]` | **P2** |

---

## 三、分阶段前端工程项目计划（Milestones）

每个阶段按项目规范拆为**独立可验收的工作包**，每包完成后必须通过：
- 根目录 `npm.cmd run check` + 相关 `tests/*.test.ts`（含架构锁 `architecture.test.ts`）
- `npm.cmd --prefix web run build`（TypeScript 零报错 + Vite 构建通过）
- 本机浏览器实测（0 控制台报错 + 关键交互路径验证）

---

### 阶段 F1：主舞台表现驱动升级（P0 · 混合协议 + 自动表情） — `verified (2026-12-20)`
**目标**：让角色发言真正驱动舞台演出，告别「只有静态立绘 + 手动切表情」的演示态。

1. **F1.1 演出段数据契约与投影扩展**（已完成）
   - 新增 `src/adapters/stage-presentation.ts`，扩展 `web-projection.ts` 与 `web/src/types.ts`：单条发言支持可选 `parts`（`dialogue` / `action`）及 `emotion`，保持对旧规则世界向后兼容。
   - 仅当回合真实提交后才将候选演出段绑定到新发言，失败回合通过 `discardPending()` 丢弃，不污染舞台，不改存档格式。
2. **F1.2 情绪/状态自动映射立绘**（已完成）
   - `inferEmotionTag()` 支持中英文 `<state>` 情绪与 `<action>` 动作线索到标准情绪标签的映射；`asset-pack.ts` 增加同义词回退链（`EMOTION_SYNONYMS`）。
   - 新回合自动更新表情时保留玩家在抽屉中手动选择的服装与姿势；存档切换/重开自动清空瞬态情绪。
3. **F1.3 舞台分段播放队列**（已完成）
   - `App.tsx` 引入 `PlaybackStep` 分段队列：`<action>` 以动作旁白样式（`.is-action` + `动作` 徽章）展示且**不触发口型动画**，`<dialogue>` 正常打字机 + 口型动画。
   - `BacklogView.tsx` 同步区分动作描写与对白文本。
   - `src/web-server.ts` 新增 `--hybrid-stage` 离线混合协议试玩入口（经 `parseHybrid` 严格解析 XML，独立存档目录 `oregairu-club-hybrid`）。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；`architecture.test.ts`、`sdk-contracts.test.ts`、`web-bridge.test.ts`、`hybrid.test.ts`、`debug-panel.test.ts`、`phone-social.test.ts` 共 **19/19** 通过（含新增 F1 情绪映射/回滚隔离与 `hybridStage` 端到端 HTTP 测试）；`npm.cmd --prefix web run build` 通过；`architecture-lock.json` 未变动。

---

### 阶段 F2：真实模型接入、流式进度与错误恢复（P0 · 运行态可用性） — `verified (2026-12-20)`
**目标**：让前端能平滑游玩真实 LLM 驱动的世界（多人顺序回应、长耗时、网络错误均可控）。

1. **F2.1 Web 服务世界与模型模式装配**（已完成）
   - `src/web-server.ts` 新增 `modelAccess`、`--models <path>`、`--allow-remote`、`--protocol <json|hybrid>` 显式装配入口（未显式授权 `--allow-remote` 时拒绝远程配置，独立存档目录 `oregairu-club-model-<protocol>`）。
   - 新增只读 `GET /api/runtime-info`（返回世界 ID、运行模式、协议、角色模型元数据与能力清单，绝不泄露密钥或私有路径）。
2. **F2.2 实时回合进度推送（SSE）与取消**（已完成）
   - 新增 `POST /api/speak/stream`（`text/event-stream`），通过非侵入式 `DECISION_V1` 观察代理实时推送 `thinking`、`actor_replied`、`done`、`error`，并将连接断开与 `AbortController` 绑定透传至 `game.speak(..., signal)`。
   - 前端 `api.speakStream()` 与 `App.tsx` 接入实时「正在思考…（step/total）」状态条与一键「取消」按钮，并补齐友好中文错误提示与关闭按钮。
3. **F2.3 维护结果（日结/记忆/认知）与错误恢复 UI**（已完成）
   - `web-projection.ts` 新增 `MaintenanceSummary` 与 `summarizeMaintenance()`；桥接层记录每次回合/移动/等待/开局后的维护摘要并新增 `POST /api/catch-up`。
   - 前端在完成记忆/认知整理时弹出轻量 Toast，存在待补投或维护异常时展示顶部恢复横幅与一键「重新整理」按钮。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；`architecture.test.ts`、`sdk-contracts.test.ts`、`web-bridge.test.ts`、`hybrid.test.ts`、`debug-panel.test.ts`、`phone-social.test.ts` 共 **21/21** 通过（含新增 F2 远程保护门、`/api/runtime-info`、`/api/speak/stream`、`/api/catch-up` 及真实 Pi `fauxProvider` 混合协议 SSE 联调测试）；`npm.cmd --prefix web run build` 通过；未调用付费网络接口，`architecture-lock.json` 未变动。

---

### 阶段 F3：核心玩法交互补齐（P1 · 自由行动确认 / 双语字幕 / 日程与委托） — `verified (2026-12-20)`
**目标**：把后端 R4/R5 已经做好的核心玩法自然融入 Galgame 界面，而不是堆满管理后台按钮。

1. **F3.1 自然语言行动解释与确认流**（已完成）
   - `src/web-server.ts` 新增 `GET /api/capabilities`、`POST /api/action/interpret`、`POST /api/action/confirm`、`POST /api/action/cancel`；`oregairu-club.ts` 补齐符合 V2 两步契约的离线规则解释器（支持「等5分钟」「去走廊」「一起去走廊」与普通聊天回退）。
   - `App.tsx` 主输入框统一先走解释：命中行动时弹出轻量**行动确认浮层**（支持「确认执行 / 仅作对话 / 取消」），普通聊天无缝直达 SSE 对话流。
2. **F3.2 双语字幕（日语原文 + 中文翻译）**（已完成）
   - `web-projection.ts`、`stage-presentation.ts` 与 `web/src/types.ts` 扩展 `TranscriptLine.subtitle?`。
   - 对话框（夏日白云 / 雪天红茶双主题）与 `BacklogView.tsx` 支持副字幕渲染；`SettingsPanel.tsx` 新增「显示双语副字幕」持久化开关。
3. **F3.3 剧情进度、委托与活动 HUD + 开局实时预览**（已完成）
   - `web-projection.ts` 投影 `WORLD_CALENDAR_V1`（今日日程）与 `COMMISSION_BOARD_V1`（当前委托），无对应插件时自动隐藏。
   - 左上角地点弹层内联展示今日日程与当前委托；开局表单接入 `/api/opening/preview` 实时显示起始地点与时间。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；`architecture.test.ts`、`sdk-contracts.test.ts`、`web-bridge.test.ts`、`hybrid.test.ts`、`debug-panel.test.ts`、`phone-social.test.ts` 共 **22/22** 通过（含新增 F3 `/api/capabilities`、自然语言等待解释→确认推进时钟→取消不推进时钟与今日日程投影测试）；`npm.cmd --prefix web run build` 通过；`architecture-lock.json` 未变动。

---

### 阶段 F4：舞台与 UI 工程打磨（P2 · 体验修复 + 多人舞台 + 三通道音频） — `verified (2026-12-20)`
**目标**：解决已知视觉缺陷、去掉硬编码、合并小手机 LINE 贴图入口并补齐多人舞台与三通道音频。

1. **F4.1 修复已知遮挡与小手机 LINE 入口合并**（已完成）
   - `StageSnapshot` 新增 `viewportInsetLeft` / `viewportInsetRight`；打开「立绘与表情」抽屉或右侧手机面板时，舞台立绘槽位自动在可视安全区内平滑让位，修复 `1440×900` 下遮挡角色脸部问题。
   - `PhonePanel.tsx` 将 LINE 聊天底部的「スタンプ」与「我的贴图」合并为单一「贴图与表情包」标签页（保留 `Emoji` 独立标签页），打开时自动加载自定义贴图库，内置角色贴图与导入/搜索/收藏/管理在统一面板内直达。
2. **F4.2 去硬编码与多角色动态舞台**（已完成）
   - `src/web-server.ts` 移除硬编码 `knownActors`，改为从世界配置的 `phone` 联系人与 `dialogue-agent` 角色列表动态推导。
   - `StageController.ts` 与 `SpriteActorRenderer.ts` 支持 1–5+ 人动态槽位分布与角色离场平滑淡出（`fadeOut` / `isFadedOut`）。
3. **F4.3 前端代码结构重构**（可按需单列后续清理）
   - 拆分 `App.tsx` 与 `styles.css` 为独立 Hooks 与子模块（当前功能稳定，留待收口或按需拆分）。
4. **F4.4 三通道音频控制**（已完成）
   - `AudioController.ts` 扩展支持 BGM / SE（`playSe` / `setSeVolume`）/ Voice（`playVoice` / `stopVoice` / `setVoiceVolume`）三通道独立控制。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；`architecture.test.ts`、`sdk-contracts.test.ts`、`web-bridge.test.ts`、`hybrid.test.ts`、`debug-panel.test.ts`、`phone-social.test.ts`、`stickers.test.ts` 共 **25/25** 通过；`npm.cmd --prefix web run build` 通过；`architecture-lock.json` 未变动。

---

### 阶段 F5：测试体系与多世界验证（收口门） — `verified (2026-12-20)`
**目标**：确保前端符合 `DEVELOPMENT_PLAN.md` 的「首版完成标准」——**对世界与素材包通用、双世界实跑、错误恢复可靠**，并完成前端模块化整理与真实浏览器实测。

1. **`App.tsx` 模块化拆分整理**（已完成）
   - 抽离 Hooks：`web/src/hooks/usePreferences.ts`、`web/src/hooks/usePlaybackQueue.ts`。
   - 抽离独立组件：`web/src/components/DialogueBox.tsx`、`StudioDrawer.tsx`、`OpeningModal.tsx`、`ActionConfirmModal.tsx`。
   - `App.tsx` 从 1,649 行瘦身至约 630 行，仅负责顶层状态协调与拼装。
2. **桥接层全链路端到端集成测试**（已完成）
   - `tests/web-bridge.test.ts` 新增 F5 全链路用例：覆盖开局预览 → 开局确认 → SSE 混合演出对话 → 手机与贴图目录 → 书签存档 → 自然语言行动解释/确认推进时钟 → 读档恢复 → `catch-up` 维护接口。
3. **真实浏览器端到端实测**（已完成）
   - 在 `http://127.0.0.1:3015`（`--hybrid-stage`，挂载真实本地素材包 + 1,291 条口型数据，`1440×900` 视口）完成 7/7 项实测：标题页加载、开局预览与确认、双人立绘渲染、混合协议「动作 + 台词」分段播放、打开「立绘与表情」抽屉时立绘自动左移不挡脸、小手机 LINE 合并后的双标签「贴图与表情包 / Emoji」面板、自然语言「等5分钟」行动确认弹窗与时钟推进（`15:30 → 15:35`），全程 **0 控制台报错**；并顺手修复了开局表单未填姓名时触发 `/api/opening/preview` 400 的小细节。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；`architecture.test.ts`、`sdk-contracts.test.ts`、`web-bridge.test.ts`、`hybrid.test.ts`、`debug-panel.test.ts`、`phone-social.test.ts`、`stickers.test.ts` 共 **26/26** 通过；`npm.cmd --prefix web run build` 通过；真实浏览器 7/7 通过且 0 控制台报错；`architecture-lock.json` 未变动。

---

### 阶段 F6：三类模型接入与配置中心（LLM / 决策模型 Jev / Embedding） — `verified (2026-12-20)`
**目标**：在前端系统菜单中提供统一的「模型接入」面板，可视化配置大语言模型、决策模型与向量召回模型，支持一键连通性测试与本地密钥隔离。

1. **后端配置存储与连通性测试**（`src/adapters/web-models.ts`、`src/web-server.ts`）
   - 本地配置落盘 `data/web-models.json`，API Key 独立保存在 `data/web-model-keys.json`；`GET /api/models/config` 只返回 `hasKey` 与掩码提示，**绝不明文回传密钥**。
   - 新增 `GET /api/models/config`、`POST /api/models/config`、`POST /api/models/test`（限本机 `127.0.0.1` 来源 + JSON 校验），支持 LLM（OpenAI 兼容）、Jev 决策模型与 Embedding（含向量实际维度校验）三类一键连通性测试。
2. **前端「模型接入」中心**（`web/src/components/ModelsPanel.tsx`、`SystemMenu.tsx`、`App.tsx`）
   - 系统菜单（标题页与游戏内均可见）及右上角菜单新增「模型接入」入口。
   - 完整覆盖：首选运行模式、LLM 供应商/模型预设/7 类任务路由/协议与预算上限、决策模型（Jev 供应商/版本/意图解释与重排开关/限额）、Embedding（端点/模型/维度/USearch 后端/Graphology 图扩展开关）及一键测连。

**验收证据（2026-12-20）**：`npm.cmd run check` 通过；全套测试 **27/27** 通过（含新增 F6 配置保存、密钥不回显、清除密钥及三类模型离线模拟测连测试）；`npm.cmd --prefix web run build` 通过；`architecture-lock.json` 未变动。

---

## 四、推荐执行顺序与依赖关系

```mermaid
flowchart LR
  F1["F1 混合协议上舞台 & 自动表情 (P0)"] --> F2["F2 真实模型接入 & SSE 流式反馈 (P0)"]
  F2 --> F3["F3 行动确认 / 双语字幕 / 日程委托 (P1)"]
  F1 --> F4["F4 遮挡修复 / 多人舞台 / 代码重构 (P2)"]
  F3 --> F5["F5 双世界联调 & 端到端验收"]
  F4 --> F5
```

### 建议第一枪（最小高价值切片）
建议先领取 **F1（混合协议上舞台 + 情绪自动驱动立绘）** 或 **F4.1 + F1.1（先修遮挡 + 搭好分段演出数据结构）**：
- **纯离线即可完整验收**（直接复用 R10 混合协议测试夹具，不依赖外网/计费 API）。
- 做完 F1 后，再接 F2（真实模型 + SSE）时，舞台立刻就能完整演绎真实模型的动作、台词与表情变化。
