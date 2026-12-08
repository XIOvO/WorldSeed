# ADR-007：独立检定计算及联合人格修订

状态：Accepted / 2026-12-06。用户确认独立无状态计算与每日 1–3 项 Identity（默认3），每项独立通过原门槛并接受整体审核。

- `world.cognition-math.v1` 由独立 `cognition-math` 插件提供，输入只有数值，输出权重、饱和映射、净压力。不接受角色/证据/DB/写权。默认公式与 ADR-005/006 等价；v4 cognition 的 L2/L3 都走同一服务，owner 保留来源、日游标、门槛、多样性、锚点、结算、版本和合理数值范围校验。兼容 calculator 可以冷替换；旧 v2/v3 内置计算路径保留以维持组合 pin，不声明任意存档热切换。
- 独立 `identity-batch-campus` 装配 `character-cif` v4、schemaVersion=4、`world.cognition-check.v3`、`world.cognition-review.v3`、`world.identity-audit.v2`。旧 profile/SDK 不变、不迁移旧档。profile `maxIdentityRevisions` 仅允许整数1–3，默认3；所有 L3 check 及硬门保持 ADR-006。对独立通过的候选按 check/threshold 和 ID 确定排序，最多取上限；落选保留累计，待未来相关新增证据。
- 一次联合提案必须精确覆盖所选 ID，可对部分条目 abstain (null)。每条非空独立检查过门及锚点；独立 auditor 收到完整组合、原人格、具体证据与已有 L2 背景，四项必要/证据/连续/最小整体判定。audit 绑定全部非空 ID、原版本、精确文本；缺、重复、多余、错误版本或文本拒绝事务。全部通过才在同一个 cognition 事务内写入全部非空提案，一个 veto 则保留全部原 Identity 及累计压力（仍可提交当天 L2 与审核记录）。不把一个批准拆为逐条部分写入；每项修订历史保留完整联合审核。无候选无额外调用，最多一次联合提案和一次联合审核。
- 验收 `npm.cmd test` 75/75，零失败/跳过：四项独立通过分别配置 1/2/3、同 calculator 服务修改 L2 与 L3、等价替换、缺依赖/非法上限、数值矢量、真实 Pi faux 三项联合提案仅一次审核，错版本回滚、SQLite 重开联合否决无任何人格修订、后续新证据一次提交3项及不重复；原72项回归。尚未证明真实模型语义判断、多项联合审核长期质量和极端预算。
