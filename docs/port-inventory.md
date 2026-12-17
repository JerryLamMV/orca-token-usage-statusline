# Orca 移植核对记录

## 第一期已确认的范围

| 决策 | 结论 |
| --- | --- |
| 功能 | 仅实时状态栏、用量统计、费用估算和 Git 状态 |
| 宿主与交互 | [独立官方插件](adr/0001-native-orca-plugin.md)，沿用 ZCodeBox 的信息布局和核心交互，采用 Orca 原生风格 |
| 数据源 | Codex、Kimi Code、DeepSeek Harness、pi |
| 使用方式 | 个人使用，默认本地运行，无社区发布要求 |

下方是完整上游的调研记录。其余功能未排入第一期，也未承诺后续交付。

已确认的行为和验收场景见[第一期验收标准](phase-one.md)。

## 已核对的材料

本次阅读的是 [ByteRax/ZCodeBox 的 36305fc](https://github.com/ByteRax/zcode-token-usage-statusbar/tree/36305fc3c08648e4d1b479872d47abb7c9e2f85e)。该提交的 `marketplace.json` 标注 1.5.34。第一期以已确认的四项功能为范围。

本机 Orca 1.4.293 的接口清单来自 `orca plugin types` 生成的 `.orca/types/orca-host/index.d.ts`。下表记录接口和差异，用于讨论验收范围。验证范围见文末。

| 用户任务 | 上游核对位置 | Orca 已知条件与待验证点 |
| --- | --- | --- |
| 在当前对话看速度、用量和历史 | README 功能一览、`domain-usage-detail.cjs` | `statusBar.update` 可更改文字、图标、色调、提示和可见性。输入框顶缘、回复末尾和自定义悬浮卡没有对应的公开挂载点。 |
| 分清会话、分栏、工作区、子任务 | `turn-stats.js`、`src/overlay/08-instance-bridge-and-subrate.js` | `workspace.readContext` 返回工作区和终端列表。清单没有承诺返回当前对话 ID。同目录双会话和新建空会话需单独验证。 |
| 看逐条请求、费用、缓存、工具、排行榜、趋势和导出 | `token_pricing.py`、`src/overlay/05-usage-detail-dialog.js` | `agent.listSessions` 只有会话级摘要。逐请求和耗时需要其他证据，必须区分实测、估算与缺失。 |
| 查看上下文、触发压缩、调整阈值 | 用户指南「自动压缩阈值」、`engine-patch.cjs` | `terminal.sendText` 只指定终端，无法据此保证操作当前原生对话或保留输入草稿。 |
| 查看套餐、重置卡、切换账号、限额恢复后续跑 | `docs/quota-support-audit.md`、用户指南「账号管家」「限额恢复自动续跑」 | 供应商余额、登录账号权益、Orca 当前身份分别需要验证。仅查询额度无法证明可切换登录身份。 |
| 拉取与测试模型、增强提示词 | `model-puller.cjs`、`domain-enhance.cjs` | 主动模型请求可能扣费。公开的 `agent.prompt.before` 不保证能读写聊天编辑器里的未提交草稿。 |
| 查看 Git、系统资源、进程性能和诊断报告 | `domain-git.cjs`、`domain-resmon.cjs`、用户指南「资源与性能中心」 | 需要分清本机、Orca 进程树、插件进程的统计范围，并注明平台支持情况。 |
| 项目图标和路径、搜索、轮播、像素伙伴、行情预览 | `src/overlay/`、用户指南「像素伙伴」「市场行情」 | 面板内交互与改动宿主界面的覆盖范围不同。预览项和默认关闭项需明确是否纳入。 |
| 远端用量、手机查看、CLI、MCP 和维护 | `mobile-relay.cjs`、`usage_mcp.py`、`zusage.py`、用户指南「远程会话」 | 远端统计、移动中继、命令查询和安装更新各有独立入口。需区分 Orca 自身提供的功能、插件提供的功能和 ZCode 专属服务。 |

## 本地工作状态

独立项目已包含四种适配器、Worker、SQLite 统计索引、HTML 面板、离线价表和测试。原型中的外部服务和上游其他模块不在交付范围内。

在 Windows 的 Orca 1.4.293 上核对了 Codex 和 Kimi Code 本地记录、状态栏、会话固定、面板渲染、各统计查询与 Git 变更。pi 和 DeepSeek Harness 使用构造样例验证。页面交互测试使用离线 Chrome 和模拟宿主，文件保存使用模拟接口。安装与复查步骤见 [README](../README.md)。
