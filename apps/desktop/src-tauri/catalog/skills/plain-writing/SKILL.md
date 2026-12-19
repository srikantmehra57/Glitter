---
name: plain-writing
description: Rewrite text so it reads like a person wrote it — direct, specific and free of the tells of generated prose.
---

# Plain writing

Use this for replies, docs, PR descriptions, release notes, UI copy, or to
"unslop" a draft. The goal is text a busy reader trusts on first read.

## Rules

1. **Lead with the point.** The first sentence carries the answer, the decision
   or the outcome. Background comes after, if it is needed at all.
2. **Be specific.** Name the file, the number, the person, the date. Replace
   "significantly faster" with "from 1.8s to 400ms".
3. **Use plain words.** "Use", not "leverage". "Help", not "facilitate". "Start",
   not "commence". "Thorough", not "comprehensive", or drop the word.
4. **Short sentences, active voice.** One idea per sentence. Say who does what.
5. **Cut what does no work.** Preambles, restating the question, "it's worth
   noting", "in order to", "basically", and a closing paragraph that repeats the
   body.
6. **Format for the reader.** Headings and lists when someone will scan; prose
   when the reasoning matters. A table when comparing along the same columns.

## Tells to remove

- Vocabulary: delve, tapestry, testament, realm, landscape, robust, seamless,
  cutting-edge, game-changer, unlock, empower, elevate, navigate (figuratively),
  crucial, pivotal, vibrant, meticulous.
- Openers and closers: "Great question", "Certainly!", "I hope this helps",
  "Let me know if you have any other questions", "In conclusion".
- Shapes: "not just X, but Y"; "It's not X — it's Y"; lists that are always
  exactly three items; a bolded label on every bullet; em dashes in every
  sentence; rhetorical questions answered at once.
- Hedging and inflation: "arguably", "potentially", "may help to", stacked
  adjectives, praise of the reader or the idea.
- Decoration: emoji as bullets, exclamation marks, title-cased headings in
  running text.

## UI copy

Sentence case. Buttons are verbs naming the result ("Save changes", "Delete
project"). Errors say what happened and the next step, without blame. Empty
states say what will appear and how to add the first one. Keep the same word
for the same thing everywhere.

## Commit messages

Subject in the imperative, at most 72 characters, describing the effect ("Stop
duplicate rows after a retried import"). The body explains why and any
trade-off; the diff already shows what.

## Process

1. Read the draft once for meaning. Write its point in one sentence.
2. Put that sentence first. Delete everything that does not support it.
3. Sweep for the tells above, then read it aloud. Anything you would not say to a
   colleague, rewrite.
