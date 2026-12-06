// A kind in a room: where it lives in the Yjs doc, which kinds are switched off, and how a
// closed round is recorded. Shared between the Angular client and the Durable Object
// (party/server.ts); keep it free of Angular / browser-only imports.
import {
  isAnonymous,
  optionLabels,
  parseKind,
  type ResolvedKind,
  type Settings,
  summarize,
} from "./kind";
import { type HistoryEntry, isFiniteNumber, isRecord } from "./room-protocol";

// Yjs `session` keys. Clients write them, except that the server writes `stage` (and the
// settings it carries over, and a new `round`) when it closes a round of a kind with `next`
// rules, and `result` whenever it closes a round.
/** The kind the room picked, resolved. Missing = the room plays the default kind. */
export const KIND_KEY = "kind";
/** The kind being played instead, once a `next` rule moved the room on. Cleared by New Round. */
export const STAGE_KEY = "stage";
/**
 * A game's running state (`ScriptState` in kind-script.ts: `{ vars, steps }`), written by the
 * server only, when it runs a scene's script. Read it with `parseScriptState`; ignored (fresh
 * start) while `stage` is unset.
 */
export const SCRIPT_KEY = "script";
/** The round's settings (see `parseSettings`), stored as one replaced value. */
export const SETTINGS_KEY = "settings";
/**
 * The `rev` (TeamKindDto) of the saved voting type the room picked, written with it. New Round
 * (and picking it again) takes a newer version from the team's list; never an older one.
 */
export const KIND_REV_KEY = "kindRev";
// Rooms written by older clients may also hold `labs` (a toggle that's gone); nothing reads it.

// A round and its result (`session` keys). Every round has an id: a client writes a fresh one
// whenever it starts a round (Reset, New Round, picking a kind), and the server does when a `next`
// rule moves the room on. Only the server closes a round: it writes the round's frozen result,
// tagged with that id. The round is revealed while the result's id is the round's id, so a Reset
// racing a close always ends in one state (the new round, voting) and a close request for a round
// that has moved on is refused. Rooms written by older clients may also hold `phase`; nothing
// reads it.
/** The current round's id (text; a room that never wrote one is round ""). */
export const ROUND_KEY = "round";
/** The last closed round's result (`RoundResult`), written by the server only. */
export const RESULT_KEY = "result";

/** A closed round as the server froze it: the ballots that counted (peerId → vote). */
export interface RoundResult {
  round: string;
  votes: Record<string, string>;
}

/** The round id stored in a room ("" when none was written yet). */
export function roundId(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

/** A fresh round id. */
export function newRoundId(): string {
  return crypto.randomUUID();
}

/**
 * The result of the current round, when it is closed (the stored result belongs to it); null
 * while it is being voted on. Arguments are the stored `round` and `result`, as they are.
 */
export function revealedResult(roundRaw: unknown, resultRaw: unknown): RoundResult | null {
  if (!isRecord(resultRaw) || resultRaw["round"] !== roundId(roundRaw)) return null;
  const raw = resultRaw["votes"];
  const votes: Record<string, string> = {};
  if (isRecord(raw)) {
    for (const [peerId, vote] of Object.entries(raw))
      if (typeof vote === "string") votes[peerId] = vote;
  }
  return { round: roundId(roundRaw), votes };
}

// The room's countdown (`session` keys). The room's free timer and a kind's `timer` share
// them: `timerState` is `idle` | `running` | `paused`, `timerEndTime` is when a running one ends
// and `timerRemainingOnPause` the seconds a paused one has left. A kind's countdown is started by
// a client (on the server's clock, as the client estimates it) and never paused; the server
// closes the round at its end and clears the keys whenever it closes a round.
export const TIMER_STATE_KEY = "timerState";
export const TIMER_END_KEY = "timerEndTime";
export const TIMER_PAUSED_KEY = "timerRemainingOnPause";

/**
 * When the running countdown of a round of `kind` ends (server clock), or null: the kind has no
 * `timer`, or nobody started it yet. Arguments are the stored timer keys, as they are.
 */
export function kindDeadline(kind: ResolvedKind, state: unknown, end: unknown): number | null {
  return kind.timer && state === "running" && isFiniteNumber(end) ? end : null;
}

/**
 * The kill switch: ids of plugin kinds that are off everywhere. Rooms playing one fall back to
 * the default kind, and nobody can pick it. A merged plugin kind is live in every room at once, so
 * this is how to take one back quickly.
 */
export const DISABLED_KINDS: readonly string[] = [];

/**
 * The kill switch for scripted kinds (games, and the scenes a room stores as `stage`): false
 * makes `roomKind` refuse every kind with `script`, so rooms playing one fall back to the default
 * kind, as for DISABLED_KINDS.
 */
export const SCRIPTS_ENABLED: boolean = true;

const disabled = (kind: ResolvedKind): boolean =>
  DISABLED_KINDS.includes(kind.id) || (kind.next ?? []).some((rule) => disabled(rule.kind));

/**
 * A kind stored in a room, or null for anything a room can't play. `scripts`: whether kinds
 * with `script` are playable (SCRIPTS_ENABLED; a parameter for the tests).
 */
export function roomKind(raw: unknown, scripts = SCRIPTS_ENABLED): ResolvedKind | null {
  const kind = parseKind(raw);
  return kind && !disabled(kind) && (scripts || !kind.script) ? kind : null;
}

/**
 * The kind a room plays per its stored keys: the `stage` its `next` rules led to, else the picked
 * kind; null when no playable kind is stored (the room plays the default kind).
 */
export function playedKind(kindRaw: unknown, stageRaw: unknown): ResolvedKind | null {
  const picked = roomKind(kindRaw);
  return picked && (roomKind(stageRaw) ?? picked);
}

/** The history entry of a closed round. `ballots` (peerId → vote) are the votes that count. */
export function roundEntry(
  kind: ResolvedKind,
  settings: Settings,
  ballots: Record<string, string>,
  players: Record<string, string>,
  story: string,
  timestamp: number,
): HistoryEntry {
  const { outcome, line } = summarize(kind, settings, Object.values(ballots));
  const anonymous = isAnonymous(kind, settings);
  const texts = (type: "text" | "url"): string[] =>
    (kind.settings ?? []).flatMap((field) => {
      const value = field.type === type ? settings[field.key] : undefined;
      return typeof value === "string" && value.trim() ? value.trim() : [];
    });
  const url = texts("url")[0];
  // Sorted and renumbered, an anonymous round keeps its counts and nothing about who voted
  const votes = anonymous
    ? Object.fromEntries(
        Object.values(ballots)
          .sort()
          .map((value, i) => [`a${i + 1}`, value]),
      )
    : ballots;
  return {
    story: story.trim() || (texts("text")[0] ?? ""),
    timestamp,
    votes,
    players: anonymous ? {} : players,
    kindId: kind.id,
    kindTitle: kind.title,
    outcome,
    line,
    labels: optionLabels(kind, settings),
    ...(anonymous ? { anonymous } : {}),
    ...(url ? { url } : {}),
  };
}
