# WSP 独立游戏存档

原有 world:play、world:session 和网页旧存档保持独立。新流程从开局预览开始，确认后使用同一份 WSP 运行世界、手机、GM、CIF 和混合召回。无需修改前端。

## 本机操作

在项目根目录打开终端 A，导入示例并启动已有的本机服务。

~~~powershell
npm.cmd run world:import -- examples/wsp-runtime
node src/web-server.ts --port 3000
~~~

在项目根目录的终端 B 预览。以下模式不产生联网请求，保留原始输入，使用既有开局预设，不会猜测联系人。

~~~powershell
$base = 'http://127.0.0.1:3000/api/opening'
$body = @{ world='lantern'; version='1.0.0'; preset='morning'; mode='offline'; fields=@{昵称='冬'}; text='我想去社团室看看。' } | ConvertTo-Json -Depth 5
$preview = Invoke-RestMethod -Method Post -Uri "$base/draft" -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$preview.draft | ConvertTo-Json -Depth 8
~~~

审阅档案及逐人可见的内容后确认。若建议不准确，请重新生成，不提交旧草案。

~~~powershell
$body = @{ticket=$preview.ticket;name='冬'} | ConvertTo-Json
$save = Invoke-RestMethod -Method Post -Uri "$base/commit" -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$save.campaign
npm.cmd run world:campaign -- $save.campaign
~~~

保留返回的存档 ID。续玩时将命令中的 $save.campaign 换成存档 ID。若已构建 web/dist，可追加 --debug。主存档在 data/campaigns 下，使用同一 WSP_DB 或默认 data/world-packages.sqlite，勿同时运行同一个存档的多个写入进程。备份时退出程序并一起保存世界库和整个存档目录。使用自定义数据目录的宿主可调用 resumeCampaign(db,root,id) 指定路径。

## 输入与发布

- POST /api/opening/draft 仍支持 OPENING.md 的字段，额外返回一次性 ticket。服务进程内最多保留 64 份，15 分钟有效。重启后需重新生成。真实模型须另行显式配置，当前验收使用离线提供方。
- POST /api/opening/commit 仅接受 ticket 和玩家确认的姓名 name。成功返回 HTTP 201 和 campaign。消费票据后不再接受相同确认。没有覆盖、自动替换或迁移现有存档。失败后重新预览。
- 保存 player.json 原始资料、开场和已审核方案。游戏事件只接收已确认姓名和逐人分配的共同经历，印象写入当事人 Social Model，联系方式仅按 contact 授予。共同经历为开局时的回忆，未伪造历史发生日期。时间、地点、Flag 和候选剧情来自预设。world.sqlite 与档案一起在临时目录初始化，关闭成功后一次发布。存档绑定档案摘要及世界包版本。摘要用于检测意外变化，不用于身份认证。
- 玩家档案是本机明文，请勿分享。开发者面板能读全局事件，不能作为角色视角。模型生成的关系可能有语义错误，确认前须检查。

## 离线验收边界

- 每个存档和角色隔离已授权日记。词法检索与本地 512 维字符对向量共同产生候选，Graphology 按证据和同日同会话线索补充一跳关联。USearch 可用且查询范围达 121 条时使用近邻候选，小集合精确扫描。无可选原生依赖时使用精确扫描。缺少 Graphology 时跳过图扩展。向量索引可以从日记重建。本地字符对向量只验证运行链路，不代表语义模型效果。
- CIF 规则只调整新增的对玩家印象、参与活动的判断、共同经历的表达方式。三类证据为直接对话、玩家私信和当事人参与的剧情选择。至少三个显著证据日、跨度至少四天、三类证据达到阈值后才审查表达方式，保留原始锚点。规则只做一次受限修订，不改原作价值观，不根据次数直接提高好感或信任。
- node --test tests/wsp-campaign.test.ts 覆盖并发确认、失败清理、八次跨日、读档、私信隔离与公开披露、CIF 变化、图补召回、原生向量索引和重建。真实嵌入质量与开放式人格演化尚未验证。
