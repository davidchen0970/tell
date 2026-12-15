# Contributing

How to write in this repository. Everything else has a different home: current
state is in [docs/STATUS.md](STATUS.md), decisions in [docs/DECISIONS.md](DECISIONS.md),
the wire contract in [docs/PROTOCOL.md](PROTOCOL.md), next steps in
[docs/ROADMAP.md](ROADMAP.md). This file only covers the rules for producing text.

It is written in English on purpose. It is the one English original in the tree: it
has no Chinese source because its subject is the rules for writing English here.

## Commit messages

Language: English, ASCII only, no exceptions. Where a message has to point at
user-visible wording, cite the identifier (`server_closing`, `invalid_name`) and link
to the section of `docs/PROTOCOL.md` that defines it. Do not paste the Chinese string.
One dead rule beats one rule with judgement calls, because the judgement is the part
that gets skipped at 1 a.m.

Subject:

```
<type>[(scope)]: <imperative summary>
```

- `type` is one of `feat fix docs test chore refactor perf build ci revert`. The
  list is closed: an area of the tree is a scope, not a type, so `scripts:` is
  written `feat(scripts):` and `fix(scripts):`
- scope is optional and names the area (`shared`, `server`, `web`, `e2e`,
  `plan`). Where an older message carried one, keep carrying it: a rewrite that
  drops a scope has lost information
- at most 72 characters including the scope, no trailing period
- describes the change, not the file that was touched

Body: why, not what. The bodies in this repository answer at least one of these, and
that is the standard:

- which alternative was rejected, and what would have gone wrong had it been taken
- which symptom this change prevents, described as the user would see it
- what is deliberately left undone, and where it plugs back in

Wrap body lines at 78 characters. Numbers, file paths, identifiers and constant names
are copied verbatim from the code; rounding them off or paraphrasing them turns a
record into an anecdote.

Enforcement:

- locally, via `.githooks/commit-msg`, enabled with `npm run setup:hooks`
- in CI, over the range that was just pushed

Both run `scripts/check-commits.mjs`, so there is one rule set rather than two.

Tests are titled in Chinese and stay that way. An English message refers to them by
their behaviour and their file, for example "the layering invariant in
`tests/protocol.test.ts`".

## Documentation language

The Chinese files are the source of truth. Every `*.en.md` file is a derived work and
says so in its first lines.

Two facts make this safe enough to keep:

1. `scripts/translations.json` records, for each English file, its Chinese source and
   a fingerprint of that source's content. The fingerprint lives in the map and never
   inside a document, for the same reason documents carry no commit hashes: a
   positional marker is not content, and it goes stale in silence.
2. `npm run check:docs` fails when the source has moved past the recorded fingerprint,
   and when the pair disagrees on section, table-row or list-item counts. A skipped
   section or a dropped table row is the hardest translation defect to spot by reading
   and the easiest to spot by counting.

After translating, run `npm run docs:stamp <english-file>`. If you decide to leave an
English file behind on purpose, run the same command: that makes "postponed" one
recorded decision instead of a slow drift nobody scheduled.

English documents are ASCII only. If a Chinese term is genuinely needed, link to the
section that defines it. English terminology is enforced by `scripts/check-text.mjs`,
which is the only place the English term list exists; this file deliberately does not
copy it.

## Fidelity when translating

A translation is done when all of the following survive the move:

- Every number, unit, path, identifier and constant name.
- Every rejected alternative together with its reason. A document that records the
  choice but not the road not taken has lost the part that stops the next reader from
  reopening it.
- Every trade-off stated as a trade-off. The reconnect rule prefers duplicates over
  silence; writing that as "we try not to lose messages" deletes the price someone
  agreed to pay and invites them to "fix" it by not resending at all.
- Every table row and list item. Compressing a table into prose is how limits go
  missing.

Do not soften, and do not summarise away the second half of a sentence.

Machine translation output is not committed. This is the same judgement the repository
already made about bulk glyph conversion: a batch tool may produce a suspect list, it
may not edit files in place. Bulk conversion in this project's history turned one legal
character into a wrong homophone twice, and that class of defect is invisible to the
person doing the converting.

## What the checks enforce

| Check | Command | What it catches |
| :--- | :--- | :--- |
| Text hygiene | `npm run check:text` | Variant spellings, simplified glyphs, commit hashes in docs, hand-copied numbers, dead links, English-term drift |
| Commit messages | `npm run check:commits` | Non-English messages, malformed subjects, over-long lines |
| Doc synchronisation | `npm run check:docs` | English files behind their Chinese source, structural drift between a pair |
| State freshness | `npm run check:status` | Numbers in `docs/STATUS.md` that no longer match the suites |
| Everything | `npm run check` | The three that inspect files, in one command |
