# 从前端模板生成 GM 开局档案

Web 服务新增 POST /api/opening/draft，Content-Type 为 application/json。只返回待预览草案，不写入游戏存档。原来的开局预览、确认、玩家界面和旧档保持原样。

## 请求

~~~json
{
  "world": "lantern",
  "version": "1.0.0",
  "preset": "morning",
  "mode": "offline",
  "fields": {
    "我的称呼": "冬",
    "擅长的事情": ["摄影", "剪纸"],
    "来过几次": 0,
    "是否公开过往": false
  },
  "text": "我和小羽是旧识。她还不知道我已回城。"
}
~~~

- world 和 version 定位已经导入的 WSP 包。默认读取服务数据目录下的 world-packages.sqlite，设置 WSP_DB 可改用另一个库。首次体验可运行 npm.cmd run world:import -- examples/wsp-runtime。
- fields 的键由前端定义，值支持字符串、有限数字、布尔值和这些值的一维数组。可省略 fields 或 text，至少一项有实际内容。最多 64 个字段，每个字段名 80 字符，字符串值 4000 字符，多选 32 项。自由描述最多 8000 字符，规范化玩家输入总长最多 16000 字符。
- preset 可选。指定时固定开局。未指定时，模型可从世界包已有预设中选择一个。离线整理若有多个预设，需要指定一个。
- offline 是默认模式，不调用模型，仅保留玩家资料和预设。model 通过既有 opening 模型路由提交一次 JSON 生成请求。请仅在用户明确愿意提交资料时使用。所有输入字段和描述都会提供给该模型，不能把字段内的“保密”字样当成模型访问控制。
- 提供给 GM 的世界信息限于标题、可用开局的时间地点与登场人物，以及不晚于最早候选开局的最近 12 条有日期原作事件，每条最多 360 字符。不发送完整 CIF、私人认知表或剧情结果。无法匹配的时间意愿由模型通过 questions 提示玩家。

## 返回

成功时返回 {draft}。draft 中保留 world、version、digest、mode 和 player。player.fields 为按提交顺序整理的 label/value 列表，player.text 是原描述。start 包含 preset、title、at、location、place 和 actors。以下为模型整理部分的示意。

~~~json
{
  "profile": "冬，喜欢摄影与剪纸，最近回城。",
  "scene": "晨光照进庭院。",
  "relationships": [
    {"actor":"yu","evidence":"我和小羽是旧识","shared":"两人过去认识","impression":"久未见面","contact":false}
  ],
  "questions": ["是否还保留以前的联系方式？"]
}
~~~

profile 和 player 属于玩家私有资料。relationships 是候选关系，要求人物 ID 在预设中、无重复，并且有包含角色姓名的玩家原文依据。程序不判断语义是否真实，不能直接视为 NPC 知识、记忆或已授予的联系方式。前端应让玩家审阅。时间和地点由服务端从预设回填。未知字段和越权结果会被拒绝。

常见错误为 400 输入或预设选择不完整、404 世界版本或预设不存在、502 模型失败或返回不合规、503 库或模型不可用。本接口不提供自动重试，不会把输出转发给旧的 /api/opening/confirm。

## 本地验收

在工程根目录运行 node --test tests/opening-draft.test.ts。使用模拟 Pi 提供方测试单次请求，不需要真实密钥。实际模型生成质量、语义信息差、玩家确认后的落档仍须另行验证。
