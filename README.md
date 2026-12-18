# 用量中心 · Orca Token Usage Statusbar

个人版 0.1.0，面向 Orca 桌面版 1.4.293 及以上。点击底部活动图标或运行「打开用量中心」，可以查看 Codex、Kimi Code、DeepSeek Harness 和 pi 的本地用量。采用 Orca 官方 trusted-worker、状态栏和 HTML 侧栏。运行时无需安装 npm 依赖。

## 从状态栏开始

默认依次显示本轮耗时、最近请求的生成速度、TTFT（首字延迟）、本轮用量、项目累计用量和今日用量。右上角设置可切换标准、精简和详细模式，调整项目顺序、开关、单位和长度。会话累计、会话估算费用等指标仍可在设置中手动启用，面板内也会完整展示。Git 状态仅在面板的 Git 页展示，不占用状态栏。宿主上限为 64 字符，空间不足时优先保留排在前面的项目。可选 24 至 64 字符，宿主没有提供剩余像素宽度。

| 页面 | 常用操作 |
| --- | --- |
| 实时对话 | 查看速度、首字延迟、缓存、回合和子任务。点击会话名可搜索并临时固定，切换工作区或重启后自动解除。 |
| 用量统计 | 选择本轮、会话、项目、今日或全部项目。按时间、智能体、模型、路径或会话 ID 筛选，查看趋势、热力图、排行及逐请求记录。 |
| 费用 | 默认人民币，参考汇率为 1 美元兑 7 元，可修改。打开「管理单价与别名」编辑、导入、导出或恢复价格。 |
| Git | 优先显示会话所在仓库，否则检查工作区及直接子目录。按本地上游引用统计，列出暂存、未暂存、未跟踪、冲突和文件变化。不会执行 fetch。 |

- “选择会话”表示缺少可靠的焦点标识。Orca 的本地标签元数据可能延迟写入，可手动固定会话。确定为空的新会话显示零。
- `~` 表示根据日志时间估算，`—` 表示缺少数据。速度取决于智能体何时写入请求计量，生成期间可先显示计时。累计请求耗时可能包含并行处理时间。
- 今日按本机自然日统计，涵盖 Orca 外部本地日志。项目采用最具体的已知工作区根目录，其他会话按记录的工作目录归组。可识别的子会话计入父会话，逐请求明细保留来源。
- 内置 387 条离线参考价格，快照日期为 2026-12-18。单价单位为美元／百万 Token。修改单价后全部历史按当前价格重算。未知模型和有歧义的简称显示「价格未知」，星号表示仅包含已定价部分。估算值不能用于对账。
- 导出时选择 CSV 或 JSON，再点击「另存为」。数据以生成导出文件时的筛选结果为准，金额为美元，时间戳为毫秒。导出可能包含项目路径和会话标识，分享前请检查。单次上限为 64 MiB。

## 数据位置与隐私

插件在本机运行，不调用模型或外部报价服务。可信 Worker 以当前用户权限运行，直接读取本地日志及 Orca 的会话、工作区和标签元数据。点击状态栏通过本机 Orca CLI 打开侧栏。Git 页面依赖本地 Git。

| 来源 | 默认目录 |
| --- | --- |
| Codex | `~/.codex/sessions`、Orca 数据目录下的 `codex-runtime-home/home/sessions` 和 `codex-runtime-home/sessions` |
| Kimi Code | `~/.kimi-code/sessions` 下的主智能体 wire 日志 |
| DeepSeek Harness | `DSH_HOME` 或 `~/.dsh` 下的 sessions，支持 JSONL 与 Zstandard |
| pi | `~/.pi/agent/sessions` |

在 Orca 插件设置中可覆盖本地绝对路径。DSH 填主目录，其他来源填会话目录。默认工作时每 1 秒检查用量，空闲时每 10 秒检查，Git 每 5 秒检查。可在面板设置中修改间隔并查看索引诊断。

Windows 统计库位于 `%APPDATA%\orca\plugins-data\local.token-usage-statusbar\usage.sqlite`。统计库保留时间、用量、模型、工作目录和归属标识等字段。标题只用于内存展示和搜索，统计库及导出不保存对话正文、工具参数或密钥。

删除原会话后保留历史统计。「重建索引」重新读取可用文件并保留已归档记录。「清除历史」需二次确认，会清空插件索引并从现存日志重新采集，已删除会话的统计无法恢复。两项操作都不会修改原始日志。

## 安装、复查与回退

当前机器已加载开发目录，保留该目录即可。其他机器可解压 ZIP，在含有 `orca-plugin.json` 的目录执行以下命令。

```powershell
orca plugin validate .
orca plugin install . --json
```

若 Orca 请求授权，核对本机显示的权限和来源，再执行 Orca 输出的带有审批指纹的命令。开发时可改用 `orca plugin dev load . --json`。开发目录的代码改动会自动热加载，仅加载信任的目录。

```powershell
orca plugin list
orca plugin open local.token-usage-statusbar --panel usage
orca plugin logs local.token-usage-statusbar
```

回退时在 Orca 插件设置中禁用「用量中心」并重新启用原有「对话速率与用量」。保留安装记录即可切换。开发目录可通过 `orca plugin dev unload .` 解除关联。

## 开发与验证

用 Node.js 24、Git 和 Orca CLI 运行 `npm test`、`npm run check`。可选的 `node tests/panel.mjs` 依赖本机 Chrome 和开发工具 playwright-core，使用虚构数据、模拟保存对话框和离线浏览器。官方 check 对 HTML 面板只检查插件声明，另用 `orca plugin shot local.token-usage-statusbar --panel usage` 复核宿主渲染。截图可能包含会话标题。

参考 [ZCodeBox](https://github.com/ByteRax/zcode-token-usage-statusbar/tree/36305fc3c08648e4d1b479872d47abb7c9e2f85e) 的信息组织与离线价表，以及 turn-metrics 的本地会话适配。许可证见 [LICENSE](LICENSE) 和 [licenses](licenses)。[第一期范围](docs/phase-one.md) 与 [移植核对记录](docs/port-inventory.md) 说明取舍及限制。
