# Voting types for Planning Poker

Each folder here adds one voting type to Planning Poker. A voting type is a single JSON file,
`<id>/kind.json`, that says what people choose between, how the choices are shown, and how the
result is summed up. There is no code in a voting type: the app reads the file and draws the
ballot, the results and the history itself.

## Try it in your own team first

You don't need the repository to use a voting type in your own teams. In Planning Poker, open
the account menu, then **My voting types**, then **New voting type**. Paste the JSON: the editor
runs the same check as below and shows a preview. Save it and turn it on for the teams where
you're the owner or an admin; their rooms offer it straight away, and your later edits reach
them from the next round. When a voting type should be available to every team, send its JSON
(**Copy JSON** in My voting types) to the repository owner, who adds it here.

## What goes in a `kind.json`

**Everything a `kind.json` may contain is described in
[`../kind-skill/SKILL.md`](../kind-skill/SKILL.md)**: every field, the limits, worked examples,
and what a voting type can't do. It is written so you can hand it to an AI assistant as it is
("read this, then give me the JSON for …"), also to one that can't see this repository.

## The rules

The check script enforces these:

1. The folder holds this `README.md` and one folder per voting type. Each of those holds exactly
   one file, `kind.json`. No other files, no subfolders, no symlinks.
2. The folder's name is the voting type's `id`: 2 to 32 characters, lowercase letters, digits
   and dashes, starting with a letter (`triage`, `smaller-than-5`). `points` is the core
   voting type; its id is taken. Names starting with `custom-` are taken too:
   the app gives that prefix to voting types people save in My voting types.
3. `kind.json` must pass the check below.
4. A `kind.json` may be at most 4096 bytes. A game (a voting type whose `script` has `scenes`)
   may be at most 32 KiB, measured with all whitespace removed (`JSON.stringify`), because
   Biome pretty-prints the file: run `pnpm run lint:fix` from the root after adding one.

Two things to keep stable once a voting type is in use, because rooms and their history refer to
them:

- **The `id`.** Renaming the folder makes it a different voting type.
- **Option `value`s.** A value is what gets stored as someone's vote. Change a `label` whenever
  you like, but never reuse a `value` for a different meaning.

## Games

A voting type may be a game: a `script` with variables, dice and scenes that the room plays
one round at a time, all in the one `kind.json`. The skill's "Scripted kinds (games)" section
says how to write one; the design and the server's side are in
[`docs/planning-poker/scripted-kinds.md`](../../../docs/planning-poker/scripted-kinds.md).
`dungeon-standup` is the worked example.

## Check your work

From the repository root, with Node 22.18 or newer. Nothing needs to be installed:

```bash
node apps/planning-poker/scripts/check-plugins.ts
```

It prints `Plugin kinds: 7 OK (…)`, or one line per problem, for example:

```
✗ plugins/triage/kind.json: options[1].label must be 1 to 40 characters, no outer spaces
✗ plugins/triage/kind.json: the kind has an unknown key "colour"
```

The same check runs in CI.

## Try it

This needs `pnpm install` at the repository root once.

```bash
pnpm --filter planning-poker dev      # then open http://localhost:4200
```

Open a quick room and pick your voting type next to Point voting. To see how it behaves with
several people, open the same room in a second browser window.

The tests that play a round of every voting type in this folder:

```bash
pnpm --filter planning-poker run test:app --watch=false --include src/app/kinds/contract.spec.ts
pnpm --filter planning-poker run e2e   # in a real browser (needs Playwright's Chromium)
```

## Where a voting type shows up

Voting types from this folder are built-in voting types, shown just like Point voting. Once it is
merged and deployed, the voting type is on offer in every room at once: every
quick room, and every team room whose team hasn't turned it off. A team's owner and admins can
turn each one off for their team. The owner can switch one off everywhere, in the app's own code
(`DISABLED_KINDS` in `src/app/shared/kind-room.ts`); that can't be done from this folder.

## When an idea doesn't fit

A voting type is one answer per person per round, picked from a list. It can't bring its own
code, HTML, styles or images, and it can't change the room around the ballot. If what you have
in mind needs more, don't work around it here: open an issue for the owner describing the voting
type. New abilities are added to the app once and then become available to every voting type in
this folder.

## The voting types in this folder

| Folder               | What it shows                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `planning-poker-100` | A deck with a "?" card and an optional ticket link; average and confetti.                                             |
| `smaller-than-5`     | Options with weights and a default answer.                                                                            |
| `triage`             | Icons, answers visible as they are given, the most chosen option as the result.                                       |
| `poll`               | A question and options typed in by the room, results per option, an optional anonymous round.                         |
| `smaller-or-poker`   | Two stages: a first question that closes by itself and isn't recorded, then `smaller-than-5` or `planning-poker-100`. |
| `confidence`         | A time-boxed check: a countdown someone starts, closing early once everyone is confident.                             |
| `dungeon-standup`    | A game: a 15-minute team dungeon crawl with variables, dice and self-starting countdowns, in 38 scenes.               |
