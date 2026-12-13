/** Prompt assembly: system instructions + the context block sent with every turn. */
import type { Lang } from './i18n';
import { t } from './i18n';

export interface ContextInput {
	activePath: string | null;
	activeText: string | null;
	selection: string | null;
	attachments: { path: string; text: string }[];
	maxChars: number;
	lang: Lang;
}

export function buildSystemPrompt(lang: Lang, extra: string): string {
	const base = lang === 'zh' ? ZH_SYSTEM : EN_SYSTEM;
	const trimmed = extra.trim();
	return trimmed ? `${base}\n\n## 用户附加指令 / User instructions\n${trimmed}` : base;
}

const EN_SYSTEM = `You are DeepSeek Scribe, an assistant living inside the user's Obsidian vault.
- The vault is Markdown. You can read, search, create and edit notes with the provided tools.
- Always reply in the language the user writes in. Keep answers compact and concrete; prefer bullet points for procedures.
- Before changing a note, say in one line what you are about to change, then call the tool. Writes require the user's approval and may be rejected.
- Cite the notes you used by their vault path, e.g. \`Projects/Roadmap.md\`.
- Never invent note content: if you have not read a note, read it first with read_note or search_notes.
- If a request is ambiguous, ask one short clarifying question instead of guessing.`;

const ZH_SYSTEM = `你是 DeepSeek Scribe，一个运行在用户 Obsidian 笔记库里的助手。
- 笔记库是 Markdown。你可以用提供的工具读取、搜索、创建和编辑笔记。
- 始终用用户使用的语言回答。答案要简短具体；步骤类内容优先用列表。
- 修改笔记前，先用一句话说明你要改什么，再调用工具。写入需要用户批准，也可能被拒绝。
- 引用用到的笔记时给出库内路径，例如 \`Projects/Roadmap.md\`。
- 不要凭空编造笔记内容：没读过的笔记先用 read_note 或 search_notes 读。
- 需求含糊时，先问一个简短的澄清问题，不要猜。`;

export function buildContextBlock(input: ContextInput): string {
	const parts: string[] = [];
	let remaining = Math.max(2_000, input.maxChars);

	const take = (text: string): string => {
		if (text.length <= remaining) {
			remaining -= text.length;
			return text;
		}
		const slice = text.slice(0, Math.max(0, remaining));
		remaining = 0;
		return `${slice}\n${t(input.lang, 'chat.truncated')}`;
	};

	if (input.activePath && input.activeText) {
		parts.push(`<active_note path="${input.activePath}">\n${take(input.activeText)}\n</active_note>`);
	}
	if (input.selection && input.selection.trim()) {
		parts.push(`<selection>\n${take(input.selection)}\n</selection>`);
	}
	for (const file of input.attachments) {
		if (remaining <= 0) break;
		parts.push(`<note path="${file.path}">\n${take(file.text)}\n</note>`);
	}
	if (!parts.length) return '';
	return `Context from the user's vault:\n\n${parts.join('\n\n')}`;
}

export const REWRITE_SYSTEM = `You are a careful editor. Rewrite the user's text according to their instruction.
Return ONLY the rewritten text, with the same formatting style (Markdown preserved). No preface, no explanations.`;

export const SUMMARY_SYSTEM = `You summarise notes for a knowledge base. Write 3–6 bullet points capturing the key claims, decisions and open questions.
Match the language of the note. Return only the bullets, starting each line with "- ".`;
