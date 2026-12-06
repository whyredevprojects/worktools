# Planning Poker — custom voting types and team admins (UX spec, v1)

Status: built (see section 12). Scope: `apps/planning-poker`. Builds on voting kinds (`src/app/shared/kind.ts`, schema 1) and team rooms (`rooms-ux.md`). Quick code rooms gain a signed-in person's saved types (section 6).

Two features. Team admins (section 3) are specified first because custom voting types use the role.

## 1. Concept and terminology

### The idea

A voting type is one JSON file. Until now the only way to get one into the app was a pull request to `plugins/`, and then it reached every team. This spec adds a second home: a person saves voting types to their own account and turns each one on for the teams they help run. Those teams' rooms offer it straight away, without a pull request or a deploy. The schema and the check are the same in both places, so the repository becomes the way to promote a type to everyone.

Each team also chooses what its rooms offer. The built-in types (Point voting and the repository's `plugins/`, among them the confidence check) are on by default; the team's owner and admins turn any of them off, and turn saved types on. A team room offers exactly what is on. Quick rooms offer every built-in type, and a signed-in person also gets their own saved types and those on in their teams there.

Teams get a middle role, **admin**, so the owner isn't the only person who can do this.

### Decisions in one table

| Question                                | Decision                                                                                                                                                                                                  | Why                                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Who can save voting types               | Anyone who is owner or admin of at least one team.                                                                                                                                                        | Only they can bring one into a team, and it bounds who stores data.                                                        |
| Who can edit or delete one              | Its creator, nobody else.                                                                                                                                                                                 | Owner's requirement. No co-editors.                                                                                        |
| What a team's rooms offer               | Exactly the types on in the team. Built-in types are on unless turned off; saved types are off until turned on. Stored as overrides in `team_kind_settings` (owner decision, overriding the first draft). | The team decides what its rooms offer, from one list.                                                                      |
| Who turns types on and off in a team    | The team's owner and admins, built-in and saved types alike. Members can't.                                                                                                                               | The same people who run the rest of the team.                                                                              |
| The first turn-on of a saved type       | **Its creator only**, as owner or admin of that team. Once added, any owner or admin can turn it off and on again. The record of who added it stays when it is turned off.                                | A type enters a team only by its creator's choice; other admins can't bring in types nobody added (owner decision).        |
| Another admin wants a type never added  | They copy the JSON into their own voting types and turn the copy on.                                                                                                                                      | A copy is cheap, and it stays put when the original changes.                                                               |
| At least one type on                    | A team always has at least one voting type on. Turning off (or deleting) the last one is refused, 409 `last_kind`.                                                                                        | A room must always have something to vote with. Checked inside the SQL, so two admins turning off the last two can't race. |
| Reference or copy                       | A team refers to the saved type (edits reach the team). A room copies the definition when a round starts, as before.                                                                                      | Edits are the point of a fast lane; a running round must not change under people.                                          |
| Where saved types are offered           | Team rooms: those on in the team, always in the picker. Quick rooms: a signed-in person's own and those on in any of their teams. Signed out: the built-in types only, and nobody is sent to log in.      | A team turning it on is the opt-in. A quick room has no team, so it follows the person.                                    |
| Ids                                     | A saved type gets its own id, `custom-…`, which is what rooms and history see. The `id` in the JSON only names it among its creator's types.                                                              | Collisions with core, plugin or other people's types become impossible instead of checked (section 7).                     |
| `next` rules                            | May name only the creator's own other voting types.                                                                                                                                                       | The creator's types work like a private plugins folder; nothing depends on someone else's edits.                           |
| Creator loses admin, leaves, is removed | Their types stay on where they are on. They can still edit them, and edits reach new rounds (owner decision, overriding the first draft's "their types leave the team").                                  | Changing one person's membership shouldn't change what the team's rooms offer. Any owner or admin can turn the types off.  |
| Creator's account is deleted            | Their types stay on, frozen: nobody can edit them. Any owner or admin can turn them off.                                                                                                                  | Same reason; nobody is left to edit them.                                                                                  |
| Admin role in the schema                | `'admin'` as a value of `team_members.role`, by rebuilding the table (owner decision, overriding the first draft).                                                                                        | One column carries the role. Not additive: a one-off exception, accepted while the app has no users (section 3.6).         |
| Admins and other admins                 | The owner and admins promote, demote and remove admins. Nobody acts on the owner.                                                                                                                         | Owner decision (question 1). The owner stays the one accountable person and can't be pushed out.                           |
| Ownership transfer                      | The outgoing owner becomes an admin. Other admins stay admins.                                                                                                                                            | Handing over the team shouldn't drop someone to no rights; the new owner can demote in one click.                          |
| Caps                                    | 20 saved types per person; 12 saved types on per team. Built-in types don't count.                                                                                                                        | Bounds storage and the picker.                                                                                             |

### Words in the UI

| Word                 | Meaning                                                                              |
| -------------------- | ------------------------------------------------------------------------------------ |
| **Voting type**      | What a room votes with. Already the UI word (plugins README).                        |
| **My voting types**  | The types a person has saved. Only they can edit them.                               |
| **Built-in** (badge) | On the team page: Point voting or a type from `plugins/`.                            |
| **Custom** (badge)   | A saved voting type. On the team page "Custom · by Dana K.", in the picker "Custom". |
| **On in {team}**     | The team's rooms offer the type.                                                     |
| **Admin**            | A team member who can manage the team, short of deleting it or changing owner.       |

### Words in the code

| Thing                        | Name in code                                                                  | Notes                                                     |
| ---------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| A saved voting type          | `CustomKind` (`custom_kinds`, `CustomKindDto`)                                | "Kind" stays the code word, as in `kind.ts`.              |
| The JSON a person saved      | manifest (`KindDef`)                                                          | The word `checkManifest` already uses.                    |
| Its id in rooms and history  | `custom-` + 20 hex characters (`CUSTOM_KIND_ID`), the row's primary key       | Matches `KIND_ID`, so `parseKind` accepts it.             |
| The `id` inside the JSON     | manifest id (`custom_kinds.manifest_id`)                                      | Unique per creator. `next` rules refer to it.             |
| A team's choice for one type | a row of `team_kind_settings` (`enabled`, `added_by`)                         | Overrides the default: built-in on, saved off.            |
| What a team's picker offers  | `TeamKindsDto`: `off` (built-in ids turned off) and `kinds` (`TeamKindDto[]`) | `TeamKindDto.kind` is a `ResolvedKind`, ready for a room. |
| The built-in types           | `BUILTIN_KINDS`, `BUILTIN_IDS` (`src/app/kinds/builtin.ts`)                   | The second is their ids, for the "one on" rule.           |
| Owner or admin               | "manager": `canManage(role)`, `managerAccess()`                               | Replaces most of the earlier `isOwner` / `ownerAccess`.   |

## 2. Information architecture

| Route                        | Page             | Notes                                                                                    |
| ---------------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `/voting-types`              | My voting types  | New. `signedInGuard`. Reached from the account menu.                                     |
| `/voting-types/new`          | Editor, new type | New. `?from=:kindId` duplicates one of yours; a manifest in the navigation state copies. |
| `/voting-types/:kindId`      | Editor           | New. Someone else's or a missing id: "Voting type not found" notice.                     |
| `/team/:teamId`              | Team page        | Gains role badges and member menus (3) and a Voting types block (5).                     |
| `/team/:teamId/room/:roomId` | Room page        | The picker offers exactly what the team has on (6).                                      |
| `/room/:code`                | Quick room       | Signed in: the picker adds the person's saved types (6).                                 |

```
Landing
├── (account menu) My voting types      list · editor with check and preview · turn on in teams
├── Quick room                          picker: core · plugins · (signed in) my types and my teams' types
└── Team                                rooms · members (roles) · voting types (on/off, view)
    └── Room → Live session             picker: what the team has on
```

All new pages are lazy routes and load `teamElements()`; the editor also loads `roomElements()` for the preview, plus `wa-textarea` from a side-effect file for this route (`wa-switch` joins the team elements). The team page route now loads `roomElements()` too, for the View dialog's preview. Nothing here may grow the initial bundle: the account menu item is a plain link, and a quick room loads `AuthService` and the API client with a dynamic import (`room/quick-kinds.ts`).

## 3. Team admins

### 3.1 Roles

Every team has exactly one owner, as today. Any number of the other members can be admins. `TeamRole` becomes `"owner" | "admin" | "member"`.

An admin can do everything the owner can, except delete the team and transfer ownership. Admins make, unmake and remove other admins, as the owner does (the owner's answer to question 1). The owner can never be removed or demoted by anyone; the only way out of the role is to make someone else the owner.

### 3.2 Endpoints and their new permission

Checked against `party/api/teams.ts`: these are all the `ownerAccess` call sites, the `role !== "owner"` check in the room `PATCH`, and the owner branch of `leave`.

| Endpoint                                             | Today                                 | New                                                                            |
| ---------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| `PATCH /teams/:id {name}`                            | owner                                 | owner, admin                                                                   |
| `DELETE /teams/:id`                                  | owner                                 | owner                                                                          |
| `POST /teams/:id/invite`, `DELETE /teams/:id/invite` | owner                                 | owner, admin                                                                   |
| `POST /teams/:id/leave`                              | anyone; the owner only as last member | unchanged. An admin leaves like a member.                                      |
| `DELETE /teams/:id/members/:userId`                  | owner; target is a plain member       | owner, admin: any other member or admin. 409 for the owner.                    |
| `POST /teams/:id/members/:userId/make-owner`         | owner                                 | owner. Target may be a member or an admin. The caller becomes an admin.        |
| `POST /teams/:id/members/:userId/make-admin`         | —                                     | **new**, owner, admin. Returns `TeamDetailDto`. Idempotent. 409 for the owner. |
| `POST /teams/:id/members/:userId/remove-admin`       | —                                     | **new**, owner, admin. Returns `TeamDetailDto`. Idempotent. 409 for the owner. |
| `PATCH /teams/:id/rooms/:roomId {archived}`          | owner                                 | owner, admin                                                                   |
| `DELETE /teams/:id/rooms/:roomId`                    | owner                                 | owner, admin                                                                   |
| Everything else (rooms, sessions, `GET`s)            | member                                | unchanged                                                                      |

403 messages: "Only the team's owner or an admin can do that" for manager actions; "Only the team owner can do that" for deleting the team and make-owner. Non-members still get 404, and so does a `:userId` that isn't in the team. make-admin, remove-admin and removal answer 409 when the target is the owner. Every one of these statements requires the target's `role <> 'owner'` inside the SQL, so an admin can't act on someone who became owner while the request was in flight.

### 3.3 Promoting and demoting

The Members list replaces its two per-row buttons with a `⋯` row menu (`wa-dropdown`, like the room menu), because the owner now has up to three actions per person.

| Viewer | Row is a member                  | Row is an admin                    | Row is the owner |
| ------ | -------------------------------- | ---------------------------------- | ---------------- |
| Owner  | Make admin · Make owner · Remove | Remove admin · Make owner · Remove | no menu          |
| Admin  | Make admin · Remove              | Remove admin · Remove              | no menu          |
| Member | no menu                          | no menu                            | no menu          |

- **Make admin** asks once: "Make Priya an admin? Admins can rename the team, replace the invite link, make and remove admins, remove members, and archive and delete rooms. They can't delete the team or change its owner." Confirm label: "Make admin".
- **Remove admin** has no confirm. It is reversible and nothing else changes: the voting types they turned on stay on (section 8).
- **Make owner** keeps its confirm with new text: "They'll be able to delete the team and manage its admins. You'll stay in the team as an admin."
- **Remove** and **Leave team** keep their confirms. A person's voting types stay on in the team when they go (section 8), so neither mentions them.

Items a viewer can't use are hidden, not disabled, as everywhere else.

### 3.4 How roles show

```
▾ Members (7)
  Dana K. (you)   [Owner]        Joined 3 Nov
  Priya S.        [Admin]        Joined 4 Nov                    ⋯
  Sam T.          [Admin]        Joined 9 Nov                    ⋯
  Lee W.                         Joined 12 Nov                   ⋯
```

- Order: owner, then admins, then members, each by join date.
- Badges: `Owner` as today (`wa-badge variant="brand" appearance="outlined"`), `Admin` the same with `variant="neutral"`. Plain members have none.
- Team page meta line: "7 members · you're the owner / an admin / a member". Landing "Your teams" rows show `Owner` or `Admin`.
- Every `isOwner()` in the client that guards a manager action becomes `canManage()`: the team `⋯` menu's Rename, "Create a new link" in the Invite dialog, and Archive, Unarchive and Delete in `RoomMenuComponent` (its input is renamed). Delete team stays owner-only.

### 3.5 Ownership transfer

One batch, as today: the new owner's row (an admin or a member: `role <> 'owner'`) gets `role = 'owner'`; the old owner's row gets `role = 'admin'`. Other admins are untouched. The old owner can then leave like anyone else. People who join by invite are plain members.

### 3.6 Schema: `role = 'admin'`, by a table rebuild

`team_members.role` had `CHECK (role IN ('owner', 'member'))`. SQLite can't alter a CHECK, so migration 0004 rebuilds the table: create `team_members_new` with `CHECK (role IN ('owner', 'admin', 'member'))`, copy the rows, drop the old table, rename, recreate the `team_members_user` index. Nothing references `team_members`, so dropping it touches no other table's foreign key; its own `REFERENCES teams(id) ON DELETE CASCADE` is recreated as it was, and `PRAGMA defer_foreign_keys` covers the swap.

**Decision (the owner's, overriding this spec's first recommendation of an additive `is_admin` column):** one column carries the role. The rebuild isn't additive; that is accepted as a one-off exception because nobody uses the app yet and a brief failure during the deploy is fine. The cost noted in the first draft still holds and was accepted: an old Worker that met an admin would read its `role = 'member'` conditions as "plain member", so an admin couldn't leave, be removed or be made owner until the new Worker is live. No admin exists until the new Worker makes one.

Every statement that said `role = 'member'` to mean "not the owner" now says `role <> 'owner'`, and the single-owner race safety is unchanged: each write is still one conditional statement or one batch.

- "Caller is a manager" replaces "caller is the owner" inside `archiveRoom`, `unarchiveRoom` and `deleteRoom`: `AND role IN ('owner', 'admin')`.
- `removeMember` (removal and leaving): `DELETE … AND role <> 'owner'`, so admins can leave and be removed and a concurrent handover can't delete the new owner. With a caller: `c.role = 'owner' OR (c.role = 'admin' AND team_members.role = 'member')`. A concurrent promotion of the target or demotion of the caller makes it a no-op, and the route re-reads to choose 403, 404 or 409 as it does today.
- `transferOwnership`: 3.5. `deleteTeam` and `addMemberByInvite`: unchanged (they test `role = 'owner'` and insert `'member'`).
- New `setAdmin`: `UPDATE team_members SET role = ?4 WHERE team_id = ?1 AND user_id = ?2 AND role <> 'owner' AND EXISTS (caller ?3 has role = 'owner')`, with `?4` `'admin'` or `'member'`.
- `members` orders by `role = 'owner' DESC, role = 'admin' DESC, joined_at`.

## 4. My voting types

Reached from the account menu ("My voting types", shown to every signed-in person) and from the team page. Everything is stored on the server; there is no new local data to clear in `auth/local-data.ts`.

### 4.1 List

```
← Your teams                                              (account menu)

My voting types                                  [ + New voting type ]
4 of 20 · only you can edit these

┌──────────────────────────────────────────────────────────────────┐
│ Triage refinement                                              ⋯ │
│ Payments team, Ops · edited 2 Dec                                │
├──────────────────────────────────────────────────────────────────┤
│ Smaller / Planning combo                                       ⋯ │
│ Payments team · 3 stages · edited 28 Nov                         │
├──────────────────────────────────────────────────────────────────┤
│ Smaller than 5                                                 ⋯ │
│ Not on in a team · a stage of Smaller / Planning combo           │
├──────────────────────────────────────────────────────────────────┤
│ Risk poll  [Needs fixing]                                      ⋯ │
│ Payments team (hidden there until fixed) · edited 3 Nov          │
└──────────────────────────────────────────────────────────────────┘
```

- The row is a link to the editor. Order: by title, case-insensitive.
- Row menu: Edit, Turn on in teams…, Duplicate, Copy JSON, Delete.
- **Duplicate** opens the editor on a copy with `-copy` added to the `id`. **Copy JSON** puts the canonical text on the clipboard (two-space indent): that text is the `kind.json` for a pull request.
- **Delete** confirms and names the teams: "Delete Triage refinement? It's on in Payments team and Ops and disappears from their rooms. Rounds already running keep their copy. This can't be undone." If it is the only type on in a team, the Worker refuses (409 `last_kind`) and the message names the team.
- At 20 types, New and Duplicate are disabled with "Delete a voting type to add another".

Empty and ineligible states:

- **No types yet, owner or admin somewhere:** "A voting type is what a room votes with: a deck, a poll, a yes/no question. Save your own here and turn them on for your teams." with `New voting type`.
- **Not owner or admin of any team, no types:** "Voting types are created by team owners and admins. Create a team, or ask your team's owner to make you an admin." with a link to Your teams. No New button.
- **Not owner or admin of any team, has types** (the role was lost): the list works; New and Duplicate are disabled with "Creating voting types needs an owner or admin role in a team. You can still edit and delete these."

### 4.2 Editor

```
← My voting types

Triage refinement                               [ Teams (2) ]  [ Save ]
On in Payments team and Ops. Saving changes it there from the next round.

┌ JSON ──────────────────────────────┐  ┌ Preview ───────────────────┐
│ {                                  │  │ Does it fit?               │
│   "schema": 1,                     │  │ ( ) 🟢 Fits                │
│   "id": "triage",                  │  │ (•) 🟡 Probably            │
│   "title": "Triage refinement",    │  │ ( ) 🔴 Doesn't fit         │
│   "prompt": "Does it fit?",        │  │ ( ) ❓ Question            │
│   …                                │  │ No answer counts as        │
│                                    │  │ “🟡 Probably”.             │
│                                    │  │                            │
│                                    │  │ [ Reveal ]                 │
└────────────────────────────────────┘  └────────────────────────────┘
[ Format ]  [ Start from ▾ ]   1.1 of 4 KB

✗ 2 problems
  • options[1].label must be 1 to 40 characters, no outer spaces
  • the kind has an unknown key "colour"
```

The flow is: paste the JSON, read the problems, try the preview, Save, choose teams.

- **JSON.** A `wa-textarea` in a monospace font, spellcheck off. New types start empty with the placeholder "Paste the JSON for a voting type". On paste, a surrounding Markdown code fence is stripped, since the text usually comes from an AI assistant. `Format` re-indents valid JSON. `Start from` fills the editor with Point voting or any plugin type as a starting point; like Duplicate, it adds `-copy` to an `id` that is reserved or already one of yours.
- **Getting the JSON.** Under an empty editor: "Describe the voting type to Claude with the `voting-kind` skill, or give any assistant the instructions." with `Copy instructions for an AI assistant`, which copies the text of `kind-skill/SKILL.md` (the build copies it into `public/`).
- **Title.** The page heading is the manifest's `title` once it parses, else "New voting type".
- **Two columns** above 900 px, stacked below (JSON, problems, preview).
- **Save** is enabled when the text is valid and differs from what is saved. It stores the type and stays on the page with "Saved". The first save of a new type replaces the URL with `/voting-types/:kindId` and opens the Teams dialog (4.5).
- **Leaving with unsaved changes** asks "Discard your changes?" (also on tab close).
- **In-use line.** When the type is on anywhere, the line under the heading says where and that saving changes it there from the next round.

### 4.3 The live check

The text is checked 200 ms after the last keystroke, with the same functions the Worker runs on save (section 7.2). What `checkManifest` reports is shown word for word, so a problem reads the same here, in the Worker's answer and in `check-plugins.ts`.

| State    | Below the editor                                                      | Preview                     | Save     |
| -------- | --------------------------------------------------------------------- | --------------------------- | -------- |
| Empty    | nothing                                                               | "The preview appears here." | disabled |
| Not JSON | "✗ Not valid JSON: {the parser's message}"                            | last valid version, dimmed  | disabled |
| Problems | "✗ N problems" and the list, one per line, in a `role="alert"` region | last valid version, dimmed  | disabled |
| Valid    | "✓ Valid · radios · 4 options · most chosen answer"                   | live                        | enabled  |

Problems from the set rules are worded for this page: `"id": you already have a voting type with the id "triage" (Triage refinement)`, `next[0].kind names "smaller-than-5", which is not one of your voting types. Save that one first.`, and `Saving this would break "Smaller / Planning combo": its "next" rules would chain more than 3 voting types.` If the server refuses a save the client thought was valid (another tab changed something), its problems show in the same list.

### 4.4 Preview

One component, `KindPreviewComponent`, used by the editor and by the team page's View dialog. It renders the real `KindSettingsComponent`, `BallotComponent` and `OptionResultsComponent` by providing a small in-memory stand-in for `RoomService` on the component (the shape of `src/testing/room-service-stub.ts`, as shipping code). No Yjs, no socket.

- Three voters: **You**, **Ana** (answers the first option) and **Ben** (doesn't answer, so `defaultValue` and "no answer" are visible).
- The settings form works; the ballot waits for required settings exactly as in a room.
- `Reveal` shows the per-person answers, the per-option rows for `per-option` layouts, and the result line from the real `summarize`. `New round` resets. With `"visibility": "live"`, answers show as they are given. Ticking an `anonymous` checkbox hides the names.
- With `closeWhen`, the round also closes by itself once all three have answered, as the server would close it; `Answer for Ben` makes that reachable.
- With `next` rules, a round that closed by itself (or whose `Time’s up` was pressed) names the stage that follows ("Next: Smaller than 5") as a link that previews that stage, with `← Stage 1`. After `Reveal` it doesn't: as in a room, Reveal shows the stage as it is.
- No confetti in the preview; a line says "🎉 Everyone agrees" instead.

### 4.5 Turn on in teams

A dialog, opened by `Teams` in the editor, by "Turn on in teams…" in the list, and automatically after the first save.

```
┌ Turn on “Triage refinement” in teams ────────────────────────────┐
│ Everyone in a team where it is on can pick it in that team's     │
│ rooms.                                                           │
│                                                                  │
│ Payments team        owner                               [ on  ] │
│ Ops                  admin                               [ on  ] │
│ Platform             admin                               [ off ] │
│                                                                  │
│ Only teams where you're the owner or an admin can be turned on.  │
│                                                        [ Done ]  │
└──────────────────────────────────────────────────────────────────┘
```

- One `wa-switch` per team where the person is owner or admin, labelled with the team's name. Each switch applies at once (one request) and shows what is stored; a failure shows inline under it: "Platform already has 12 voting types of its own on. Turn one off first."
- The first switch-on in a team adds the type there (section 5). After that the team's owner and admins can turn it off and on from the team page as well.
- A team where it is on but the person is now only a member is listed with a disabled switch and "You're a member here: only an owner or admin can turn it off."
- A type that needs fixing can't be turned on anywhere ("It needs fixing before it can be turned on anywhere."); it can still be turned off.
- No team to show: "You're not the owner or an admin of a team right now."

## 5. Team page: Voting types

A third `wa-details`, between Members and Archived rooms. It is the team's one list of what its rooms offer.

```
▾ Voting types (5)
  Point voting                    [Built-in]                               [ on  ]
  Planning Poker                  [Built-in]                               [ off ]
  Triage                          [Built-in]                               [ on  ]
  Triage refinement               [Custom · by Dana K.]          [ View ]  [ on  ]
  Risk poll  [Unavailable]        [Custom · by Priya S.]         [ View ]  [ off ]

  2 of 12 voting types of the team's own on · Everyone in the team can pick these in any room.
  Create a voting type    My voting types →
```

- **Rows.** The built-in types first (Point voting, then `plugins/` in their order), badge **Built-in**. Then the saved types by title, badge **Custom · by {name}** ("a former member" when the account is gone).
- **Members** see the types that are on, with View on saved ones. No switches, no links.
- **Owners and admins** see every built-in type, every saved type that was ever added to the team (on or off), and their own saved types not yet added. Each row has a `wa-switch` labelled "Turn on {title}" / "Turn off {title}". A switch applies at once; a refusal shows inline under the row, and the list reloads.
- **Adding.** A saved type not yet added shows only to its creator, as owner or admin. Their first switch-on adds it; from then on it shows to every owner and admin. Other admins never see someone else's types that were never added, so they can't bring them in. Turning it off keeps the row (and who added it).
- **At least one on.** Turning off the last type that is on fails with "A team needs at least one voting type on. Turn another one on first." A built-in type that is off has its button hidden in the team's rooms.
- **Unavailable** marks a saved type that no longer passes the check (section 8). It isn't offered in rooms and can't be turned on until its creator fixes it; it can be turned off.
- **View** (everyone, saved types) opens a dialog with the preview (4.4) and the JSON, read-only, including the JSON of any stages its `next` rules lead to. Buttons: `Copy JSON` and `Copy to my voting types`, which opens the editor on a copy. A member can view only the types that are on.
- The data rides on the team page's existing 30-second poll (`TeamDetailDto.kinds`: summaries only, no definitions).

## 6. The room picker

**Team rooms.** `TeamRoomPageComponent` loads `GET /teams/:id/kinds` and passes it through `TeamSessionViewComponent` to `RoomViewComponent` (inputs `team` and `kindList`). The picker offers exactly what the team has on.

```
[ Point voting ]  [ Planning Poker ]  [ Triage ]  [ T-shirt sizes ·Custom ]
```

Order, left to right:

1. **Core:** Point voting, only if on. No badge.
2. **Plugin types** that are on, in `plugins/` order. No badge.
3. **Saved types** that are on, by title. Badge **Custom** (`wa-badge variant="brand" appearance="outlined" pill`). The button's `title` says "By Dana K. · only in this team".

**Quick rooms** offer every built-in type (core and every plugin type, with no badge and no toggle), plus, for a signed-in person, their own usable saved types and those on in any team they are in, each once (`GET /kinds/available`), badge **Custom**, always shown. When the room plays a saved type this person's picker doesn't offer (someone else's), the picker adds it as the picked button, **Custom** and disabled, until the room picks another type. `room/quick-kinds.ts` is imported dynamically by the room, so `AuthService` and the API client stay out of the initial bundle. It asks `AuthService.ready()` and never sends anyone to log in; signed out, or if the request fails, it offers nothing extra. The websocket gate doesn't change.

All buttons stay `role="radio"` in the existing group, and the badge text is part of the accessible name. Saved types behave like plugin types.

Rules the engineer needs:

- **A round keeps its copy.** Picking a saved type writes its resolved definition into the room doc, exactly like a plugin type, plus a `session` key `kindRev` (the type's `rev` from the API). Nothing else reads the list while a round runs.
- **New Round takes the latest version.** If the picked kind is a saved type and the client's list has a higher `rev` than the doc's `kindRev`, `newRound()` writes the newer definition and `rev` in the same transaction. Picking the same type again does the same. A client with a stale list never has a higher `rev`, so it can't downgrade the room.
- **Loading the list.** When the room page opens, each time a session becomes live, and when the tab becomes visible (at most once a minute, `KINDS_REFRESH_MS`). A failed load keeps the previous list.
- **Turned off while picked.** If the picked kind isn't offered any more (turned off, deleted, or needing fixing), the picker still shows it, from the doc's copy, with a neutral **Removed** badge and the `title` "Turned off for this team. It stays until the room picks another type." It is disabled, so it can't be picked again once the room moves on. The same holds for Point voting when the team turned it off and the room picked it.
- **Point voting off.** A fresh room (no votes yet) that never picked a type, and so plays the default, Point voting, moves to the first type that is on. A room that picked Point voting behaves like any picked type: it stays, marked Removed, until it moves on.
- **Nothing playable on.** If every type that is on is a saved type that needs fixing, the picker offers Point voting as the fallback, so a room can always vote.
- **Not enforced by the Durable Object.** As with plugin types, the room doc accepts any valid kind a client writes. The list decides what the picker offers and nothing more, in line with the app's stance on anonymity.
- **Same title twice** in one picker: the saved one adds its creator's name, "Triage · Dana K.".

Later: push list changes through the lobby socket; fold the types into a menu when the row wraps past two lines.

## 7. Rules

### 7.1 Two ids

- The **manifest id** is the `id` in the JSON (`triage`). It must be unique among its creator's types and is what their `next` rules name. It may not be `points`, or start with `custom-`. It may equal a plugin's id (someone tweaking `triage` keeps the name): the two never meet in a room.
- The **kind id** is generated on first save: `custom-` plus 20 hex characters. It is the row's key, the id in API paths, and the `id` of the `ResolvedKind` a room gets (stages inlined by `next` carry their own). History entries record it as `kindId`.

`scripts/check-plugins.ts` refuses plugin folders whose name starts with `custom-`, through a `CUSTOM_KIND_PREFIX` constant in `kind.ts`. With that, a saved type can't collide with a core kind, with a plugin kind present or future, or with another person's type in the same team, and no lookup is needed to prove it. The kill switch still works: a `custom-…` id can go into `DISABLED_KINDS`.

### 7.2 One check path

1. `JSON.parse`.
2. `checkManifest`: strict, the call `check-plugins.ts` makes for a `kind.json`.
3. The set rules, against the creator's other types (below).
4. `resolveKind`: the stages its `next` rules name are inlined.
5. Every manifest id in the result is replaced by that type's kind id.
6. `parseKind`: the result has to be something a room accepts.

- **Editor:** all of it, live, for the messages and the preview.
- **Worker on save:** all of it again; it is the authority. It stores the checked kind re-serialised, never the submitted text (as `check-plugins.ts` does).
- **Worker on read** (a team's list): all of it again with the running code. A type that fails is left out of the list and flagged, never rewritten.
- **Room:** `parseKind` on what is in the doc, as today.

The **set rules** treat a person's types as their own plugins folder: the manifest id isn't reserved or already used by another of their types, every `next` names one of their types, and every chain resolves within `KIND_LIMITS.depth`. They are the rules `check-plugins.ts` applies to `plugins/`; move them into `kind.ts` as one function (`checkKindSet`) used by the script, the Worker and the editor. It returns findings, not sentences, so the script keeps its own wording: its output must not change (`party/plugins-check.spec.ts` pins it). A save is refused only for problems it introduces, to the saved type or to another type that names it.

### 7.3 `next`

A `next` rule names another of the creator's own types by manifest id. Stages are inlined when a team's list is built, so a stage doesn't have to be on in the team and doesn't count toward the team's cap; turn on only the first stage unless the others should be pickable on their own. Later stages have to be saved first. To chain into a plugin type, copy it into My voting types.

### 7.4 Caps

| Cap                         | Value                        | Enforced                                                                                                       |
| --------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Voting types per person     | 20 (`LIMITS.kindsPerPerson`) | In the insert statement. 409 `kind_limit`.                                                                     |
| Saved types on per team     | 12 (`LIMITS.kindsPerTeam`)   | In the turn-on statement. 409 `kind_limit`. Built-in types don't count; saved types that are off don't either. |
| At least one type on        | 1                            | In the turn-off and delete statements. 409 `last_kind`.                                                        |
| Size of one manifest        | `KIND_LIMITS.bytes` (4096)   | On the canonical text (two-space indent), which is what Copy JSON gives.                                       |
| Size with stages inlined    | 16 KiB                       | On save and on read. Bounds what goes into a room doc.                                                         |
| Request body                | 48 KiB                       | Before parsing. 413 `too_large`.                                                                               |
| Everything in `KIND_LIMITS` | unchanged                    | By `checkManifest`.                                                                                            |

A saved type may also be a game (a kind with `script.scenes`, `scripted-kinds.md`). A game is measured on its minified JSON against `KIND_LIMITS.gameBytes` (32 KiB) instead of the 4096-byte manifest cap, and that same 32 KiB bounds it in place of the inlined-size cap; the request body cap is 48 KiB so a full game fits. It still takes one saved-type slot.

Types that need fixing count toward both caps. The two new caps live in `LIMITS` (`team-api.ts`), not in `KIND_LIMITS`, whose entries the skill's Limits table must list (`SKILL-05`).

## 8. Edge cases

| Case                                                           | Rule                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The creator stops being owner or admin of a team where it's on | It stays on. The creator can still edit it, and edits reach new rounds. They can't turn it off or on there any more; the team's owner and admins can (question 2).                                                                                                                                                                          |
| The creator is no longer owner or admin of any team            | They keep their types: edit and delete. They can't create or duplicate (403 `not_eligible`).                                                                                                                                                                                                                                                |
| The creator leaves or is removed from a team                   | Their types stay on there, and their edits keep reaching new rounds (owner decision, question 2). The team's owner and admins can turn them off. The Remove and Leave confirms don't mention them.                                                                                                                                          |
| The creator rejoins                                            | Nothing changes: the team's settings stayed. They start as a plain member.                                                                                                                                                                                                                                                                  |
| The creator edits a type that's in use                         | Saved for every team at once. Rounds in progress keep their copy; a room takes the new version at its next New Round (section 6). An edit that fails the check can't be saved, so an edit can't break a team.                                                                                                                               |
| The creator deletes a type that's in use                       | The confirm names the teams. It leaves every team (its settings rows go in the same batch). A room that has it picked keeps playing its copy, shown as Removed, until it picks something else. History entries keep their title and labels. If it is the only type on in a team, the delete is refused (409 `last_kind`, naming the teams). |
| Deleting a type another of their types names in `next`         | Refused, 409 `kind_in_use`: "Smaller / Planning combo uses this as a next stage. Change that first."                                                                                                                                                                                                                                        |
| Id rename (the `id` in the JSON)                               | Allowed. Rooms, teams and history use the kind id, so nothing is orphaned. Refused only if the new id is taken or reserved, or another of their types still names the old one in `next`.                                                                                                                                                    |
| Name clashes (titles)                                          | Never blocked. When two buttons in one picker would read the same, the saved one adds its creator's name: "Triage · Dana K.".                                                                                                                                                                                                               |
| The creator's account is deleted                               | Account deletion is off today (`docs/accounts/central-login-plan.md`, 6.7). The types stay on, frozen: nobody can edit them, and any owner or admin can turn them off. A missing name shows as "a former member".                                                                                                                           |
| A team is deleted                                              | Its `team_kind_settings` rows cascade. The types stay with their creators.                                                                                                                                                                                                                                                                  |
| A type is invalid after a schema change                        | Kept as it is. Every read checks with the running code; a type that fails is left out of pickers, shown as Unavailable on team pages and Needs fixing to its creator, with the current problems in the editor. Its settings stay, so fixing it brings it back everywhere. It can't be newly turned on meanwhile (409 `invalid_kind`).       |
| Every type on needs fixing                                     | It still counts as on for the "at least one" rule; the picker falls back to Point voting so rooms can vote.                                                                                                                                                                                                                                 |
| A stage is edited                                              | The `rev` of every type that inlines it goes up, so rooms take the change at New Round.                                                                                                                                                                                                                                                     |
| Team at 12, person at 20                                       | The switch shows the 409's message; New is disabled with its hint.                                                                                                                                                                                                                                                                          |
| Two admins turn off the last two types at once                 | One wins; the other gets 409 `last_kind`. The guard is in the statement.                                                                                                                                                                                                                                                                    |
| The same person saves from two tabs                            | Last save wins. There is one editor per type by definition.                                                                                                                                                                                                                                                                                 |
| Someone turns the same type on and off quickly, or twice       | On and off are idempotent (204 either way).                                                                                                                                                                                                                                                                                                 |
| The accounts service is down                                   | 503 as for other team reads; the picker keeps its previous list.                                                                                                                                                                                                                                                                            |
| A harmful type                                                 | Types are text only, rendered through Angular's escaped bindings, and visible to invited team members. A team owner or admin turns it off; the repository owner can add its id to `DISABLED_KINDS` or delete the row in D1.                                                                                                                 |

Accessibility: problem lists are `role="alert"` and are announced when they change, not on every keystroke (the 200 ms debounce). Switches are labelled with the team's name (Teams dialog) or "Turn on/off {title}" (team page). Badges are text, never colour alone.

## 9. The plugins lane and the skill

|                 | Saved voting type                                                     | Plugin in `plugins/`                                                       |
| --------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| For             | Trying an idea with your own teams, today                             | Sharing a proven type with every team                                      |
| Gets there by   | Paste, Save, turn on                                                  | Pull request, checks, deploy                                               |
| Who sees it     | Teams where it is on, always in the picker; its creator's quick rooms | Every team, on by default; and every quick room, as soon as it is deployed |
| Checked by      | The same `checkManifest` and set rules, in the Worker                 | The same, in `check-plugins.ts`, plus the contract and e2e specs           |
| Changed by      | Its creator, any time                                                 | Another pull request                                                       |
| Switched off by | A team's owner or admin, `DISABLED_KINDS`                             | A team's owner or admin for their team, `DISABLED_KINDS` for everyone      |

**Promoting.** Copy JSON in My voting types gives the file. Save it as `plugins/<manifest id>/kind.json`, with its stages, and the repository owner commits it. There is no link between the two copies: after the merge a team's owner or admin turns the saved copy off, or both show in the picker (one Custom, one built-in).

**Changes to `kind-skill/SKILL.md`** (keep `party/kind-skill.spec.ts` green: examples stay valid manifests, and the Limits table still lists every `KIND_LIMITS` entry):

1. **"Your job", step 3.** The answer becomes: the complete JSON in one `json` block first, then how to use it, in this order:
   - "**In your own teams, now.** In Planning Poker open the account menu, then My voting types, then New voting type. Paste the JSON, check the preview, Save, and choose the teams to turn it on in. You need to be the owner or an admin of a team. You can change it any time."
   - "**For every team.** Send the JSON to the app's owner, who adds it to the repository as `apps/planning-poker/plugins/<id>/kind.json`."
     Lead with the first route. Give the second in full only when the person asks for the type to be in the repository or available to everyone.
2. **"Check, try, merge"** keeps its content under a heading for the repository route, after a new short section for the app route (the editor shows the same problems as the check, and the preview replaces running the app locally).
3. **"The file"** gains the two homes: in the app the `id` only has to be unique among your own voting types; in the repository it is the folder's name. In both, `points` and ids starting with `custom-` are taken.
4. **"A `next` rule"**: `kind` is "the `id` of another kind in the same place: your own voting types in the app, the plugins folder in the repository".
5. **Stages:** "An idea with stages needs one JSON per stage. In the app, save the later stages first and turn on only the first one."
6. **After the Limits table**, one sentence: "In the app a person can save 20 voting types and a team can have 12 of them on."

`plugins/README.md` gets a short "Try it in your own team first" section pointing at My voting types, and the `custom-` prefix joins rule 3.

## 10. API

All under `/api`, same conventions: JSON, errors as `{ error: { code, message, fields? } }`, 401 signed out, 404 for a team you're not in or a voting type that isn't yours (never 403), 403 for a member who lacks the role, same-origin writes, GETs without side effects. `kindRoutes` is mounted at `/api/kinds` (its own prefix, as `app.ts` requires). Types are in `src/app/shared/team-api.ts`.

```ts
type TeamRole = "owner" | "admin" | "member";
const canManage = (role: TeamRole): boolean => role !== "member";

/** A saved voting type's id: also a valid `KIND_ID`. */
const CUSTOM_KIND_ID = /^custom-[0-9a-f]{20}$/;

/** One of my voting types. */
interface CustomKindDto {
  id: string; // `custom-…`: the kind's id in rooms and history
  manifest: unknown; // as stored; `unknown` because it may no longer pass
  title: string;
  createdAt: number;
  updatedAt: number;
  problems: string[] | null; // why it can't be used right now, or null
  teams: { id: string; name: string }[]; // teams it is on in (all teams the caller is in)
}
interface MyKindsDto {
  kinds: CustomKindDto[];
  canCreate: boolean; // owner or admin of a team, and under the cap
  eligible: boolean; // owner or admin of a team, whatever the count
}

/** A saved type as a room picks it. */
interface TeamKindDto {
  kind: ResolvedKind; // its id and its stages' ids are `custom-…`
  rev: number; // the newest `updatedAt` of the type and the stages it inlines
  createdBy: string;
  createdByName: string | null;
}
/** What a team's room picker offers. */
interface TeamKindsDto {
  off: string[]; // built-in ids turned off
  kinds: TeamKindDto[]; // saved types on, usable only, by title
}
/** A signed-in person's quick rooms. */
interface AvailableKindsDto {
  kinds: TeamKindDto[];
}
/** In `TeamDetailDto.kinds`, for the team page. */
interface TeamKindSummaryDto {
  id: string; // a built-in id or `custom-…`
  title: string;
  builtIn: boolean;
  enabled: boolean;
  added: boolean; // a saved type its creator turned on here at some point
  createdBy: string | null;
  createdByName: string | null;
  usable: boolean;
}
/** For the View dialog: the saved manifests, this type's and its stages'. */
interface TeamKindViewDto {
  id: string;
  manifest: unknown;
  stages: unknown[];
  createdBy: string;
  createdByName: string | null;
  updatedAt: number;
}
```

| Endpoint                          | Who                                                                                   | Result                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /kinds`                      | any user                                                                              | `MyKindsDto`, by title                                                                                                                                                       |
| `POST /kinds {manifest}`          | owner or admin of any team                                                            | 201 `CustomKindDto`; 400 `invalid_kind` (`fields.manifest`: the problems, one per line); 403 `not_eligible`; 409 `kind_limit`, `id_taken`; 413 `too_large`                   |
| `GET /kinds/available`            | any user                                                                              | `AvailableKindsDto`: their own usable types and those on in any team they're in, each once, by title                                                                         |
| `GET /kinds/:kindId`              | creator                                                                               | `CustomKindDto`                                                                                                                                                              |
| `PUT /kinds/:kindId {manifest}`   | creator                                                                               | `CustomKindDto`; 400 `invalid_kind`; 409 `id_taken`; 413                                                                                                                     |
| `DELETE /kinds/:kindId`           | creator                                                                               | 204; 409 `kind_in_use`, `last_kind`                                                                                                                                          |
| `GET /teams/:id`                  | member                                                                                | `TeamDetailDto`, with `kinds: TeamKindSummaryDto[]`: built-in first, then the saved types the caller can see (members: those on; managers: also added-but-off and their own) |
| `GET /teams/:id/kinds`            | member                                                                                | `TeamKindsDto`                                                                                                                                                               |
| `GET /teams/:id/kinds/:kindId`    | member, for a saved type on; owner or admin, also for one added and off, or their own | `TeamKindViewDto`; 404 otherwise                                                                                                                                             |
| `PUT /teams/:id/kinds/:kindId`    | owner or admin. A saved type never added here: only its creator                       | 204, also when already on; 403 for a member; 404 for an unknown id or someone else's never-added type; 409 `kind_limit`, `invalid_kind`                                      |
| `DELETE /teams/:id/kinds/:kindId` | owner or admin                                                                        | 204, also when already off; 403 for a member; 409 `last_kind`                                                                                                                |
| Member and room endpoints         |                                                                                       | as in section 3.2                                                                                                                                                            |

Error codes are in `team-api.ts` as `KIND_ERROR_CODES`: `invalid_kind`, `kind_limit`, `id_taken`, `kind_in_use`, `not_eligible`, `last_kind`. A team path's `:kindId` must be a built-in id or match `CUSTOM_KIND_ID`, else 404 without a query, like the other path ids.

Building a team's list (`GET /teams/:id/kinds`, and the summaries in `GET /teams/:id`): one query for the team's settings rows joined to the saved types, then the check path of 7.2 per type. A creator's other types are fetched only when one of their types has `next`. The creator's membership plays no part.

## 11. Data model and migrations

Two migrations. 0005 is additive; 0004 rebuilds `team_members` (the one-off exception of 3.6). The features ship separately, admins first.

```sql
-- 0004_team_admins.sql: rebuild team_members (section 3.6)
PRAGMA defer_foreign_keys = ON;
CREATE TABLE team_members_new (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
INSERT INTO team_members_new SELECT team_id, user_id, role, joined_at FROM team_members;
DROP TABLE team_members;
ALTER TABLE team_members_new RENAME TO team_members;
CREATE INDEX team_members_user ON team_members (user_id);
```

```sql
-- 0005_custom_kinds.sql
-- A voting type someone saved. Only created_by edits or deletes it.
CREATE TABLE custom_kinds (
  id TEXT PRIMARY KEY NOT NULL,        -- 'custom-' + 20 hex: also the kind's id in rooms
  created_by TEXT NOT NULL,            -- account id (no foreign key, as elsewhere)
  manifest_id TEXT NOT NULL,           -- the "id" inside the JSON
  manifest TEXT NOT NULL,              -- the checked kind, re-serialised
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (created_by, manifest_id)     -- also the index for "my voting types"
);

-- A team's choices, as overrides of the defaults: a built-in type is on unless a row says
-- enabled = 0; a saved type is off unless a row says enabled = 1. A saved type's row exists once
-- its creator first turned it on in the team (added_by) and stays when it is turned off.
CREATE TABLE team_kind_settings (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  kind_id TEXT NOT NULL,               -- no foreign key: built-in ids have no row anywhere
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  added_by TEXT,                       -- saved types: the creator who first turned it on here
  changed_by TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, kind_id)
);
CREATE INDEX team_kind_settings_kind ON team_kind_settings (kind_id);
```

Titles are read from the manifest; there is no title column to keep in step.

### Statements that carry the rules

In the style of `store.ts`: the condition lives in the statement, so a concurrent role change can't slip between a check and a write. Each write is one statement; when it changes nothing, the route reads why (403, 404 or 409). The code is `party/api/kind-store.ts`.

- **Create:** `INSERT INTO custom_kinds … SELECT … WHERE EXISTS (a team_members row of the caller with role IN ('owner', 'admin')) AND (SELECT COUNT(*) FROM custom_kinds WHERE created_by = ?) < :limit`. A unique-index failure is 409 `id_taken`.
- **Turn on a saved type:** `INSERT INTO team_kind_settings … SELECT … FROM custom_kinds k WHERE k.id = ? AND (the caller is a manager of the team) AND (k.created_by = :caller OR a settings row for it exists in the team) AND (saved types on in the team, other than this one) < :limit ON CONFLICT DO UPDATE SET enabled = 1`. `added_by` is written only by the insert. The route checks first that the type passes today's check (409 `invalid_kind`).
- **Turn on a built-in type:** an upsert of `enabled = 1`, guarded by the caller being a manager.
- **Turn off** (either kind): an upsert or update of `enabled = 0`, guarded by the caller being a manager **and** at least one other type staying on: `(built-in voting ids without an enabled = 0 row, other than this one) + (saved types on, other than this one) >= 1`. The built-in ids are bound as JSON (`json_each`).
- **Delete a saved type:** one batch: delete the type if it is the caller's and no team where it is on would be left with nothing else on, then delete its settings rows only if the type is gone.
- **Leaving, removal, joining:** don't touch the settings. A creator's types stay on.

### The deploy window

The old Worker keeps running for a moment after each migration.

- **0004.** Requests that hit `team_members` during the swap may fail for a moment (accepted, 3.6). The old Worker only writes `'owner'` and `'member'`, and no admin exists until the new Worker makes one; an old isolate that meets an admin can't let them leave, be removed or be made owner until it is replaced.
- **0005.** The old Worker doesn't know the tables, and nothing it does touches them.
- **New client, old Worker:** the `/kinds` and `/teams/:id/kinds` endpoints answer 404 for those seconds. A team room picker offers Point voting until the list loads; a quick room offers the built-in types; My voting types shows its load error with Try again.

### Deleting

Deleting a team cascades to `team_kind_settings`. Deleting a saved type deletes its settings rows in the same batch (there is no foreign key). Room docs that hold a copy of a deleted type keep it.

## 12. Implementation order

Built in this order, each step a commit (admins first):

1. **Admin role.** `0004` (the rebuild), the `store.ts` statements of 3.6, `managerAccess`, the two new endpoints, `TeamRole` and `canManage`, member list menus and badges, `RoomMenuComponent`, the landing badge, admins managing admins, the outgoing owner becoming an admin. Worker tests: every row of 3.2 for each role, and the races.
2. **Contract for saved types:** `CUSTOM_KIND_PREFIX` in `kind.ts` and its refusal in `check-plugins.ts`; `checkKindSet` moved out of the script; `shared/custom-kind.ts`; `kinds/builtin.ts`; the DTOs, `LIMITS` and `KIND_ERROR_CODES` of sections 7 and 10; `TeamApiService` methods and the test stub.
3. **Data and API:** `0005`, `party/api/kind-store.ts` and `party/api/kinds.ts`, the team kind routes, `TeamDetailDto.kinds`. Worker tests: permissions per endpoint, caps, the last-type guard, a stored manifest that no longer passes.
4. **Room picker:** `team` and `kindList` on `RoomViewComponent`, loading on the team room page, quick rooms' `quick-kinds.ts`, badges, `kindRev` and the New Round upgrade, the Removed state.
5. **My voting types and the team page:** the routes, list, editor with the live check, `KindPreviewComponent` with its stand-in room, the Teams dialog, the account menu link, `SKILL.md` copied into the build, and the team page's Voting types (section 5).
6. **Smoke test:** a creator saves a type and turns it on for a team; a member votes with it in a team room and can't edit it (`e2e/smoke.spec.ts`).
7. **Words:** `kind-skill/SKILL.md` and `plugins/README.md` per section 9; `apps/planning-poker/CLAUDE.md`.

## 13. Open questions for the owner

1. **Admins and other admins.** Answered: admins manage each other (promote, demote, remove), and nobody can act on the owner.
2. **What a team keeps when its creator's role changes.** Answered: everything. A creator who is demoted, leaves or is removed keeps their types on in the team and can still edit them; edits reach new rounds. A deleted account's types stay on, frozen. The team's owner and admins can turn any of them off.
3. **After a transfer, the old owner becomes an admin.** Answered: yes, in the same batch as the promotion.
4. **Caps.** Answered: 20 saved types per person, 12 saved types on per team.
5. **Quick rooms.** Answered: a signed-in person gets their own saved types and those on in their teams; signed out, the built-in types only, and nobody is sent to log in.
6. **Does the confidence check count toward "at least one type on"?** It used to be a room mode and didn't. It is now a plugin voting type (`plugins/confidence`, with a `timer` and `closeWhen: { "all": "yes" }`), so it counts like any other.
