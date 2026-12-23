---
name: draft-message
description: Draft, reply to, reword or polish a message that the user will send to other people, returned ready to copy and paste. Use when the user asks to draft or write a message, reply, comment, email, announcement, update or PR description for Slack, Teams, Jira, GitHub, Confluence, email or a similar channel, asks "how should I answer this", or says a text is too wordy, reads like AI or should sound human.
---

# Draft a message the user will send

Write the text the way a thoughtful colleague would type it, and return it ready to paste.

Only draft. Never post, send or publish as part of this skill; that needs its own request and approval. For a structured Jira ticket, or for copy in a company's brand voice, use the dedicated skill when one is installed and keep only the output rules below.

## Steps

1. Work out the channel, the reader, and what the reader should know or do afterwards. Read the thread, ticket or PR the user points to before answering it.
2. Use only facts from the user or from sources you checked. Never invent a cause, date, owner, promise or feeling. If a missing fact would change the message, ask one question. If it is minor, draft anyway and name the gap outside the block.
3. Draft it, run the check below, and fix what you find.
4. Return it in the output format.

## Style

- Start with the point or the request, then the context the reader needs. End at the last useful sentence.
- Give each sentence one job, usually in 12 to 25 words. Connect related facts with "so", "because", "which" or "while" instead of listing them as clipped sentences.
- Use plain, specific words and the terms the reader already uses. Do not coin names.
- Make a request explicit: who should do what, and by when if the user gave a date.
- Match the user's language, spelling, formality and "I" or "we". In a reply, match the thread.
- Keep every number, date, unit, name, link, identifier and quoted error exactly as given.
- Keep the user's level of certainty. "Probably" stays "probably".
- Keep it as short as the channel expects. A two-line reply needs no greeting, headings or bullets.
- Style modes for chat replies, such as caveman or other terse modes, do not apply inside the draft.

## Check before returning

Read it once as the recipient would, then fix:

| Symptom | Fix |
|---|---|
| Three or more clipped sentences in a row | Join the ones that belong together |
| A sentence over about 35 words, or with three numbers | Split it |
| Several bullets that each hold a fragment of one thought | One bullet or one sentence |
| Bullets of different grammatical shape | Same shape for every item |
| Preamble, recap or closing filler ("I hope this helps", "In other words") | Delete it |
| Press-release or inflated wording ("leverage", "seamless", "crucial") | Say what happens |
| Method, history or defence the reader did not ask for | Keep the one fact they need |
| "This", "that" or "it" with two possible meanings | Name the thing |
| A number without a unit or a comparison | Add it if known, otherwise name the gap outside the block |
| An acronym this reader may not know | Full name once, acronym in brackets |
| Em-dashes or stacked colons | Comma, semicolon or a new sentence |
| The same point made twice | Say it once |

Example. Before: "The import failed last night. The cause was an expired token. The token is renewed. Data is complete again. Let me know if you have any questions!"
After: "Last night's import failed because its token had expired. I've renewed it and the data is complete again."

## Formatting by channel

| Channel | Use |
|---|---|
| Slack, Teams, chat | Text that reads well even if nothing is rendered: short paragraphs, `-` bullets, backticks for code, bare URLs. No headings, tables, `**bold**` or `[text](url)` links |
| GitHub | GitHub Markdown. For a PR description, follow the repository's template |
| Jira, Confluence | Simple Markdown: headings only in long text, bullets, code blocks, links |
| Email | `Subject:` as the first line, then plain paragraphs without Markdown |
| Unknown | The chat rules |

Put a space after every bare URL, including one at the end of a line: pasting can drop the line break and merge the URL with the next line. When text about the link follows, keep it on the same line instead of starting a new one: `- Retry fix (ABC-12): https://example.com/pull/7 (stops the duplicate jobs, can be merged at any time)`. Never put punctuation directly after a URL.

Write `@name` only when the user asked to mention that person.

## Output

- Put the final text in one fenced `markdown` block that holds the message and nothing else: no label, quotes, commentary or signature the user did not ask for. If the message contains a code fence, use a longer outer fence (four backticks).
- Leave no placeholders. If one is unavoidable, write it as `[DATE]` and name it outside the block.
- Give one version unless the user asks for options. Put each separate message in its own block.
- Put assumptions, gaps and questions outside the block, in one or two lines. Skip them when there are none.
- After an edit request, return the whole message again, not only the changed part.
