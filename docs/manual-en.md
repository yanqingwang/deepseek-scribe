# DeepSeek Scribe — Manual

Version 0.1.0 · Applies to Obsidian 1.7.2+ · [中文手册](manual-zh-CN.md)

## 1. Concepts in 60 seconds

| Concept | Meaning |
|---|---|
| **Session** | One conversation in the sidebar. Lives in memory; *New session* clears it. |
| **Context** | What is sent with each message: active note, selection, `@`-mentioned notes, truncated to *Context budget*. |
| **Turn** | One message → up to 6 model rounds (a round may call tools, then continue). |
| **Tool call** | The model asking the plugin to read/search/write. Reads run immediately; writes show an approval card. |
| **Approval** | A card with the exact content or `−/+` diff. Approve = apply; Reject = the model is told it was rejected and can adapt. |

## 2. First run

1. **Key** — Settings → DeepSeek Scribe → *DeepSeek API key*.
2. **Model** — `deepseek-chat` (default) or `deepseek-reasoner`.
3. **Open** — ribbon icon or `Open chat`.
4. **Ask** — `总结当前笔记，给出 3 条可执行建议`.

Expected: the sidebar streams an answer; the status line shows the message count.

## 3. Settings reference

### 3.1 Agents

The settings mirror **AI Vault Agent CN**: a list of named agents, each with its own provider,
protocol, endpoint, model, proxy and key. On first launch the plugin imports the agents already
configured in `.obsidian/plugins/vault-agent/data.json` (names, base URLs, models, keys; the
active agent carries over). Each imported agent gets a fresh id and its key moves into Secret
Storage on the next save.

| Control | What it does |
|---|---|
| Active agent | Which agent answers. Also shown in the status bar and the chat badge. |
| New agent | Create from a provider preset (Magpie / DeepSeek / GLM / Z.ai / Kimi / Qwen / Ark / Ark Coding (Anthropic) / Hunyuan / OpenRouter / 自定义). |
| Duplicate / Delete | Copy the current agent (handy for trying another model) or remove it (the last one cannot be deleted). |

### 3.2 Per-agent fields

| Field | Notes |
|---|---|
| Name | Shown in the agent dropdown and the chat header badge. |
| Provider preset | Fills protocol + base URL + first model; the hint explains that provider's quirks. |
| Protocol | `openai` → `POST {base}/chat/completions`; `anthropic` → `POST {base}/v1/messages` (Claude, 火山 Coding Plan). |
| API base URL | No trailing `/chat/completions` or `/v1/messages`. |
| Model | Free text or **Reload models** → chips from the endpoint's `/v1/models` (Magpie: 40+ live ids; unknown current id is replaced by the gateway's `auto/…` route). `deepseek-chat` supports tools, `deepseek-reasoner` does not. |
| Auto max output tokens | On by default: the ceiling comes from the live catalog (Magpie `max_output_tokens`, groups take the smallest member) or the curated table (e.g. `deepseek-chat` 8192, `deepseek-v4` 384000, `glm-4.6` 128000). Off → the fixed number below the toggle is sent. |
| API key | Per-agent, stored as `deepseek-scribe-key:<agent id>` in Secret Storage. |
| HTTP proxy | Optional, desktop only (`http://127.0.0.1:7890`). http targets are forwarded, https targets tunnelled with CONNECT. |

### 3.3 Global settings

| Setting | Default | Notes |
|---|---|---|
| Temperature | 1.0 | Per agent. Lower for extraction, higher for ideation. |
| Max output tokens | 4096 | Per agent. |
| Context budget (chars) | 12000 | Total note text per request. |
| Attach active note | on | Adds the open note. |
| Include selected text | on | Adds the editor selection. |
| Auto-approve vault writes | **off** | Removes the approval gate — only if you accept the risk. |
| Interface language | Auto | Auto / English / 简体中文. |
| Extra system instructions | empty | Tone/language/house rules, appended to the system prompt. |

### 3.4 Switching agents

Command palette → `Switch agent` (fuzzy list of agents). The chat keeps its history; only the
provider/model changes. Useful pattern: Claude/GLM for writing, `deepseek-reasoner` for hard
reasoning, Ark Coding Plan for code-heavy edits.

## 4. Use-case handbook

### 4.1 Literature → structured notes
**Prompt**
```
把当前笔记整理成三节：① 核心论点 ② 证据与出处 ③ 我还没想清楚的问题。
每节用项目符号，保留原文链接；结果追加到 Reading/《书名》-笔记.md
```
**What happens** — reads the active note → proposes structure in one line → `append_note` (approval card) → you approve.
**Tips** — if the note is long, raise *Context budget* to 20000; ask for `cite the line numbers` to keep it grounded.

### 4.2 Meeting notes → action items
**Prompt**
```
从当前笔记提取行动项，输出 Markdown 表格：| 事项 | 负责人 | 截止 | 依据原文 |
然后把表格追加到 Projects/Alpha/README.md 的「Action items」小节。没有的字段写「未指定」。
```
**Why** — needs `read_note` + `append_note`; the approval card shows exactly the table appended.

### 4.3 Weekly review across notes
**Prompt**
```
阅读 Journal/ 下本周（周一至周日）的日志，先 list_notes 再逐篇读。
输出：5 条进展、3 个风险、下周 3 个优先事项。写入 Reviews/{{YYYY}}-W{{WW}}.md，若存在则追加。
```

### 4.4 Inline polish
Select a paragraph → `Rewrite selection` → instruction `更简洁、去掉套话、保留数字` → **Preview** → **Apply**.
**Tips** — the modal returns only the rewritten text, so formatting (lists, bold) survives.

### 4.5 Vault Q&A
```
我在哪里讨论过「上下文工程」？分别给出笔记路径、结论、以及相互矛盾的地方。
```
**Why it works** — `search_notes` returns `path:line: text`; the model cites paths.

### 4.6 Restructure a messy note
```
把 Inbox/brain-dump.md 按主题拆成 3 篇：Notes/主题A.md、Notes/主题B.md、Notes/主题C.md。
每篇保留原文措辞，开头写一句摘要。最后在原文顶部加一个「已拆分 →」的双链列表。
```
**What happens** — 3 × `create_note` + 1 × `edit_note`; four approval cards.

### 4.7 Summary callout
`Summarize active note` → a `> [!summary]` block lands under the frontmatter.
**Use** — for long reference notes; Obsidian renders it collapsed.

### 4.8 Chinese-first writing
Set *Extra system instructions*: `用简体中文回答；不要客套；术语保留英文原词（如 Agent、Skill）。`

## 5. Prompt cookbook

| Goal | Prompt |
|---|---|
| Tighten prose | `压缩到原来的 60%，删掉形容词，保留所有数字和引用` |
| Extract entities | `列出文中的人物/公司/概念，各一句说明，输出表格` |
| Compare notes | `对比 A.md 与 B.md 的结论差异，用表格给出「一致/冲突/缺失」` |
| Generate questions | `基于本笔记出 8 个由浅入深的复习问题，附答案提纲` |
| Build index | `为 Notes/ 下每篇笔记写一句摘要，汇总成 Notes/index.md` |
| Convert format | `把这份大纲展开成 800 字的初稿，保持三级标题结构` |
| Fact-check | `标出文中所有事实性断言，按「可验证/需来源/存疑」分类` |
| Meeting follow-up | `给每个行动项写一封 80 字的跟进消息草稿` |

## 6. Tools reference

**`list_notes(folder?, limit?=100)`** → newline-separated paths. Use to discover before reading.
**`read_note(path)`** → note text, truncated at 20k chars.
**`search_notes(query, regex?, folder?, limit?=40)`** → `path:line: text` lines.
**`create_note(path, content)`** → fails if the file exists (use append/edit).
**`append_note(path, content)`** → appends verbatim; add your own `\n\n` if needed.
**`edit_note(path, find, replace, replace_all?)`** → exact-match replace; multiple matches require `replace_all`.

Failure modes are returned to the model as text (e.g. *"The text to replace was not found"*), so it can correct itself instead of crashing.

## 7. Security model

> **Privacy mode (this edition's default).** Tools shrink to `read_active_note`, `edit_active_note`, `append_to_active_note`; none takes a `path`, so the model cannot address another note, and there is no vault-wide search or listing. No session files, no memory note, no telemetry. Turn it off in **Settings → Privacy** when you want the full six vault tools.

- **Least data** — only attached context leaves the machine.
- **Fail-closed writes** — no approval card, no change; a rejected tool returns `Rejected by user`.
- **Scope** — paths are vault-relative; `..` and `.obsidian/` are refused.
- **No shell / no arbitrary URL fetch** — the tool surface is exactly the six functions above.
- **Key** — Secret Storage; excluded from `data.json`.

## 8. Troubleshooting flow

1. **No answer at all** → is the key set? status line says what failed.
2. **401** → key/provider mismatch; check *API base URL* (some gateways need `/v1`).
3. **402 / 429** → account balance / rate limit.
4. **Hangs** → proxy or firewall; test with `curl -X POST <baseUrl>/chat/completions -H "Authorization: Bearer $KEY" -d '{"model":"deepseek-chat","messages":[{"role":"user","content":"hi"}]}'`.
5. **Tools ignored** → model is `deepseek-reasoner` (no tool support) or model returned plain text without calling.
6. **Wrong note attached** → the sidebar follows the *active* file; click into the note first, or use `@`.

## 9. Cost & performance

- Each turn sends the system prompt + history + context. Long chats cost more: start a *New session* for a new task.
- Keep *Context budget* at 8–12k for chat, 20k for summarisation.
- `deepseek-chat` is the cheaper default; use `deepseek-reasoner` only for hard reasoning.
- Cheap pattern: `search_notes` first, then `read_note` only the hits.

## 10. Architecture (for contributors)

```
src/main.ts      plugin, settings, commands, rewrite modal, summary insertion
src/chatView.ts  sidebar UI: bubbles, tool cards, approval cards, streaming
src/api.ts       DeepSeek SSE client (text + reasoning + tool-call deltas)
src/tools.ts     six vault tools, path guards, approval plumbing
src/prompts.ts   system prompt, context block, rewrite/summary prompts
src/settings.ts  settings schema + settings tab
src/i18n.ts      en/zh dictionaries (parity checked at build)
```

Extension points: add a tool in `toolDefs` + `runTool`; add a command in `main.ts`; add a UI string in both dictionaries.
