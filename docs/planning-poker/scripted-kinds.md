# Scripted voting types (games)

A small extension of the kind contract (`apps/planning-poker/src/app/shared/kind.ts`, schema 1)
that turns a voting type into a tiny state machine: variables, dice, comparisons, goto and
self-starting countdowns. The point is a 15-minute team RPG played in a Planning Poker room
(`plugins/dungeon-standup`), and whatever else people dream up. The rule that governs it:
**the core stays small and robust for estimation; the JSON may be as ugly as it likes.**

Everything new hangs off one optional key, `script`, plus one optional flag, `timer.autostart`.
A kind without `script` behaves byte-for-byte as before.

## The model

- A **game** is one manifest whose `script` has `scenes`. The manifest itself is the first
  scene (the "root"); `script.scenes` holds the others, each a complete kind (same schema,
  same checks) that may carry its own `script` with `roll` and `rules` only.
- Scenes are played one round each. When the server closes a scene's round on its own (its
  `closeWhen`, or its countdown running out), it runs the scene's `script`: draw the roll,
  pick the first matching rule, apply its `set`s, then `goto` the named scene. No rule
  matches, or the rule has no `goto`: the round is revealed as usual (the game ends there).
- **Reveal never runs a script**, exactly as Reveal never follows `next` today. On a scene
  with `rules` the server refuses a Reveal (it would end the game for everyone) and the action
  bar shows **Restart game** (New Round) instead; a scene without rules is revealed as usual.
- `script.show` (root only, optional): the names shown as badges, in order, from the declared
  variables and `roll` (shown once it is above 0); `[]` shows none. Default: every variable,
  then `roll`. `hudItems(game, vars)` in `kind-script.ts`.
- **New Round** goes back to the root with fresh variables (it already clears `stage`).
- Every transition is one `closeRound` call caused by votes or an alarm. There is no
  synchronous goto chain, so there is no interpreter loop to guard; `maxSteps` bounds runaway
  games over time.

## Manifest

```jsonc
{
  "schema": 1, "id": "dungeon-standup", "title": "Dungeon Standup",
  "prompt": "HP {hp}. A door. Behind it: legacy code.",
  "options": [ { "value": "s0-go", "label": "Enter" }, { "value": "s0-run", "label": "Also enter" } ],
  "ballot": "radios", "visibility": "live",
  "results": { "layout": "per-person", "stat": "none" },
  "closeWhen": "all-answered",
  "timer": { "seconds": 20, "autostart": true },
  "script": {
    "vars": { "hp": 3, "gold": 0 },      // root only: 1–8 integer variables and their start values
    "maxSteps": 300,                      // root only, optional: 1–1000, default 300
    "scenes": [ { ...a kind... } ],       // root only: 1–40 scenes
    "roll": 6,                            // any scene, optional: draw 1..N (2–100) at close
    "rules": [                            // any scene, optional: 1–8 rules, first match wins
      { "when": { "top": "s0-go" }, "set": [["gold", "+", 1]], "goto": "corridor" },
      { "goto": "corridor" }
    ]
  }
}
```

### `script` keys

| Key        | Where | Meaning                                                                                                                                                                                                               |
| ---------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vars`     | root  | `{ name: integer }`, 1–8 entries. Names match the setting-key pattern (`^[a-z][a-zA-Z0-9]{0,23}$`), are not reserved (`roll`, `votes`, `mean`, `count`) and don't clash with a setting key. Values within ±1 000 000. |
| `scenes`   | root  | 1–40 kinds. Each scene's `id` is local to the game: unique among the scenes, not the root's id. A scene may not have `next`, `vars`, `scenes` or `maxSteps`.                                                          |
| `maxSteps` | root  | Gotos per game run (since the root's last fresh start). Past it, a matching rule with a `goto` is not applied at all (no roll, no `set`s, state unchanged) and the round is revealed.                                 |
| `roll`     | any   | Before rules are checked, draw an integer 1..N on the server (`crypto.getRandomValues`), stored as the variable `roll`. Without it, `roll` keeps its last value (0 at start).                                         |
| `rules`    | any   | Needs `closeWhen` (like `next`). Each rule: `when` (optional), `set` (optional), `goto` (optional).                                                                                                                   |

A game root may not have `next`, and a `next` rule may not lead to a game (`resolveKind`
refuses it, reported as a broken chain).

### Rules

- `when`: one condition, or a list of 1–4 (all must hold). Left out: always matches.
  - `{ "all": v }`, `{ "any": v }`: as in `next`, over the round's ballots.
  - `{ "top": v }`: `v` alone is the most-chosen option (a tie never matches).
  - `{ "is": [a, op, b] }`: `op` is `=`, `!=`, `<`, `<=`, `>`, `>=`.
- `set`: 1–4 assignments `[name, op, operand]`, applied in order. `op` is `=`, `+`, `-`, `*`,
  `/` (truncates toward zero), `%`. Division or remainder by 0 gives 0. Results are clamped to
  ±1 000 000. `name` is a declared variable (not `roll`).
- `goto`: the id of a scene of the game (not the root: add an explicit start scene to loop to
  the beginning).

`v` (in `all`, `any`, `top`) must be one of the scene's fixed options.

**Operands** (`a`, `b`, the third item of a `set`): an integer within ±1 000 000, or a name:

| Name                | Value                                                                          |
| ------------------- | ------------------------------------------------------------------------------ |
| a declared variable | its current value                                                              |
| `roll`              | the last roll (0 before any)                                                   |
| `votes`             | how many ballots counted (after `defaultValue` is filled in)                   |
| `count.<value>`     | how many ballots chose that option (must be a fixed option of the scene)       |
| `mean`              | the weighted mean of the ballots, rounded to the nearest integer (0 when none) |

Ballots are exactly those the round closes with today: the voters' ballots with
`defaultValue` filled in for voters who didn't answer.

### Prompts

In a game (root and scenes) a prompt may be up to 300 characters (`KIND_LIMITS.scenePrompt`),
and `{name}` may name a `text` setting, a declared variable or `roll`. A setting wins over a
variable of the same name (the check refuses such a clash anyway).

### `timer.autostart`

`"timer": { "seconds": N, "autostart": true }`: the server starts the countdown itself as soon
as the round is being voted on and someone is connected; nobody presses Start. With
`autostart`, `seconds` may be 3–600 (otherwise 10–600 as today). It is a general kind feature,
not only for games. It can't go with `settings`: the countdown would start, and lock the
form, before anyone could fill it in. When the countdown runs out with nobody connected, the server records
nothing and clears it as today, and starts it again when someone connects.

### Sizes and limits

- A game manifest may be up to 32 KiB (`KIND_LIMITS.gameBytes`), counted on its **minified**
  JSON (`JSON.stringify` of the parsed manifest), because Biome pretty-prints `plugins/*.json`
  (a game of about 24 KB minified is about 35 KB pretty-printed). `scripts/check-plugins.ts`
  measures a manifest with `script.scenes` that way (and refuses a file over twice the limit
  before parsing); any other manifest keeps the 4 KiB limit on the file as it is. For saved
  types, `custom-kind.ts` (`manifestSize`, `manifestBytes`) measures a game minified against
  32 KiB, other kinds on their canonical (two-space) text against 4 KiB, as before. A saved
  game's resolved size is bounded by the same 32 KiB instead of `LIMITS.kindResolvedBytes`.
- `LIMITS.kindRequestBytes` (the save request body, checked by the Worker before parsing) is
  48 KiB, so a 32 KiB game fits.
- A game is one manifest, so it uses one plugin slot or one saved-type slot.

## Room state

- `session.kind`: the picked kind as today (for a game: the whole game, scenes included).
- `session.stage`: the scene being played, in **scene form** (`sceneOf(game, id)`): the scene's
  kind with its `script` holding only `roll` and `rules` (for the root, `rootScene(game)`: the
  root without `vars`, `scenes` and `maxSteps`). The scene form always has a `script`, `{}` when
  the scene has neither, so that `parseKind` reads it as a game's scene (300-character prompt,
  variable placeholders). Clients render it exactly as any stage.
- `session.script` (new, server-written, `SCRIPT_KEY` in `kind-room.ts`):
  `{ vars: Record<string, number>, steps: number }`. Read with `parseScriptState(game, raw)`:
  every declared variable present (missing or invalid → its start value, clamped), `roll`
  included, unknown names dropped.
- **Fresh start**: whenever the server runs the script of a round played while `stage` is
  unset (the root after a pick or New Round), it starts from `initialScriptState(game)`
  (declared start values, `roll` 0, `steps` 0) instead of the stored state.
- Clients show variables with `scriptVars(game, stage, raw)`: the start values while `stage`
  is unset, else the stored state.

## Closing a scene (server)

In `closeRound`, for causes `auto` and `timer` (not Reveal), after the ballots are settled and
only when the picked kind is a game and `SCRIPTS_ENABLED`:

1. state = fresh start (stage unset) or `parseScriptState(game, session.script)`.
2. `runScript(game, scene, state, ballots, rng)` (pure, in `shared/kind-script.ts`):
   draws `roll`, evaluates rules, applies `set`s, counts the step; returns the new state and
   the target scene (scene form) or null (reveal). Past `maxSteps`: returns null.
3. One transaction: history entry as today (scene's `record`), write `session.script`, then
   either move to the target exactly like a `next` move (stage, carried-over settings, votes
   cleared, new round id) or freeze the result and reveal. When the target has
   `timer.autostart`, start its countdown in the same transaction (state `running`, end
   `now + seconds·1000`) instead of clearing the timer, and arm the alarm.

A self-loop (`goto` its own scene) is a normal move: new round id, votes cleared.

`evaluate()` also starts an `autostart` countdown whenever the played kind has one, the round
is not closed, no countdown is running and at least one player is connected (covers a pick, New
Round, and a room that emptied and came back).

## Guardrails

- `SCRIPTS_ENABLED` in `kind-room.ts`: when false, `roomKind` refuses any kind with `script`;
  rooms holding one fall back to the default kind, as for `DISABLED_KINDS`.
- The non-script path of `closeRound` and every existing kind's behaviour stay unchanged; the
  existing specs must pass untouched, and a spec pins that a kind without `script` writes
  nothing new (`session.script` stays unwritten).
- Hard limits: 40 scenes, 8 variables, 8 rules per scene, 4 conditions per `when`, 4 `set`s per
  rule, ±1 000 000, `maxSteps` ≤ 1000, autostart ≥ 3 s, 32 KiB (minified) per game.
- Not in scope: per-player state, hidden information (votes sync to every client; the UI hides
  them, devtools don't), persistence beyond the room, functions, string variables.

## Contract details (as implemented in `shared/kind.ts` and `shared/kind-script.ts`)

- `vars` is optional (a game may only branch on votes); when present it has 1–8 entries.
- A **manifest** whose `script` has no `scenes` is refused (`"script" needs "scenes"`): a script
  makes a game. `parseKind` accepts it, as a scene in scene form; read on its own it can't know
  the game's variables and scenes, so variable names (prompt placeholders, operands, `set`
  targets) and `goto` ids are only checked for their form (camelCase not reserved, a kind id).
  `vars` and `maxSteps` without `scenes` are refused everywhere.
- No kind with `script` may have `next`, and a scene may not have `next` even without `script`.
  A stored `next` stage with a `script` is refused by `parseKind`.
- A scene's settings may not share a name with a variable either.
- `when` is stored as a list, also when the manifest gives one condition alone.
- `count` alone, `votes` and `mean` are reserved and read-only; `roll` is read-only too.
- `all`, `any` and `top` never match when there are no ballots.
- `mean` rounds with `Math.round` (halves up). Ballots that aren't one of the scene's fixed
  options still count in `votes`, never in `mean` or a `count.<value>`.
- A matching rule without `goto` applies its `set`s, then the round is revealed. A matching
  rule with a `goto` once `maxSteps` gotos were taken applies nothing: `runScript` returns the
  state it was given (the roll isn't stored either) and null. `steps` only grows when a goto is
  taken.
- `parseScriptState`: a stored value that isn't a whole number falls back to the start value;
  `steps` is held to 0…`KIND_LIMITS.maxSteps`.
- Problems inside a scene are prefixed like those of a nested `next` kind:
  `script.scenes[2]: script.rules[0].goto must be the id of one of the game's scenes …`.
- `SCRIPTS_ENABLED` is applied by `roomKind(raw, scripts = SCRIPTS_ENABLED)`.

## Authoring notes

- A listed scene needs at least two options, so narration scenes get two silly buttons.
- Give every scene its own option values (`s3-attack`, not `attack`): a vote sent just as the
  scene changes lands after the votes are cleared, and only counts in the next scene if the
  value exists there.
- `defaultValue` + `timer.autostart` is the "decide in time or this happens" mechanic.
