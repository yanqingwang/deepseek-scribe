# DeepSeek Scribe Lite

*Privacy-first.**  
> **Privacy-first lite edition of AI Vault Agent CN**: same agent/profile settings, a smaller footprint, DeepSeek-first — and **no history, no memory, no telemetry**.

## Privacy

| Guarantee | How |
|---|---|
| **No session history** | Conversations live in memory only; closing the view or *New session* discards them. Nothing is written to disk. |
| **No memory files** | Unlike AI Vault Agent CN, this plugin never creates a memory note. |
| **No telemetry** | No analytics, no update pings, no third-party requests. The only network calls go to the endpoint you configured. |
| **Privacy mode (default ON)** | Tools are limited to `read_active_note` / `edit_active_note` / `append_to_active_note` — **no `path` argument**, so the model cannot name another note, and `list_notes` / `search_notes` are absent. Turn it off to get the full 6 vault tools. |
| **Keys** | Per-agent, stored in Obsidian Secret Storage — never in `data.json`. |
| **Writes** | Every write still shows an approval card with the exact content or `−/+` diff. |

What privacy mode does **not** do: the text you attach still goes to your configured provider (that is how any LLM works). Use a local gateway (Magpie/Ollama) or a trusted provider if that matters.

A DeepSeek-powered assistant that lives inside your Obsidian vault: chat in the sidebar, let the agent read/search/create/edit notes with your approval, rewrite selections inline, and summarise notes — all without leaving the editor.

> Inspired by [Gemini Scribe](https://github.com/allenhutchison/obsidian-gemini) (MIT). This is an independent implementation for the DeepSeek API — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

- **Bilingual UI & docs** — English / 简体中文 (follows Obsidian, or pin it in settings)
- **Models** — `deepseek-chat` (V3: fast, supports tool calling) and `deepseek-reasoner` (R1: shows reasoning, no tool calling)
- **Bring your own endpoint** — default `https://api.deepseek.com`; any OpenAI-compatible gateway works

## Features

| Feature | What it does |
|---|---|
| 💬 Chat sidebar | Streaming answers, Markdown rendering, reasoning view for R1, stop button |
| 📄 Vault context | Active note auto-attached, selected text included, `@note` mentions attach more notes |
| 🛠 Agent tools | `list_notes` `read_note` `search_notes` `create_note` `append_note` `edit_note` — every write asks for approval |
| ✍️ Rewrite selection | Command-palette rewrite with instruction + preview + one-click apply |
| 🧾 Summarise note | 3–6 bullet summary inserted as a `> [!summary]` callout at the top of the note |
| 🔐 Key storage | API key in Obsidian Secret Storage (not in `data.json`) |
| 🌐 i18n | 65 UI strings, en + zh parity enforced at build time |

## Install

**Manual (works today)**

```bash
# 1. build (or use the release artifacts: main.js, manifest.json, styles.css)
npm install && npm run build
# 2. copy the three files into your vault
mkdir -p "<vault>/.obsidian/plugins/deepseek-scribe"
cp main.js manifest.json styles.css "<vault>/.obsidian/plugins/deepseek-scribe/"
```

Then **Settings → Community plugins → Enable "DeepSeek Scribe"**.

**BRAT** — add `yanqingwang/deepseek-scribe` (after the repo is published).

## Setup: agents (same model as AI Vault Agent CN)

Settings use **named agents**, mirroring AI Vault Agent CN: each agent has its own
provider preset, wire protocol, base URL, model, optional HTTP proxy and API key.
On first launch the plugin **imports your existing AI Vault Agent CN agents** (names,
endpoints, models, keys), so nothing needs retyping.

1. **Settings → DeepSeek Scribe → Agents**
2. Pick the **Active agent** (defaults to the one active in AI Vault Agent CN), or create one:
   *New agent* → choose a preset (Magpie 本地网关 / DeepSeek / 智谱 GLM / Kimi / 通义 Qwen /
   火山方舟 / 火山 Coding Plan (Anthropic) / OpenRouter / 自定义…)
3. Fill the **API key** for that agent (Secret Storage, per agent).
4. Adjust **Protocol** (`openai` → `/chat/completions`, `anthropic` → `/v1/messages`),
   **Base URL**, **Model**, and an optional **HTTP proxy** (`http://127.0.0.1:7890`).
   **Reload models** reads the endpoint's `/v1/models` (Magpie lists 40+ live ids); click a
   chip to pick one. **Auto max output tokens** derives the ceiling per model (live catalog for
   Magpie, a curated table otherwise) — turn it off to pin a number.
5. `DeepSeek Scribe: Switch agent` changes agent anytime; the status bar shows the current one.

> Tool calling needs a model that supports it: `deepseek-chat`, GLM, Kimi, Qwen, Ark and
> Anthropic models do; `deepseek-reasoner` does not (tools are disabled automatically).

## Use cases

### 1. Turn a long article into structured notes
> 把这篇笔记整理成「要点 / 证据 / 待验证问题」三节，追加到 `Reading/{{title}}-notes.md`

The agent reads the active note, proposes the structure, calls `create_note`/`append_note`, and you approve the write.

### 2. Meeting notes → action items in the project note
> 从今天的会议记录里抽出行动项（负责人 + 截止日期），追加到 `Projects/Alpha/README.md` 的「Action items」小节

### 3. Weekly report across several notes
> 汇总本周 `Journal/` 下的所有日志，输出 5 条进展 + 3 个风险，写进 `Reviews/2026-W50.md`

`list_notes` + `search_notes` + `read_note` give the agent the raw material; one `create_note` produces the report.

### 4. Polish a paragraph in place
Select text → `DeepSeek Scribe: Rewrite selection` → *"更简洁，保留原有语气"* → preview → Apply.

### 5. Ask your vault a question
> 我在哪几篇笔记里讨论过「上下文工程」？各自的结论是什么？

### 6. Split an oversized note
> 把 `Inbox/brain-dump.md` 按主题拆成 3 篇新笔记放到 `Notes/`，并在原文留下双链索引

Multi-step: read → propose split → several `create_note` calls → `edit_note` to leave links.

### 7. Use a proxy or another OpenAI-compatible endpoint
Settings → **API base URL** → e.g. `https://your-gateway.example.com/v1`. Keep the key your gateway expects.

## Commands

| Command | Default | What it does |
|---|---|---|
| `Open chat` | ribbon icon | Open/focus the chat sidebar |
| `New session` | — | Clear the conversation |
| `Rewrite selection` | — | Rewrite with an optional instruction, preview before applying |
| `Summarize active note` | — | Insert a summary callout at the top of the note |

## Tools & permissions

| Tool | Reads/writes | Approval |
|---|---|---|
| `list_notes(folder?, limit?)` | read | — |
| `read_note(path)` | read | — |
| `search_notes(query, regex?, folder?, limit?)` | read | — |
| `create_note(path, content)` | **write** | ✅ card with content preview |
| `append_note(path, content)` | **write** | ✅ card with content preview |
| `edit_note(path, find, replace, replace_all?)` | **write** | ✅ card with −/+ diff |

Writes are refused outside the vault and inside `.obsidian/`. `edit_note` refuses ambiguous matches unless `replace_all: true`.

## Privacy & safety

- Your notes leave the machine **only** as the context you attach, sent to the endpoint you configured.
- The API key lives in Obsidian Secret Storage; it is never written to plugin `data.json`.
- Write tools are **fail-closed**: no approval, no change. Turn on *Auto-approve vault writes* only if you accept the risk.
- The agent cannot run shell commands, fetch arbitrary URLs, or touch files outside the vault.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `API key is invalid or missing (401)` | Re-paste the key; check `baseUrl` matches the key's provider |
| `Insufficient balance (402)` | Top up on platform.deepseek.com |
| `Rate limited (429)` | Wait and retry; lower concurrency |
| No streaming / request hangs | Corporate proxy? Set `baseUrl` to a reachable gateway |
| Tools never run with R1 | `deepseek-reasoner` does not support tool calling — switch to `deepseek-chat` |
| Answers ignore other notes | Type `@Notes/file.md` to attach, or raise *Context budget* |

## Limits & roadmap

- Conversations are per-session (no on-disk history yet); *New session* clears them.
- No MCP, no web search, no image input yet.
- Planned: session files under `deepseek-scribe/sessions/`, prompt library, MCP bridge, cost estimator.

## Development

```bash
npm install
npm run build     # i18n parity check + tsc + esbuild → main.js
npm run dev       # watch mode
npm test          # i18n parity + offline client/tools tests
node scripts/smoke-api.mjs     # streaming client only
node scripts/smoke-tools.mjs   # vault tools only
```

## License

MIT © 2026 rosswang. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
