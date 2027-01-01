# dsh-external-agent

[English](README.md) | 中文

[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 插件，移植自 [`pi-external-agent`](https://github.com/tom-cat-mao/pi-external-agent)：把编码任务派发给本机七类外部 agent CLI（`pi`、`codex`、`claude`、`kimi`、`codebuddy`、`qoder` 和子 `dsh`），保留长会话用于 steer 与 follow-up，并在 Web 界面实时查看舰队。

功能：七个模型工具（`external_agent_*`）、按会话 owner 懒加载激活其中四个工具、`<system-reminder>` 完成/停滞通知信封、能力索引 skill `external-agent`、系统提示词引导段、五个输出契约模板、长答案归档与分页召回、`verify` 验收命令、git worktree 隔离、`compare` 证据板、worker 间 relay、自适应停滞看门狗（无墙钟强杀），以及 Web Fleet 界面（7 张工具卡片、`/fleet` 打开右侧 Fleet 标签页、SSE 实时推送、会话面板活动项）。要求 `dsh >=0.4.0-rc.2 <0.5.0`（Node `^24.22.3 || >=26.13.1`），目标 CLI 按需安装。

## 安装

以下命令在 `dsh 0.4.0-rc.2` 实测通过（宿主提供 `@deepseek-ai/*` peer；暂存包内联 `typebox`/`yaml`，运行时 `dependencies` 为零）：

```bash
# 本地预编译暂存目录（记录 link: 依赖并加入 bundle 列表）
npm run stage
dsh plugin --profile web add "$PWD/dist-dsh-plugin"
# 等价的显式 link: 写法
dsh plugin --profile web add "link:$PWD/dist-dsh-plugin"

# GitHub Release tarball 资产（v* 发布附带 .tgz 与 .sha256）
dsh plugin --profile web add /absolute/path/to/dsh-external-agent-0.1.0.tgz
# 或解压后安装 package/ 目录（安装前直接预检目录内 engines.dsh）
tar -xzf dsh-external-agent-0.1.0.tgz && dsh plugin --profile web add "$PWD/package"
```

`dsh plugin` 会把 `dsh-external-agent` 追加到 profile 的 `dsh.profile.bundles` 并校验 `engines.dsh`（目录路径在 pnpm 运行前预检，tarball 走安装后兼容性校验）。若还需在 ACP/headless profile 中使用，请同样安装到对应 profile（如 `dsh plugin --profile acp add ...`）。布局与安装细节见 [docs/release.md](docs/release.md)。

## 用法
- 工具：`external_agent_start`（后台派发，立即返回 taskId）、`external_agent_status`（进度、舰队汇总、用 `taskId` + `offset` 分页召回答案）、`external_agent_wait`（轮内等待）、`external_agent_compare`（同一任务发给 2–8 个 agent 并排对照）、`external_agent_steer`（step 边界引导）、`external_agent_follow_up`（同会话续问或用 `fromTaskId` relay）、`external_agent_stop`。
- 懒加载：默认 `lazyTools: true`，每个会话初始激活 `start`/`status`/`stop`，首次真实派发后按 owner 追加其余四个；七个工具 schema 始终注册，人类界面与提示引导按 owner 适配。
- 通知：完成与停滞通知通过 `Agent.steer` / `Agent.followup` 包在 `<system-reminder><external-agent-notification>` 信封里送达；`notify: "nextTurn"` 会缓存到用户下一条消息时一起投递；`notify: "off"` 关闭推送。派发后可直接结束当前轮，切勿轮询空转。
- Skill 与提示词：模型按需加载 skill `external-agent`（用户可用 `/external-agent` 调用）查矩阵与参数细节；系统提示词段提供精简的当前激活工具引导。
- 人类命令与界面：`/external-agents`（`list`、`status`、`stop`、`steer`、`follow-up`、`close`，仅作用于当前会话 owner，不触发模型轮）、`/external-agent-stats`（CLI 自报用量/费用）、`/fleet`（纯前端命令打开右侧 Fleet 标签页，含实时 SSE、行内 steer/follow-up/stop/close、答案分页、上下文占用与验收徽标），另有全部七张工具卡片和可选会话面板活动项。

## Agent 支持矩阵

七个 agent 均支持 `readonly` / `write` / `yolo`（默认 `yolo`）。
| Agent | Steer | Follow-up | 说明 |
|---|---|---|---|
| `codex` | 支持 | 支持 | app-server；effort 按 `model/list` 校验 |
| `pi` | 支持 | 支持 | RPC；默认 `--no-extensions` |
| `codebuddy` | 支持 | 支持 | ACP `session/steer`；readonly 依赖规则与 Bash hook，属尽力约束 |
| `qoder` | 稳定版 ≥1.2.6 | 支持 | stream-json；仅 steer 受版本门控 |
| `kimi` | 广告支持时 | 支持 | `_meta.steering.supported` 时走 ACP `_session/steering` |
| `claude` | 支持 | 支持 | stream-json；effort low–max |
| `dsh` | 不支持 | 支持 | ACP `configOptions` 解析 model/effort；三重防递归守卫 |

实测边界：真实 `dsh` 宿主（`kimi-coding/k3.2-flash`）已联调真实子 `pi`（`kimi-coding/k3.2-flash`）、子 `codex`（`kimi-k3.2-flash`，start/wait/follow_up/steer/readonly 沙箱拦截）与子 `dsh`（反递归 A/B/C + 真实模型回合），Web UI 已在真实 Chromium（`dsh web`）中验证。`claude`、`kimi`、`codebuddy`、`qoder` 仅有离线协议测试（按约束从不实跑 `claude`）。详见 [docs/postmortem/2026-12-dsh-port-verification.md](docs/postmortem/2026-12-dsh-port-verification.md)。

## 配置、模板与 worktree
- `lazyTools` 是 Schemastery `.volatile()` 布尔项（默认 `true`）：在 profile 的 `cordis.patch.yml` 中写 `- id: external-agent` + `config: { lazyTools: false }`，或通过 `settings/update` 修改，实时生效。
- 模板覆盖顺序：`<project>/.dsh/external-agent/templates/<name>.md` → `~/.dsh/external-agent/templates/<name>.md` → 内置模板（`evidence-research`、`verify-report`、`review-report`、`relay-envelope`、`board-entry`）。
- `isolate: true` 创建 `<git-toplevel>/.external-agent/worktrees/<taskId>`（分支 `ea-<taskId>`），从不自动合并或删除；答案归档保存在 `$DSH_HOME/external-agent/<ownerId>/answers/`。

## 开发

```bash
npm install
npm run build        # esbuild 打包 lib/index.js 与 lib/client.js
npm run typecheck    # tsc --noEmit
npm test             # 离线 node:test 测试集
npm run stage        # 生成 dist-dsh-plugin/
npm run smoke        # 离线冒烟（默认含真实 dsh --dump-config/ACP 离线检查，--no-real-dsh 跳过）
```

开发依赖基线已在 `@deepseek-ai/dsh-*` `0.4.1-alpha.1` + `@deepseek-ai/cordis` `4.3.1-alpha.3` 下通过离线验证（`npm run typecheck`、`npm test`、`npm run build`、`npm run stage`、`npm run smoke -- --no-real-dsh`）；`engines.dsh` 仍为 `>=0.4.0-rc.2 <0.5.0`，上述真实模型联调版本不变。

文档：[AGENTS.md](AGENTS.md) · [docs/architecture.md](docs/architecture.md) · [docs/host-plugin.md](docs/host-plugin.md) · [docs/fleet.md](docs/fleet.md) · [docs/adapters.md](docs/adapters.md) · [docs/capabilities.md](docs/capabilities.md) · [docs/release.md](docs/release.md) · [.agents/notes/](.agents/notes/)

许可证：MIT
