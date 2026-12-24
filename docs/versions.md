# WorldSeed 版本引用清单

在仓库运行 node scripts/audit-versions.mjs 可重新生成。统计包含类型引用和字符串字面量动态导入，未覆盖运行时拼接路径。未检出引用的文件仍需人工确认。

## 适配层服务引用

服务 | 出现标识符的文件
---|---
COGNITION_CHECK_V1 | src/adapters/cognition.ts
COGNITION_CHECK_V2 | src/adapters/cognition.ts
COGNITION_CHECK_V3 | src/adapters/cognition.ts
COGNITION_CHECK_V4 | src/adapters/cognition.ts, src/adapters/debug-panel.ts, src/adapters/world-maintenance.ts
IDENTITY_AUDIT_V1 | src/adapters/cognition.ts
IDENTITY_AUDIT_V2 | src/adapters/cognition.ts
IDENTITY_AUDIT_V3 | src/adapters/cognition.ts
EVIDENCE_V1 | src/adapters/cognition.ts, src/adapters/daily-memory.ts, src/adapters/evidence.ts
EVIDENCE_V2 | src/adapters/cognition.ts, src/adapters/daily-memory.ts, src/adapters/debug-panel.ts, src/adapters/evidence.ts

## 校园配置

entry 包括 Web、CLI、WSP play 和 WSP CLI。tools 包括其他 src 顶层脚本及实验。tests 包括后端测试。静态可达不代表实际启用。

文件 | 可达范围
---|---
src/worlds/activity-clock-campus.ts | entry, tools, tests
src/worlds/agent-campus.ts | entry, tools, tests
src/worlds/calendar-campus.ts | entry, tools, tests
src/worlds/character-activation-campus.ts | entry, tools, tests
src/worlds/cif-campus.ts | entry, tools, tests
src/worlds/cif04-campus.ts | entry, tools, tests
src/worlds/commission-campus.ts | entry, tests
src/worlds/daily-memory-campus.ts | entry, tools, tests
src/worlds/declared-action-campus.ts | entry, tools, tests
src/worlds/event-consumer-campus.ts | entry, tools, tests
src/worlds/event-evidence-campus.ts | entry, tools, tests
src/worlds/evidence-campus.ts | entry, tools, tests
src/worlds/evolving-campus.ts | entry, tools, tests
src/worlds/gm-campus.ts | entry, tools, tests
src/worlds/identity-campus.ts | entry, tools, tests
src/worlds/interpreted-campus.ts | tests
src/worlds/inventory-campus.ts | entry, tests
src/worlds/memory-campus.ts | tests
src/worlds/place-campus.ts | entry, tests
src/worlds/recall-campus.ts | entry, tools, tests
src/worlds/scheduled-campus.ts | entry, tests
src/worlds/settled-campus.ts | entry, tools, tests
src/worlds/timed-campus.ts | tests
