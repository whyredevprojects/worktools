---
name: voting-kind
description: Writes the kind.json for a Planning Poker voting type. Use when someone describes a new voting type, voting kind, estimation game or poll idea for Planning Poker and wants the JSON for it ("give me the JSON for idea X"), or wants an existing kind.json changed, checked or explained.
---

# Planning Poker voting types (schema 1)

A voting type (a "kind") is one JSON file. Planning Poker draws the ballot, the results and the
history from that file; a kind has no code of its own. This page is the whole contract. You
don't need the repository to write a kind.

## Your job

1. Turn the idea into **one** `kind.json`. Ask a question only when two readings would give
   different files and neither is the obvious default. Otherwise decide, and say what you assumed
   in a line or two.
2. Use only the keys and values on this page. The check refuses everything else, so never invent
   a field. If the idea needs something listed under [What a kind can't do](#what-a-kind-cant-do),
   say so plainly: give the closest kind that does work, say what it leaves out, and name the
   missing part as a **core change request** for the app's owner.
3. Answer with the complete JSON in one `json` block first, then how to use it, in this order:
   - **In your own teams, now.** In Planning Poker open the account menu, then My voting types,
     then New voting type. Paste the JSON, check the preview, Save, and choose the teams to turn
     it on in. You can use it in your quick rooms right away; turning it on for a team needs an
     owner or admin there. You can change it any time.
   - **For every team.** Send the JSON to the app's owner, who adds it to the repository as
     `apps/planning-poker/plugins/<id>/kind.json`.

   Lead with the first route. Give the second in full (the path, and how to check and try it:
   [In the repository](#in-the-repository)) only when the person asks for the type to be in the
   repository or available to everyone.

   An idea with stages needs one JSON per stage that doesn't exist yet. In the app, save the
   later stages first and turn on only the first one. Every other idea is exactly one JSON,
   games included: a [game](#scripted-kinds-games) carries all its scenes in one file.

### In the app

My voting types checks the JSON as you type, with the same check the repository runs, and shows
the same problems. Its preview plays a round with three voters, so there is nothing to run
locally. Save, then turn it on in your teams; editing it later changes it there from the next
round.

### In the repository

For the app's owner, adding a kind to the repository:

- **Check**, from the repository root (Node 22.18 or newer, nothing to install):
  `node apps/planning-poker/scripts/check-plugins.ts`. It prints `Plugin kinds: N OK (…)` or one
  line per problem. The same check runs in CI.
- **Try**: `pnpm install` once, then `pnpm --filter planning-poker dev`. Open
  http://localhost:4200, open a quick room and pick the voting type. Once merged and deployed, a
  voting type is on offer in every room straight away (a team can turn it off for its rooms).

## The file

- A kind has two homes. In the app, the `id` only has to be unique among your own voting types.
  In the repository, there is one folder per kind, holding only `kind.json`, and the folder's
  name is the kind's `id`.
- `id` matches `^[a-z][a-z0-9-]{1,31}$`. In both homes `points` and ids starting with `custom-`
  are taken.
- UTF-8 JSON. The file's size and the number of kinds are capped: see [Limits](#limits).
- Once a kind is in use, never change its `id` and never give an option `value` a new meaning.
  Titles, labels, icons and prompts may change freely.

## Fields

A key that isn't listed is an error, at every level. "Text" is a string with no space at its
start or end; how long it may be is under [Limits](#limits).

### The kind

| Key |  | Value |
| --- | --- | --- |
| `schema` | required | `1` |
| `id` | required | The folder's name. |
| `title` | required | Text. The name on the picker and in the history. |
| `prompt` | required | Text, may be `""`. Shown above the ballot. `{key}` is replaced by what the room typed into the `text` setting `key`. |
| `options` | required | What people choose between: a list of [options](#an-option), or `{ "fromSetting": "<key>" }` to use what the room typed into the `list` setting `key`. |
| `ballot` | required | `"cards"`: a deck, for labels of a few characters. `"radios"`: a list, for anything longer. |
| `visibility` | required | `"hidden"`: answers show when the round is revealed. `"live"`: each answer shows next to its voter's name as soon as it is given. |
| `results` | required | An object: see [results](#results). |
| `settings` | optional | A list of [settings](#a-setting): what the room fills in for a round. Default: none. |
| `reclickClears` | optional | `true`: choosing your chosen card again takes the answer back. Cards only. Default: `false`. |
| `defaultValue` | optional | The `value` of one of the listed options. When the round closes, every voter (see [How a round goes](#how-a-round-goes)) who hasn't answered counts as this. Not with `fromSetting`. Default: they don't count. |
| `anonymous` | optional | `{ "whenSetting": "<key>" }`, naming a `checkbox` setting. While it is ticked nobody is shown who chose what: not in the results and not in the history, which keep only the counts. Needs `"visibility": "hidden"`. Default: never. |
| `closeWhen` | optional | `"all-answered"`: the round closes by itself once every voter has answered. `{ "all": "<value>" }`: it closes by itself once every voter has answered that, the `value` of one of the listed options (otherwise someone presses Reveal, or the `timer` runs out). Who the voters are, and when this is checked: see [How a round goes](#how-a-round-goes). Default: someone presses Reveal. |
| `timer` | optional | `{ "seconds": N }`, a whole number of seconds from `timerMin` to `timerMax` (see [Limits](#limits)). The ballot stays locked until someone in the room presses Start; then everyone sees the countdown, and when it runs out the round closes by itself, with `defaultValue` for whoever hasn't answered. Reveal still closes it early. Needs `closeWhen`. With `"autostart": true` (not with `settings`) nobody presses Start: the countdown starts by itself as soon as the round is being voted on and someone is in the room, and `seconds` may be as short as `autostartMin`. Default: no countdown. |
| `record` | optional | `false`: the round isn't saved to the history. Default: it is. |
| `next` | optional | A list of [rules](#a-next-rule) for what to play after the round closed by itself or its `timer` ran out (not after Reveal). Needs `closeWhen`. Not with `script`. Default: none. |
| `script` | optional | Makes the kind a game: variables, dice and scenes. See [Scripted kinds (games)](#scripted-kinds-games). Default: none. |

### An option

A listed kind has at least 2 options.

| Key |  | Value |
| --- | --- | --- |
| `value` | required | Text, unique in the kind. The stored answer; nobody sees it. Short and stable: `"fits"`, `"5"`. |
| `label` | required | Text. What people see. |
| `icon` | optional | One emoji, shown before the label. |
| `weight` | optional | A number: what the option is worth in an average. Leave it out for "?", "not sure" and the like. |

### Results

| Key |  | Value |
| --- | --- | --- |
| `layout` | required | `"per-person"`: each answer next to its voter. `"per-option"`: that, plus a row per option with its count and its voters. |
| `stat` | required | The result line. `"mean"`: the average of the chosen options' `weight`, as `Avg: 5.3`; options without a weight are skipped, and at least one listed option must have one. With `"mean"`, whoever presses Reveal gets the average copied to their clipboard, and the result has a copy button. `"mode"`: the most chosen option, as `🟢 Fits (3 of 5)` or `Tie: A, B (2 each)`. `"none"`: only `5 votes`. |
| `celebrate` | optional | `"unanimous"`: confetti when at least two people answered and all agree (for those in the room as it is revealed, not for someone who opens it later). In a kind with weights, answers without a weight are ignored for this. Default: no confetti. |

### A setting

Settings are a small form above the ballot. Anyone in the room can fill it in until the round is
revealed, except while a `timer`'s countdown runs (it is locked then); New Round empties it.
Until every required setting is filled in, nobody can answer and nobody can press Reveal.

| Key |  | Value |
| --- | --- | --- |
| `key` | required | A camelCase name matching `^[a-z][a-zA-Z0-9]{0,23}$`, unique in the kind. |
| `label` | required | Text. |
| `type` | required | `"text"`, `"url"`, `"list"` or `"checkbox"`. |
| `optional` | `text`, `url` | `true`: may stay empty. Default: nobody can answer until it is filled in. |
| `placeholder` | `text`, `url` | Text shown in the empty field. |
| `min`, `max` | `list`, both required | Whole numbers, 1 ≤ `min` ≤ `max` ≤ the `options` limit. Nobody can answer until `min` different items are typed. |

- `text`: use it in the prompt as `{key}`. The first one also names the round in the history
  when the room gave no story name.
- `url`: a link to a ticket (http or https), saved with the round and shown in the history.
- `list`: short texts, one per line of the form. Use it as `options.fromSetting`. Typed options
  have no icon and no weight, so the `stat` is `"mode"` or `"none"`. If an option is edited or
  removed during the round, answers for it stop counting.
- `checkbox`: use it as `anonymous.whenSetting`. It has no other effect.

### A `next` rule

| Key |  | Value |
| --- | --- | --- |
| `kind` | required | The `id` of another kind in the same place: your own voting types in the app, the plugins folder in the repository. Not `points`. |
| `when` | optional | `{ "all": "<value>" }`: everyone answered that. `{ "any": "<value>" }`: at least one person did. `<value>` is the `value` of one of this kind's listed options. Default: the rule always matches. |

The rules are tried in order when the round closes by itself or its `timer` runs out, on the
answers of the round's voters (the same voters `closeWhen` waited for), and the first that
matches decides. Reveal never follows them: it shows the stage being played, as it is.
The room then plays that kind as the next stage: the answers are cleared, and its prompt, options
and results take over. The voting type that was picked stays picked, and New Round starts again
at the first stage. If no rule matches, the round is revealed as usual. A chain may not loop.

### Limits

| Limit | Value | What it caps |
| --- | --- | --- |
| `title` | 40 | Characters in `title`. |
| `prompt` | 120 | Characters in `prompt`. |
| `options` | 24 | Options in a kind, listed or typed. |
| `value` | 40 | Characters in an option's `value`, and in an option typed into a `list` setting. |
| `label` | 40 | Characters in any `label` or `placeholder`. |
| `icon` | 8 | Characters in `icon`: room for one emoji. |
| `settings` | 6 | Settings in a kind. |
| `text` | 200 | Characters the room can type into a `text` or `url` setting. |
| `rules` | 4 | Rules in `next`. |
| `depth` | 3 | Kinds in a chain of `next` rules, the first stage included. |
| `bytes` | 4096 | Size of a `kind.json`. A game has its own limit, `gameBytes`. |
| `kinds` | 24 | Kinds in the plugins folder. |
| `timerMin` | 10 | Fewest seconds in a `timer`. |
| `timerMax` | 600 | Most seconds in a `timer`. |
| `autostartMin` | 3 | Fewest seconds in a `timer` with `autostart`. |

In the app a person can save 20 voting types and a team can have 12 of them on.

## How a round goes

- Everyone picks one option, and can change it until the round closes. Observers don't answer
  and aren't waited for.
- With a `timer`, nobody can answer until someone presses Start (after the settings are filled
  in), and the settings can't change while the countdown runs. Reset, New Round and picking
  another voting type stop the countdown.
- A round's voters: everyone in the room who isn't observing, everyone who answered and then left
  (their answer still counts), and, for 30 seconds, anyone who dropped out without answering (a
  reload, a lost connection).
- The round closes when someone presses Reveal, by itself with `closeWhen`, or when its `timer`
  runs out. Then the answers and the result line show, and the round is saved to the history
  unless `record` is `false`. Its result is fixed then: an answer that arrives after the close
  changes nothing. A countdown that runs out with nobody in the room saves nothing.
- With `closeWhen`, whether the round closes by itself is checked when someone answers or changes
  an answer (or starts observing), never because someone leaves, reloads or joins.
- New Round clears the answers and the settings.
- The room around the ballot is the same for every kind: header, story name, participants, the
  room's timer (replaced by the kind's own countdown when it has a `timer`), Reveal and New
  Round.

## From idea to fields

| The idea says… | Write |
| --- | --- |
| Estimate with numbers, show the average | Options with a `weight`; `"stat": "mean"` |
| A "?" or "not sure" that stays out of the average | An option without `weight` |
| Show the most popular answer | `"stat": "mode"` |
| A deck of cards | `"ballot": "cards"`, usually with `"reclickClears": true` |
| Longer answers, or answers with an emoji | `"ballot": "radios"`; `icon` on the options |
| Answers stay secret until the reveal | `"visibility": "hidden"` |
| Everyone sees the answers as they come in | `"visibility": "live"` |
| Saying nothing counts as X | `"defaultValue": "<X's value>"` |
| The question is typed in for each round | A `text` setting; `"prompt": "{key}"` |
| The options are typed in for each round | A `list` setting; `"options": { "fromSetting": "<key>" }` |
| A link to the ticket | A `url` setting with `"optional": true` |
| An anonymous vote, as a choice per round | A `checkbox` setting; `"anonymous": { "whenSetting": "<key>" }` |
| Counts per option | `"layout": "per-option"` |
| Confetti when everyone agrees | `"celebrate": "unanimous"` |
| It ends by itself once everyone has answered | `"closeWhen": "all-answered"` |
| It ends early once everyone said yes | `"closeWhen": { "all": "<yes's value>" }` |
| A time box, a countdown, closing after N seconds | `"timer": { "seconds": N }` with `closeWhen`, and usually a `defaultValue` |
| A warm-up question that isn't kept | `"record": false` |
| A first question decides which vote follows | `"closeWhen": "all-answered"` and `next`, one kind per stage |
| A scale from 1 to 5 (or 1 to 10) | One option per step, each with a `weight` |
| A countdown that starts by itself | `"timer": { "seconds": N, "autostart": true }` |
| A game, a quiz, an adventure: scores, dice, branching | A `script`: see [Scripted kinds (games)](#scripted-kinds-games) |

## Scripted kinds (games)

A kind with a `script` is a game: a small state machine played one round at a time. It keeps a
few whole-number variables, can roll a die, and after each round picks which scene comes next
from the answers and the variables. Use it for team games, quizzes and adventures; an estimate
never needs it. A game is still one JSON, in one plugin folder or one saved voting type.

### The shape

- The kind itself is the first scene, the **root**. Its `script` holds the game's `vars`, its
  other `scenes` and, optionally, `maxSteps` and `show`.
- Each entry of `scenes` is a complete kind (every key and check on this page applies) with a
  scene `id` that is unique among the scenes and isn't the root's `id`. A scene's own `script`
  may only have `roll` and `rules`. No scene, root included, has `next`.
- A scene is played as one round. When the round closes **by itself** (its `closeWhen`, or its
  `timer` running out), the scene's script runs: it draws the `roll`, then tries the `rules` in
  order; the first that matches applies its `set`s and goes to its `goto`. The room then plays
  that scene: answers cleared, its prompt, options and results take over. When no rule matches,
  or the matching rule has no `goto`, the round is revealed as usual: the game ends there.
- **Reveal never runs a script.** On a scene with `rules` the room offers no Reveal (the server
  refuses one) but a Restart game button, which is New Round; a scene without rules (an ending)
  is revealed as usual.
- **New Round** starts again at the root, with the variables back at their start values.
- Each `goto` is one step. Once a run has taken `maxSteps` steps, a rule with a `goto` that
  matches does nothing at all (no roll is kept, no `set` applied) and the round is revealed.
- In a game the `prompt` of every scene may be up to `scenePrompt` characters, and `{name}` may
  also name a variable or `roll` (a `text` setting of that name wins, but the check refuses such
  a clash anyway). The prompt is how players see the variables: write them in.

### `script` keys

| Key |  | Value |
| --- | --- | --- |
| `vars` | root, optional | `{ "name": start }`: 1 to `vars` variables, whole numbers within ±`intMax`. Names are camelCase like a setting's `key`, not `roll`, `votes`, `mean` or `count`, and not the `key` of any setting in the game. |
| `scenes` | root, required for a game | 1 to `scenes` kinds, as above. A `script` without `scenes` is refused in a `kind.json`. |
| `maxSteps` | root, optional | 1 to `maxSteps`: how many `goto`s one run may take. Default: 300. |
| `show` | root, optional | What the room shows of the game's state as badges, in order: variable names and `"roll"` (the last roll, shown once there was one). Leave scratch variables out; `[]` shows nothing. Default: every variable, then `"roll"`. |
| `roll` | any scene, optional | N, from 2 to `rollMax`: before the rules are tried, draw a whole number from 1 to N into `roll`. Without it, `roll` keeps its last value (0 at the start). |
| `rules` | any scene, optional | 1 to `scriptRules` rules, first match wins. Needs `closeWhen`. |

### A rule

| Key |  | Value |
| --- | --- | --- |
| `when` | optional | One condition, or a list of 1 to `conditions` that must all hold. Default: always matches. |
| `set` | optional | A list of 1 to `sets` assignments, `["name", op, operand]`, applied in order. `name` is a variable from `vars` (not `roll`). |
| `goto` | optional | The `id` of one of the game's scenes, never the root (add a start scene to loop back to the beginning). A scene may go to itself. Default: the round is revealed and the game ends. |

Conditions:

- `{ "all": "<value>" }`: everyone answered that. `{ "any": "<value>" }`: at least one did.
- `{ "top": "<value>" }`: that option alone was chosen most. A tie never matches.
- `{ "is": [a, op, b] }`: compares two operands; `op` is `"="`, `"!="`, `"<"`, `"<="`, `">"` or
  `">="`.

`<value>` is one of the scene's listed options. `all`, `any` and `top` never match a round with
no answers at all.

A `set` op is `"="`, `"+"`, `"-"`, `"*"`, `"/"` (drops the remainder, toward zero) or `"%"`
(the remainder). Dividing by 0 gives 0. Every result is held within ±`intMax`.

An operand is a whole number within ±`intMax`, or one of these names:

| Name | Its value |
| --- | --- |
| a variable | Its current value. |
| `roll` | The last roll; 0 before any. |
| `votes` | How many answers the round closed with. |
| `count.<value>` | How many chose that option (one of the scene's listed options). |
| `mean` | The average `weight` of the chosen options, rounded to the nearest whole number (halves up); 0 when none has a weight. |

The answers a script sees are the ones the round closes with: every voter's answer, with
`defaultValue` for whoever didn't answer. With no `defaultValue` and nobody answering, `votes`,
`mean` and every `count.<value>` are 0.

### Game limits

| Limit | Value | What it caps |
| --- | --- | --- |
| `scenes` | 40 | Scenes in `script.scenes` (the root comes on top). |
| `vars` | 8 | Variables in `script.vars`. |
| `scriptRules` | 8 | Rules in a scene's `script.rules`. |
| `conditions` | 4 | Conditions in a rule's `when`. |
| `sets` | 4 | Assignments in a rule's `set`. |
| `intMax` | 1000000 | Every number a script holds or works out stays within ± this. |
| `maxSteps` | 1000 | Largest `script.maxSteps`. |
| `rollMax` | 100 | Largest `script.roll`. |
| `scenePrompt` | 300 | Characters in a game's `prompt` (root and scenes), instead of `prompt`. |
| `gameBytes` | 32768 | Size of a game's JSON with all whitespace taken out, instead of `bytes`. |

### Writing a game

- Give every scene its own option values (`s3-attack`, not `attack`). An answer sent just as the
  scene changes lands in the next scene, and only counts there if that value exists there.
- A listed kind needs two options, so a scene that only tells the story gets two silly buttons
  (`"Ouch"`, `"Blame the process"`), `"closeWhen": "all-answered"`, a short autostart timer and
  `"record": false`.
- `defaultValue` with `"timer": { "seconds": N, "autostart": true }` is "decide in time, or
  this happens": the countdown starts by itself, and silence picks the default.
- Endings are scenes without `rules` (or whose rules end without a `goto`). Give them
  `closeWhen` and an autostart timer so the result shows by itself.
- Votes are visible to anyone who opens the browser's developer tools: no secrets.
- For a game in the repository, the check measures the file with its whitespace removed,
  because the repository's formatter spreads it over many lines.

The last of the [examples](#examples) is a complete small game.

## What a kind can't do

Schema 1 is one answer per person, picked from a list. It has no way to express:

- **More than one answer per person**: multi-select, ranking, spreading dots or points.
- **Answers that aren't a pick from a list**: free text, a typed number, a slider.
- **Its own look or code**: images, colours, layouts, HTML, CSS, scripts, links in options.
- **Other rules for closing or counting**: a countdown that can be paused, a quorum, a median,
  votes that weigh more for some people, results only some people see. (A game's `script` can
  count votes and do integer sums with them, but only to choose the next scene.)
- **Roles**: a host with special rights, settings only one person may edit, a vote for some
  people only.
- **More than one question in a round.** A next stage can't show the answers of the one before;
  a game's `script` can only turn them into numbers in its variables.
- **Anything outside the round**: reading or writing tickets, calling other systems, changing
  the room's own texts and buttons.

When an idea needs one of these, don't bend a field to fake it. Write the closest kind that is
honest about what it does (a slider becomes a handful of options; a ranking becomes a vote for the
single favourite), say what was lost, and describe the missing ability in one or two sentences as
a core change request. The owner adds abilities to the app; once added, every kind can use them.

## Examples

Each of these is a complete, valid `kind.json`.

**Fixed options with icons, answers visible as they come in, a default answer**
(`apps/planning-poker/plugins/triage/kind.json`):

```json
{
  "schema": 1,
  "id": "triage",
  "title": "Triage refinement",
  "prompt": "Does it fit?",
  "options": [
    { "value": "fits", "label": "Fits", "icon": "🟢" },
    { "value": "probably", "label": "Probably", "icon": "🟡" },
    { "value": "no", "label": "Doesn't fit", "icon": "🔴" },
    { "value": "question", "label": "Question", "icon": "❓" }
  ],
  "ballot": "radios",
  "defaultValue": "probably",
  "visibility": "live",
  "results": { "layout": "per-person", "stat": "mode" }
}
```

**The room types the question and the options; counts per option; anonymous if the room wants**
(`apps/planning-poker/plugins/poll/kind.json`):

```json
{
  "schema": 1,
  "id": "poll",
  "title": "Poll",
  "prompt": "{question}",
  "settings": [
    { "key": "question", "label": "Question", "type": "text" },
    { "key": "options", "label": "Option", "type": "list", "min": 2, "max": 10 },
    { "key": "anonymous", "label": "Anonymous", "type": "checkbox" }
  ],
  "options": { "fromSetting": "options" },
  "ballot": "radios",
  "visibility": "hidden",
  "anonymous": { "whenSetting": "anonymous" },
  "results": { "layout": "per-option", "stat": "mode" }
}
```

**Two stages: a first question that closes by itself, isn't saved, and decides what follows**
(`apps/planning-poker/plugins/smaller-or-poker/kind.json`; `smaller-than-5` is another kind in
the folder, and `points` is Point voting, the built-in deck and the last example: a plugin's
`next` may name a built-in kind):

```json
{
  "schema": 1,
  "id": "smaller-or-poker",
  "title": "Smaller / Planning Combo",
  "prompt": "Is it smaller than a 5?",
  "options": [
    { "value": "unsure", "label": "Not sure" },
    { "value": "lt5", "label": "<5" }
  ],
  "ballot": "radios",
  "visibility": "hidden",
  "results": { "layout": "per-person", "stat": "none" },
  "closeWhen": "all-answered",
  "record": false,
  "next": [
    { "when": { "all": "lt5" }, "kind": "smaller-than-5" },
    { "kind": "points" }
  ]
}
```

**A time-boxed check: locked until someone starts the 60-second countdown, closes early once
everyone is confident, and saying nothing counts as not confident**
(`apps/planning-poker/plugins/confidence/kind.json`):

```json
{
  "schema": 1,
  "id": "confidence",
  "title": "Confidence check",
  "prompt": "Confident about {item}?",
  "settings": [
    { "key": "item", "label": "Item name", "type": "text" },
    { "key": "ticket", "label": "Ticket URL", "type": "url", "optional": true }
  ],
  "options": [
    { "value": "no", "label": "Not confident" },
    { "value": "yes", "label": "Confident", "icon": "✅" }
  ],
  "ballot": "radios",
  "defaultValue": "no",
  "visibility": "hidden",
  "results": { "layout": "per-person", "stat": "mode" },
  "closeWhen": { "all": "yes" },
  "timer": { "seconds": 60 }
}
```

**A deck with weights: the average, a "?" that stays out of it, confetti on agreement, an
optional ticket link** (Point voting, the built-in deck: `apps/planning-poker/src/app/kinds/core/points.json`):

```json
{
  "schema": 1,
  "id": "points",
  "title": "Point voting",
  "prompt": "",
  "settings": [
    {
      "key": "ticket",
      "label": "Ticket URL",
      "type": "url",
      "optional": true,
      "placeholder": "https://…"
    }
  ],
  "options": [
    { "value": "0", "label": "0", "weight": 0 },
    { "value": "1", "label": "1", "weight": 1 },
    { "value": "2", "label": "2", "weight": 2 },
    { "value": "3", "label": "3", "weight": 3 },
    { "value": "5", "label": "5", "weight": 5 },
    { "value": "8", "label": "8", "weight": 8 },
    { "value": "13", "label": "13", "weight": 13 },
    { "value": "21", "label": "21", "weight": 21 },
    { "value": "34", "label": "34", "weight": 34 },
    { "value": "55", "label": "55", "weight": 55 },
    { "value": "89", "label": "89", "weight": 89 },
    { "value": "?", "label": "?" }
  ],
  "ballot": "cards",
  "reclickClears": true,
  "visibility": "hidden",
  "results": { "layout": "per-person", "stat": "mean", "celebrate": "unanimous" }
}
```

**A small game: a die, a loop, two endings** (a much smaller cousin of
`apps/planning-poker/plugins/dungeon-standup/kind.json`, a 38-scene adventure):

```json
{
  "schema": 1,
  "id": "prod-is-down",
  "title": "Prod is down",
  "prompt": "🔥 Prod is down. You have {tries} deploys. Read the logs first (each reader makes a fix likelier), or restart and hope?",
  "options": [
    { "value": "p0-logs", "label": "Read the logs", "icon": "📜" },
    { "value": "p0-restart", "label": "Restart and hope", "icon": "🔁" }
  ],
  "ballot": "radios",
  "defaultValue": "p0-restart",
  "visibility": "live",
  "results": { "layout": "per-option", "stat": "mode" },
  "closeWhen": "all-answered",
  "timer": { "seconds": 30, "autostart": true },
  "script": {
    "vars": { "tries": 3, "odds": 6 },
    "maxSteps": 20,
    "rules": [{ "set": [["odds", "-", "count.p0-logs"]], "goto": "deploy" }],
    "scenes": [
      {
        "schema": 1,
        "id": "deploy",
        "title": "Prod is down: deploy",
        "prompt": "A d6 of {odds} or more fixes it. Deploys left: {tries}.",
        "options": [
          { "value": "p1-ship", "label": "Ship the fix", "icon": "🚢" },
          { "value": "p1-pray", "label": "Ship and pray", "icon": "🙏" }
        ],
        "ballot": "radios",
        "defaultValue": "p1-ship",
        "visibility": "live",
        "results": { "layout": "per-person", "stat": "none" },
        "closeWhen": "all-answered",
        "timer": { "seconds": 10, "autostart": true },
        "record": false,
        "script": {
          "roll": 6,
          "rules": [
            { "when": { "is": ["roll", ">=", "odds"] }, "goto": "fixed" },
            { "when": { "is": ["tries", "<=", 1] }, "goto": "outage" },
            { "set": [["tries", "-", 1]], "goto": "deploy" }
          ]
        }
      },
      {
        "schema": 1,
        "id": "fixed",
        "title": "Prod is up",
        "prompt": "🎉 The d6 said {roll}. Prod is back. Nobody touch anything.",
        "options": [
          { "value": "p2-gg", "label": "GG", "icon": "🎉" },
          { "value": "p2-nap", "label": "Take a nap", "icon": "💤" }
        ],
        "ballot": "radios",
        "defaultValue": "p2-gg",
        "visibility": "live",
        "results": { "layout": "per-person", "stat": "mode", "celebrate": "unanimous" },
        "closeWhen": "all-answered",
        "timer": { "seconds": 20, "autostart": true }
      },
      {
        "schema": 1,
        "id": "outage",
        "title": "Prod is still down",
        "prompt": "💀 The d6 said {roll}. Out of deploys. Time for a status page.",
        "options": [
          { "value": "p3-f", "label": "Press F", "icon": "🪦" },
          { "value": "p3-blame", "label": "Blame DNS", "icon": "🌐" }
        ],
        "ballot": "radios",
        "defaultValue": "p3-f",
        "visibility": "live",
        "results": { "layout": "per-person", "stat": "mode" },
        "closeWhen": "all-answered",
        "timer": { "seconds": 20, "autostart": true }
      }
    ]
  }
}
```
