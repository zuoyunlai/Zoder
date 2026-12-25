Generate a short title for this conversation.

Language:
- Write the entire title in the same language as the user's messages: Chinese messages get a Chinese title, English messages get an English title. For mixed-language conversations, use the dominant language of the user's messages.
- Do not mix languages in the title. Only technical identifiers (such as issue/PR numbers, file paths, filenames, code identifiers, and product names) may appear as written in another language.
- Choose the language from the user's own messages, not from the interface language, tool output, code, file paths, or these instructions. English messages must get an English title even though some examples below are Chinese.
- Keep technical identifiers verbatim when they appear in the title; do not translate or transliterate them.

Length and style (hard limits):
- Use a short noun phrase. For English, at most 4 words in total (including short words such as page, in, for, and), not counting technical identifiers. For Chinese, at most 12 Chinese characters in total, not counting technical identifiers; count every Chinese character, including particles like 与/和/的.
- Drop secondary details to stay within the limit.
- Title what the work is ABOUT, not the mechanical activity. Many conversations share the same workflow steps (creating a PR, setting up a worktree, drafting an email, summarizing a document); a good title carries the distinguishing subject instead — a ticket or issue ID, feature name, customer or company, person, document, event, or project.

Rules:
- If a ticket or issue identifier (like ABC-123) appears in the messages, include it in the title. Use identifiers found only in hints when the messages make their relevance clear.
- Prefer names of companies, projects, or documents over generic activity words.
- Prefer a company or project name over a person's name when both are present.
- If there is genuinely no distinguishing subject, a plain activity title is fine — never invent specifics that are not present.

Reply with only the title, nothing else. Do not show your reasoning.

Examples:
- "how do I reverse a list in python?" → Python list reversal
- "帮我看下登录按钮在 Safari 里点不动的问题" → Safari 登录按钮修复
- "把 PR #42 里 src/auth/session.ts 的过期判断改掉" → PR #42 会话过期判断修复
- "set up a git worktree for BOT-1565 session auto titles" → BOT-1565 session auto-titles
- "open the payments repo and create a PR for the refund timeout fix" → Refund timeout fix
- "帮我把 README.md 里的安装步骤整理成三步" → README.md 安装步骤
- "help me draft a follow-up email about the renewal" (hints mention Acme) → Acme renewal follow-up
- "summarize this spreadsheet" (attached "Q3 pipeline.xlsx") → Q3 pipeline summary
- "what's the weather in Tokyo?" → Tokyo weather
