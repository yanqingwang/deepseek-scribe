# DeepSeek Scribe Lite

**隐私优先。**  
> **AI Vault Agent CN 的隐私轻量版**：同一套智能体/服务商设置，体积更小，DeepSeek 优先——并且**不落盘、无记忆、无遥测**。

## 隐私

| 承诺 | 做法 |
|---|---|
| **不保存会话** | 对话仅在内存中；关闭视图或点「新会话」即丢弃，磁盘上不留记录。 |
| **不建记忆文件** | 与 AI Vault Agent CN 不同，本插件从不生成记忆笔记。 |
| **无遥测** | 无统计、无更新检查、不请求第三方；唯一的网络请求发往你配置的端点。 |
| **隐私模式（默认开）** | 工具只剩 `read_active_note` / `edit_active_note` / `append_to_active_note`——**没有 `path` 参数**，模型无法指定别的笔记，也没有 `list_notes` / `search_notes`。关掉才会启用完整的 6 个库内工具。 |
| **密钥** | 按智能体存 Obsidian 密钥库，不写 `data.json`。 |
| **写入** | 任何写入都弹批准卡，展示将要写入的原文或 `−/+` 差异。 |

隐私模式**做不到**的事：你附加的文本仍会发给你配置的服务商（任何 LLM 都如此）。在意的话就接本地网关（Magpie/Ollama）或可信服务商。

装在 Obsidian 里的 DeepSeek 助手：侧栏对话、库内 agent（读取/搜索/创建/编辑笔记，写入需你批准）、选中内容行内改写、整篇笔记摘要 —— 全程不用离开编辑器。

> 灵感来自 [Gemini Scribe](https://github.com/allenhutchison/obsidian-gemini)（MIT）。本插件是面向 DeepSeek API 的独立实现，未复制其源码，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

- **中英双语界面与文档** —— 跟随 Obsidian 语言，也可在设置里固定
- **两种模型** —— `deepseek-chat`（V3，快，支持工具调用）、`deepseek-reasoner`（R1，展示推理过程，不支持工具调用）
- **自带端点** —— 默认 `https://api.deepseek.com`，也可指向任意 OpenAI 兼容网关

## 功能

| 功能 | 说明 |
|---|---|
| 💬 侧栏对话 | 流式输出、Markdown 渲染、R1 推理过程折叠展示、停止按钮 |
| 📄 库内上下文 | 自动附加当前笔记、自动带入选中文本、`@笔记` 附加更多笔记 |
| 🛠 Agent 工具 | `list_notes` `read_note` `search_notes` `create_note` `append_note` `edit_note` —— 每次写入都要批准 |
| ✍️ 行内改写 | 命令面板调用：填写要求 → 预览 → 一键替换选中内容 |
| 🧾 笔记摘要 | 生成 3–6 条要点，以 `> [!summary]` 折叠块插到笔记顶部 |
| 🔐 密钥存储 | API Key 存在 Obsidian 密钥库，不写入 `data.json` |
| 🌐 国际化 | 65 条界面文案，中英键一致性由构建脚本强制校验 |

## 安装

**手动安装（现在就能用）**

```bash
npm install && npm run build        # 或直接用发布产物 main.js / manifest.json / styles.css
mkdir -p "<你的库>/.obsidian/plugins/deepseek-scribe"
cp main.js manifest.json styles.css "<你的库>/.obsidian/plugins/deepseek-scribe/"
```

然后在 **设置 → 第三方插件** 里启用 **DeepSeek Scribe**。

**BRAT** —— 仓库发布后添加 `yanqingwang/deepseek-scribe`。

## 配置：智能体（与 AI Vault Agent CN 同一套）

设置采用**多智能体（Agents）**，与 AI Vault Agent CN 对齐：每个智能体有自己的服务商预设、协议、
Base URL、模型、可选 HTTP 代理和 API Key。**首次启动会自动导入你在 AI Vault Agent CN 里已有的智能体**
（名称、端点、模型、Key），不用重填。

1. **设置 → DeepSeek Scribe → 智能体**
2. 选**当前智能体**（默认与 AI Vault Agent CN 当前使用的一致），或点*新建智能体* → 选预设
   （Magpie 本地网关 / DeepSeek / 智谱 GLM / Kimi / 通义 Qwen / 火山方舟 / 火山 Coding Plan（Anthropic）/ OpenRouter / 自定义…）
3. 给该智能体填 **API Key**（按智能体存入密钥库）
4. 按需改 **协议**（`openai` → `/chat/completions`，`anthropic` → `/v1/messages`）、**API 地址**、**模型**、**HTTP 代理**（如 `http://127.0.0.1:7890`）；点 **重新读取** 会拉该端点的 `/v1/models`（Magpie 能列出 40+ 个实时模型），再点芯片选模型；**自动最大输出 token** 会按模型推导上限（Magpie 读实时目录，其它查内置表），关掉则手填固定值
5. 命令 `切换智能体` 随时切换；状态栏显示当前智能体

> 工具调用需要模型支持：`deepseek-chat`、GLM、Kimi、Qwen、方舟、Anthropic 系都行；`deepseek-reasoner` 不支持（插件会自动关闭工具）。

## 使用场景

### 1. 长文 → 结构化笔记
> 把这篇笔记整理成「要点 / 证据 / 待验证问题」三节，追加到 `Reading/{{标题}}-笔记.md`

### 2. 会议记录 → 项目笔记里的行动项
> 从今天的会议记录里抽出行动项（负责人 + 截止日期），追加到 `Projects/Alpha/README.md` 的「Action items」小节

### 3. 跨多篇笔记写周报
> 汇总本周 `Journal/` 下的所有日志，输出 5 条进展 + 3 个风险，写进 `Reviews/2026-W50.md`

### 4. 行内润色一段话
选中文字 → `DeepSeek Scribe: 改写选中内容` → 填「更简洁，保留原有语气」→ 预览 → 应用。

### 5. 把笔记库当问答库
> 我在哪几篇笔记里讨论过「上下文工程」？各自的结论是什么？

### 6. 拆分过长的笔记
> 把 `Inbox/brain-dump.md` 按主题拆成 3 篇笔记放到 `Notes/`，并在原文留下双链索引

### 7. 走代理或其它 OpenAI 兼容网关
设置 → **API 地址** → 例如 `https://your-gateway.example.com/v1`，Key 填网关要求的那个。

## 命令

| 命令 | 默认入口 | 作用 |
|---|---|---|
| 打开对话 | 左侧图标 | 打开/聚焦对话侧栏 |
| 新会话 | — | 清空当前对话 |
| 改写选中内容 | — | 按可选要求改写，先预览再应用 |
| 总结当前笔记 | — | 在笔记顶部插入摘要折叠块 |

## 工具与权限

| 工具 | 读写 | 批准 |
|---|---|---|
| `list_notes(folder?, limit?)` | 读 | — |
| `read_note(path)` | 读 | — |
| `search_notes(query, regex?, folder?, limit?)` | 读 | — |
| `create_note(path, content)` | **写** | ✅ 展示内容预览 |
| `append_note(path, content)` | **写** | ✅ 展示内容预览 |
| `edit_note(path, find, replace, replace_all?)` | **写** | ✅ 展示 −/+ 差异 |

写入被限制在库内、且禁止写 `.obsidian/`；`edit_note` 遇到多处匹配会拒绝（除非 `replace_all: true`）。

## 隐私与安全

- 笔记只以「你附加的上下文」发往你配置的端点；不经过任何第三方服务器。
- API Key 存 Obsidian 密钥库，不写 `data.json`。
- 写入工具默认「拒绝即不改」；只有打开 *自动批准写入* 才会跳过批准。
- Agent 不能执行 shell、不能随意抓 URL、不能碰库外文件。

## 常见问题

| 现象 | 处理 |
|---|---|
| `API key is invalid or missing (401)` | 重新粘贴 Key；确认「API 地址」与 Key 所属服务一致 |
| `Insufficient balance (402)` | 到 platform.deepseek.com 充值 |
| `Rate limited (429)` | 稍后重试；降低并发 |
| 无流式输出 / 一直转圈 | 公司代理？把「API 地址」换成可直连的网关 |
| R1 下工具不执行 | `deepseek-reasoner` 不支持工具调用，换 `deepseek-chat` |
| 回答没用到别的笔记 | 用 `@Notes/某笔记.md` 附加，或调大「上下文预算」 |

## 限制与路线

- 当前对话只在内存中（未落盘）；「新会话」会清空。
- 尚无 MCP、联网搜索、图片输入。
- 计划：会话落盘 `deepseek-scribe/sessions/`、提示词库、MCP 桥、费用估算。

## 开发

```bash
npm install
npm run build     # 中英键校验 + tsc + esbuild → main.js
npm run dev       # 监听构建
npm test          # 中英键校验 + 流式客户端/工具离线测试
node scripts/smoke-api.mjs     # 只测流式客户端
node scripts/smoke-tools.mjs   # 只测库内工具
```

## 许可证

MIT © 2026 rosswang。见 [LICENSE](LICENSE) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
