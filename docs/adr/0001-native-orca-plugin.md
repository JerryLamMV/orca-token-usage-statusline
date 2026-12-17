# 使用独立的 Orca 官方插件

ZCodeBox 的部分界面依赖修改客户端文件，Orca 已提供底部状态栏和侧栏面板。为了保留原有 `turn-metrics` 的运行环境并减少客户端升级带来的维护成本，个人版采用独立项目 `orca-token-usage-statusbar`，只通过 Orca 官方插件接口展示界面。保留 ZCodeBox 的信息组织和核心操作，沿用 Orca 的视觉风格，不修改客户端，也不开发独立界面增强模块。
