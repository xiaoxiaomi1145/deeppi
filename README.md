# Deeppi

这是我闲着无聊时想出来的一个项目。感觉 Pi 的风格和 DeepSeek chat-demo 挺搭，就把它们接到了一块儿，顺手加了点自己的神秘小创意。

这个项目可能不会维护得太频繁。大部分功能都是按我自己的需求做的，也许没那么实用，不一定适合每个人。

这个项目以后的大部分维护都会交给deepseek和gemini[gpt一点都不好用😡]大人(AI太好用了你们知道吗)

Deeppi 是 [Pi](https://github.com/earendil-works/pi) 的本机全局 Web 插件，界面基于 [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo)。作为单个 Pi 插件运行，可在浏览器中统一管理多个本地工作区与全局对话（支持新建、重命名、归档、恢复与删除）。插件的可选增强压缩、Bash 工具库以及 QQ 桥接默认关闭。

## 安装和启动全局 Web

需要 Node.js 22.19.0 或更新版本、pnpm 10.26 或更新版本，已验证 Pi **1.6.0**。在 Deeppi 源码目录运行：

```sh
pnpm install --frozen-lockfile
pnpm build
pi install "$PWD"
```

本地安装引用源码目录，不会复制它。只试用一次可运行 `pi -e "$PWD/extensions/deeppi.ts"`，不修改 Pi 的包列表。也可用 `./node_modules/.bin/pi` 启动开发依赖中的 Pi，不必全局安装。

在 Pi 中启动全局 Web 端：

- **Pi 终端内**：输入 `/pi web`（或简写 `/web`、兼容 `/deeppi`），自动把当前工作目录加入工作区列表，并打印仅监听 `127.0.0.1` 的带短期凭据访问链接；在**同一台机器**的浏览器打开完整链接即可。
- **关闭 Web 服务**：输入 `/pi web close`（或 `/web close`、`/deeppi close`）；它不会关闭已经单独启用的 QQ 监听。退出 Pi 会关闭两者。
- **启动参数**：支持 `pi --web` 在启动时自动开启全局 Web、把当前工作目录加入工作区并绑定会话控制。
- **自定义端口**：`DEEPPI_PI_PORT` 可指定 Web 端口，默认由系统分配。

## 全局工作区、对话管理与归档

- **工作区管理**：侧栏与「全局管理」抽屉（快捷键指令 `/manager`）支持浏览本地目录添加工作区、重命名工作区、在任意工作区下直接发起新对话，以及删除工作区。
- **删除与自动归档 / 恢复**：删除工作区不会触碰磁盘文件，该工作区下的已保存对话会自动归档到「未分组」；当同一目录被重新添加回工作区（或再次在该目录运行 `/pi web`）时，此前因删除工作区而自动归档的对话会自动归回该工作区并取消归档（手动归档的对话仍保持归档状态）。
- **空会话不保存**：在任意工作区新建对话或执行 `/new` 时不会在磁盘创建空会话，也不会出现在已保存列表中；只有在发送首条消息触发对话后，才会在目标工作区创建并保存真实 Pi 会话。
- **全局对话与归档管理**：可在侧栏或「全局管理」（`/manager`、`/archive`）按「全部 / 工作区 / 未分组 / 已归档」筛选与搜索所有对话，支持只读预览、切换打开、重命名、手动归档 / 取消归档、一键恢复所属工作区以及永久删除。工作区收藏与归档元数据以私有文件保存在 Pi 数据目录下的 `deeppi/workspaces.json`。

## 内置插件管理与自适应 `/指令`

- **内置插件管理**：点击顶栏插件图标或输入 `/plugins` 打开插件管理抽屉，基于 Pi 原生包与设置管理器（兼容 `pi config`）：
  - 支持安装 `npm:`、`git:` 或本地目录插件包（内置本地目录浏览），以及添加本地扩展文件路径，支持「全局」或已信任项目的「当前项目」作用域，安装前需显式确认信任来源。
  - 支持搜索扩展模块、按 Pi 原生 `+/-` 规则单独启用/停用扩展、更新远程插件包、卸载插件包或移除本地扩展路径（自动保护正在提供 Web 服务的 Deeppi 自身不被误停用或卸载）。
  - 支持在网页端一键热重载插件与指令，重载后自动恢复网页控制权限，无需返回终端重新运行 `/pi web`。
- **自适应第三方 `/指令`**：其他 Pi 插件通过 `pi.registerCommand` 注册的所有指令会自动同步到网页端输入框 `/` 补全、`/help` 与插件管理抽屉（附带插件来源标签，并优先于仅终端指令排序）。点击或直接输入即可在网页原生执行（无需先选模型，也不会误建空会话）；若第三方指令在 Pi 终端触发了交互弹窗，网页顶部会实时提示。

## Pi 原生聊天与设置

- 可从 Web 发送、停止、在生成期间追加引导或排到下一轮；模型和思考滑块采用 Pi 当前所选模型确实支持的档位。设置可修改标题、添加会话系统提示词、切换原生工具，并发送一次不带会话或工具的连接探测。
- 原生 MCP 从 Pi 读取。Web 可临时注册 Streamable HTTP 或 stdio MCP，使用 Pi 的 `codemode`、`deferred`、`direct`、`hidden` 暴露方式；持久配置仍通过 Pi 原生 MCP 配置维护。HTTP 凭据可引用 `MCP_` 开头的环境变量，不回显其值。导入信任的 `SKILL.md` 后，在 Web 点击重载或 TUI 执行 `/reload`；之后可通过 Web 或 TUI 调用同一 Pi Skill。
- 前端默认折叠连续工具调用和较早轮次，旧轮次可加载。历史导航支持 WebGPU，不可用时回退到 Canvas 2D；正文始终可选择和复制。

## 配置模型（直接接入 Pi 原生 `models.json`）与环境端点

除了 Pi 自带的 `/login` 与环境变量之外，Deeppi 直接接入 Pi 原生 `~/.pi/agent/models.json`（以 `0o600` 私有权限保存，与 Pi 终端和网页端双向同步，即使停用 Deeppi 仍由 Pi 原生生效）：

- **Pi 终端配置模型**：运行 `/pi model` 或 `/models` 打开交互式向导，添加、编辑、切换或移除自定义模型；也支持单行命令：
  - `/pi model list` / `/models list` — 查看当前 `models.json` 配置（不回显明文密钥）
  - `/pi model add <provider> <modelId> <baseUrl> <key|$ENV> [protocol]` — 直接写入 `models.json` 并刷新 Pi 模型目录（终端支持字面密钥或 `$ENV_VAR` 环境变量引用）
  - `/pi model use <provider/modelId>` / `/pi model remove <provider[/modelId]>` / `/pi model reload` / `/pi model path`
- **Web 端配置模型**：打开「Pi 会话设置 → 模型」（或输入 `/models`）即可管理同一份 `models.json`，支持同一服务商下多模型与一键从磁盘重载。

Deeppi 另把成对的环境 Key 和 URL 接入 Pi：没有 URL 时使用服务商默认地址；配置有效 URL 后，在模型选择器中选对应的 `deeppi-env-*` 模型。独立的服务商 ID 不会将 Pi 已保存的登录凭据转给另一地址。无法匹配的网关模型请用上述 `/pi model` 或 Pi 原生 `models.json` 配置。

| 服务商 | 环境 Key | Base URL 前缀 / 说明 |
| --- | --- | --- |
| DeepSeek | `DEEPSEEK_API_KEY` | `DEEPSEEK_`；Chat Completions |
| OpenAI / 兼容网关 | `OPENAI_API_KEY` | `OPENAI_`；环境网关用 Chat Completions，原生官方模型保留 Pi 的协议 |
| Anthropic | `ANTHROPIC_API_KEY` | `ANTHROPIC_`；Messages |
| Google Gemini | `GEMINI_API_KEY` 或 `GOOGLE_API_KEY` | `GEMINI_` 或 `GOOGLE_`，与 Key 同前缀；Developer API，非 Vertex，地址须带版本路径 |
| Mistral | `MISTRAL_API_KEY` | `MISTRAL_`；Mistral Chat Completions |
| Azure OpenAI | `AZURE_OPENAI_API_KEY` | `AZURE_OPENAI_`；Responses，优先指定 HTTPS 资源地址，部署名称以 Pi 配置为准 |

各前缀下按 `BASE_URL`、`API_BASE_URL`、`API_URL`、`API_BASE` 查找第一个非空值。例如：`DEEPSEEK_BASE_URL=https://gateway.example/v1`。Azure 另识别 `AZURE_OPENAI_ENDPOINT` 和 `AZURE_OPENAI_RESOURCE_NAME`；自定义 Azure 端点使用 HTTPS。其他网关允许 HTTPS 或本机 HTTP，无效环境地址不会意外回落到官方域名。Pi 自带其他服务商无需 Deeppi 另外适配；旧独立版的服务商范围以上表为限。

## 可选附加功能

| 功能 | Web | Pi TUI |
| --- | --- | --- |
| 原生 Pi 压缩 | 上下文 → Pi 压缩 | `/compact` |
| Deeppi 增强压缩 | 设置 → 工具 → Deeppi 附加能力，启用后在上下文面板选择并填写重点 | `/deeppi-addons enable compact`，然后 `/deeppi-compact [重点]` |
| Deeppi Bash 工具库 | 设置 → 工具 → Deeppi 附加能力，需确认本机执行权限 | `/deeppi-addons enable bash`（确认后开启） |

两端同步开关，可以用 `/deeppi-addons disable compact` 或 `/deeppi-addons disable bash` 关闭。增强压缩用 Pi 原生压缩，只额外提供保留任务状态、决策和约束的指导。Bash 工具库注册 `deeppi_define_tool`、`deeppi_list_tools`、`deeppi_run_tool`，在会话分支内保存脚本，可以传命名参数；它不改变 Pi 原有 Bash。**这不是沙箱**，脚本以 Pi 进程用户的权限运行。

## QQ / OneBot v11

在 Web 中打开「Pi 会话设置 → QQ」。支持反向 WebSocket，或带签名的反向 HTTP 加 OneBot 出站 HTTP API。**保存配置 → 开始监听 → 测试连接 → 开启自动回复**。私聊、群聊、用户准入、工具权限、QQ 模型、思考滑块、压缩、缓存和表情可独立配置。详见[连接与权限指南](<docs/onebot-qq.md>)。

## 兼容旧版模式

已有数据无需迁移。`pnpm start`（默认本机端口 `3210`）和 `pnpm demo`（无密钥离线演示）仍运行旧版，不读取或覆盖 Pi 原生记录。旧版的数据默认在启动目录的 `.deeppi/`，可以用 `DEEPPI_DATA_DIR` 指定。Bash 默认关闭，需 `pnpm start --allow-bash` 并在会话内打开；旧版的子代理、工作区设置和会话压缩保留。旧会话不会自动导入 Pi。

## 开发和发布

```sh
pnpm check
pnpm build
pnpm test
python3 scripts/smoke-pi.py      # POSIX；实际 Pi TUI、全局工作区/归档、模型与 OneBot 本机测试端
pnpm pack
```

自动测试不需要模型密钥。`pnpm pack` 会预构建浏览器资源，只打包发布所需文件；此仓库未在这里发布到 npm。执行真实模型请求时，Pi 或 QQ 会把各自需要的对话上下文发给所选模型服务商。访问链接只供自己使用，Web 和 OneBot 接收端只监听本机，不要暴露到公网。详见[安全与隐私](<SECURITY.md>)。

Deeppi 采用 [MIT 许可证](<LICENSE>)。DeepSeek 界面复用见[来源清单](<web/UPSTREAM.md>)；Pi、WebSocket 依赖和其他上游声明见[第三方声明](<THIRD_PARTY_NOTICES>)。项目不是 DeepSeek、Pi、腾讯 QQ 或 OneBot 的官方发行版。

本项目只推荐用于在 Pi Agent 进行 AI 编码时使用。不推荐用于领养赛博老公、老婆、宠物等方案。如果准备使用此项目进行以上方案，推荐更换项目。
