# 春物单节点资料｜雪之下的小学经历

| 项目 | 记录 |
| --- | --- |
| 节点 ID | `primary-school-exclusion` |
| 人物 | 雪之下雪乃 |
| 可定位的经历 | 动画对白转录中，雪之下本人回忆小学时多次被人藏起室内鞋。这里记录的是她对经历的自述。 |
| 资料出处 | [动画对白转录（第三方）](https://www.lingq.com/en/learn-japanese-online/courses/873534/yahari-ore-no-seishun-love-come-wa-ma-7396828/)；[TBS 动画首话资料](https://www.tbs.co.jp/anime/oregairu/1st/disc/)；[小学馆小说第 1 卷书目](https://shogakukan-comic.jp/book?isbn=9784094512625) |
| 核验边界 | 本次核查可定位动画对白转录。出版社页面提供作品书目信息，小说正文卷页、故事内日期及当事同学身份待原文核对。 |

## 试玩设定

可玩场景采用原创的值日名单事件及无名值日老师。日期、在场安排、青梅竹马选项和求助结果均为本组合提供的设定。小学从 2011-05-16 的 15:00 开局，事件窗口为 15:20 至 16:00。高中开局使用另一日期，是否带入小学前史由可信组合决定。原作资料的时间粒度保留为小学。源码与测试只记录简要背景、自写场景与规则。

| 开局 | 状态与后续 |
| --- | --- |
| 小学 | 时间与地点满足后可发现现场。玩家可以私下陪同，也可以去办公室请老师核实。 |
| 高中且有前史 | 生命周期记录前史，知情授权仅发给雪之下。 |
| 高中且无前史 | 节点过期。 |

老师实际受理才会写入 `teacher-accepted`。`teacher-follow-up` 在 15:40 起读取该结果以触发后续节点，玩家在办公室执行「与老师核对已报告的情况」后完成。私下陪同产生自己的结果；高中的前史也只确认过去曾发生排挤。受理日期、结果和来源事件保存在当前存档。

装配入口为 `oregairuSchool(decision, interpreter, opening)`，使用原有 `openPlayerWorld` 会话。三种 `opening` 值分别为 `primary`、`high-school-known` 和 `high-school-unconfirmed`。用 `node --test tests/oregairu-school.test.ts` 复现明确行动及存档路径。
