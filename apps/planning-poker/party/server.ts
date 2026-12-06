import type { Connection, ConnectionContext } from "partyserver";
import { YServer } from "y-partyserver";
import * as Y from "yjs";
import { DEFAULT_KIND } from "../src/app/kinds/core";
import {
  closesNow,
  missingSettings,
  nextKind,
  parseSettings,
  parseVote,
  type ResolvedKind,
} from "../src/app/shared/kind";
import {
  KIND_KEY,
  kindDeadline,
  newRoundId,
  playedKind,
  RESULT_KEY,
  ROUND_KEY,
  type RoundResult,
  revealedResult,
  roomKind,
  roundEntry,
  roundId,
  SCRIPT_KEY,
  SETTINGS_KEY,
  STAGE_KEY,
  TIMER_END_KEY,
  TIMER_PAUSED_KEY,
  TIMER_STATE_KEY,
} from "../src/app/shared/kind-room";
import {
  initialScriptState,
  isGame,
  parseScriptState,
  runScript,
  type ScriptState,
} from "../src/app/shared/kind-script";
import {
  type HistoryEntry,
  isRecord,
  parseClientMessage,
  type ServerMessage,
} from "../src/app/shared/room-protocol";
import { CLOSE_CODES, sessionIdOfChannel } from "../src/app/shared/team-api";
import type { Env } from "./api/env";
import { roomAccess } from "./api/store";
import { CLIENT_ID_KEY, connectedPeople } from "./connected-players";

/**
 * Request header carrying the signed-in user's id into a team room. Only the Worker sets it
 * (party/gate.ts strips any copy a client sends), after checking the session cookie, team
 * membership and that the session is open.
 */
export const USER_ID_HEADER = "x-pp-user-id";
/** Connection state key holding the user id the Worker attached at connect (team rooms). */
export const USER_ID_KEY = "ppUserId";

const SNAPSHOT_KEY = "snapshot";
/** WebSocket readyState values (the same on workerd and in the fakes). */
const OPEN = 1;
const CLOSED = 3;
/** Transaction origin for the server's own writes (so they don't re-trigger evaluation). */
const SERVER_ORIGIN = "planning-poker-server";
/**
 * How long a player who dropped out without answering still counts as a voter who hasn't
 * answered (a reload, a brief network drop), in ms.
 */
export const PRESENCE_GRACE_MS = 30_000;

/** Why a round is being closed: on its own (`closeWhen`), its countdown ran out, or Reveal. */
type CloseCause = "auto" | "timer" | { kind: string; round: string };

// One Durable Object per room. The Yjs doc lives in memory while clients are
// connected; a full-state snapshot is written to the DO's own storage so the
// room survives everyone leaving (equivalent to y-partykit's `snapshot` mode).
//
// The DO closes every round (`closeRound`), of every kind: when a client asks (Reveal, a `close`
// message tagged with the round's id), for a kind with `closeWhen` (shared/kind.ts) once the
// round's voters have answered as the kind says, and for a kind with a `timer` when its countdown
// runs out (a DO alarm; a client starts it, or the server itself for `timer.autostart`). It
// records the round, freezes its result and reveals it, or moves the room on to the kind its
// `next` rules lead to, or for a game the scene its script goes to (never on Reveal; see
// docs/planning-poker/scripted-kinds.md).
//
// A round's voters: everyone connected (non-observers, by peerId, from server-side awareness),
// everyone with a ballot in the round (one who left still counts with it), and anyone who
// dropped out without answering in the last PRESENCE_GRACE_MS (a reload). Whether a round closes
// on its own is checked only when a ballot changes or someone switches to observing, never
// because someone left or joined.
export class PlanningPoker extends YServer<Env> {
  // NOTE: this class relies on `hibernate` being false (the partyserver default): the Yjs doc,
  // server-side awareness, the evaluation state below and getConnections() all live in memory
  // for as long as any socket is open.

  private evaluateQueued = false;
  /** A ballot changed (or someone started observing) since the last evaluation. */
  private closeTrigger = false;
  /** Connected players at the last look (see `trackPresence`). */
  private present = new Map<string, string>();
  /** When players who dropped out without observing were last seen (peerId → ms). */
  private readonly leftAt = new Map<string, number>();
  /** Deadline the DO alarm was last armed for (null = none armed by this instance). */
  private armedDeadline: number | null = null;

  override async onLoad(): Promise<void> {
    const snapshot = await this.ctx.storage.get<Uint8Array>(SNAPSHOT_KEY);
    if (snapshot) {
      Y.applyUpdate(this.document, snapshot);
    }
  }

  override async onSave(): Promise<void> {
    await this.ctx.storage.put(SNAPSHOT_KEY, Y.encodeStateAsUpdate(this.document));
  }

  override async onStart(): Promise<void> {
    await super.onStart();
    this.document.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin !== SERVER_ORIGIN) this.queueEvaluate();
    });
    this.document.getMap("votes").observe((event) => {
      if (event.transaction.origin !== SERVER_ORIGIN) this.closeTrigger = true;
    });
    // Fires when players join, leave (connection closed) or toggle observer
    this.document.awareness.on("change", () => this.queueEvaluate());
    // A countdown may have been running when the DO was evicted: make sure its deadline fires
    this.queueEvaluate();
  }

  /**
   * Every socket accepted here, by object. partyserver's own list (getConnections) is a Map keyed
   * by the connection id, which comes from the client's `_pk` query parameter: a second socket
   * with the same id replaces the first there, and the first stays open unseen. Revocation
   * (`disconnect`) and counting go through this set instead, so no socket can hide from them.
   */
  private readonly sockets = new Set<Connection>();

  override async onConnect(conn: Connection, ctx: ConnectionContext): Promise<void> {
    this.sockets.add(conn);
    const sessionId = sessionIdOfChannel(this.name);
    if (sessionId !== null) {
      const userId = ctx.request.headers.get(USER_ID_HEADER);
      if (!userId) {
        // Defence in depth: the Worker never routes an unauthenticated upgrade to a team room.
        this.refuse(conn, CLOSE_CODES.unauthorized, "Sign in required");
        return;
      }
      // Recorded before the check below, so a `disconnect` that runs meanwhile finds it.
      conn.setState((prev: unknown) => ({
        ...(isRecord(prev) ? prev : {}),
        [USER_ID_KEY]: userId,
      }));
      // The Worker's gate checked access before routing here, but a close or removal can commit
      // between that check and this connect, and its `disconnect` RPC may already have run. Check
      // again now that the socket is registered: either this read sees the change, or the change
      // came later and its `disconnect` will find this socket. The client can't send anything
      // until this returns (the 101 response waits for onConnect).
      const refusal = await this.teamRoomRefusal(sessionId, userId);
      if (refusal) {
        this.refuse(conn, refusal.code, refusal.reason);
        return;
      }
      // Closed by `disconnect` while the check ran
      if (conn.readyState !== OPEN) {
        this.sockets.delete(conn);
        return;
      }
    }
    super.onConnect(conn, ctx);
    // INVARIANT: send `time` before the reply to the client's first sync message. The client
    // treats a server that hasn't sent `time` by the time it syncs as outdated (RoomService
    // `serverOutdated`), and its sync completes with our reply to its first sync message. Nothing
    // may `await` between super.onConnect and this. Pinned by SRV-WIRE-03.
    this.sendTime(conn);
  }

  override onClose(conn: Connection, code: number, reason: string, wasClean: boolean): void {
    this.sockets.delete(conn);
    super.onClose(conn, code, reason, wasClean);
    // y-partyserver only fires an awareness change for the awareness ids it recorded on this
    // connection. A player known through `hello` alone leaves without one, so re-evaluate here.
    this.queueEvaluate();
  }

  override async onCustomMessage(conn: Connection, raw: string): Promise<void> {
    try {
      const msg = parseClientMessage(raw);
      if (msg?.type === "hello") {
        // Remember which awareness client this connection is (see connectedPlayers)
        const clientId = msg.clientId;
        conn.setState((prev: unknown) => ({
          ...(isRecord(prev) ? prev : {}),
          [CLIENT_ID_KEY]: clientId,
        }));
        this.queueEvaluate();
        return;
      }
      if (msg?.type === "close") this.closeRound({ kind: msg.kind, round: msg.round });
      // Reply with the server clock so the client can refresh its offset estimate
      this.sendTime(conn);
    } catch (err) {
      console.error("custom message failed", err);
    }
  }

  override async onAlarm(): Promise<void> {
    try {
      this.armedDeadline = null;
      await this.evaluate();
    } catch (err) {
      console.error("alarm failed", err);
    }
  }

  // --- RPC from the Worker (party/api). Not reachable over /parties: partyserver's fetch only
  // handles WebSocket upgrades and onRequest, never these methods. ---

  /**
   * Closes the sockets of `userId` (who was removed from or left the team), or every socket when
   * null (the session was closed or its team deleted). Returns how many were closed.
   */
  disconnect(userId: string | null, code: number, reason: string): number {
    let closed = 0;
    for (const conn of this.liveSockets()) {
      if (userId !== null && userIdOf(conn) !== userId) continue;
      try {
        conn.close(code, reason);
        closed++;
      } catch (err) {
        console.error("close failed", err);
      }
    }
    return closed;
  }

  /** Distinct signed-in people with an open socket here (several tabs count once). */
  participantCount(): number {
    const users = new Set<string>();
    for (const conn of this.liveSockets()) {
      const id = userIdOf(conn);
      if (conn.readyState === OPEN && id) users.add(id);
    }
    return users.size;
  }

  /** Sockets not yet closed (closed ones are dropped from `sockets` on the way). */
  private liveSockets(): Connection[] {
    const live: Connection[] = [];
    for (const conn of this.sockets) {
      if (conn.readyState === CLOSED) this.sockets.delete(conn);
      else live.push(conn);
    }
    return live;
  }

  /** Why `userId` may not be in team session `sessionId` right now, per D1 (null: they may). */
  private async teamRoomRefusal(
    sessionId: string,
    userId: string,
  ): Promise<{ code: number; reason: string } | null> {
    try {
      const access = await roomAccess(this.env.DB, sessionId, userId);
      if (!access?.member) return { code: CLOSE_CODES.removed, reason: "Not in this team" };
      if (!access.open) return { code: CLOSE_CODES.sessionClosed, reason: "Session closed" };
      return null;
    } catch (err) {
      console.error("room access check failed", err);
      // 1011: a server error; the client reconnects, through the gate again.
      return { code: 1011, reason: "Try again" };
    }
  }

  private refuse(conn: Connection, code: number, reason: string): void {
    this.sockets.delete(conn);
    try {
      conn.close(code, reason);
    } catch (err) {
      console.error("close failed", err);
    }
  }

  // --- Transitions ---

  private queueEvaluate(): void {
    if (this.evaluateQueued) return;
    this.evaluateQueued = true;
    // Don't write from inside another transaction's update/awareness handler
    queueMicrotask(() => {
      this.evaluateQueued = false;
      this.evaluate().catch((err) => console.error("evaluate failed", err));
    });
  }

  private async evaluate(): Promise<void> {
    this.trackPresence();
    if (this.closeTrigger) {
      this.closeTrigger = false;
      this.closeRound("auto");
    }
    // A kind's countdown: close the round at its deadline (the alarm brings us back then)
    let kind = this.playedKind();
    if (!kind || this.result() !== null) return;
    let deadline = this.deadline(kind);
    if (deadline !== null && Date.now() >= deadline) {
      this.expire();
      await this.onSave();
      // The close may have moved the room on to a kind whose countdown starts on its own
      kind = this.playedKind();
      if (!kind || this.result() !== null) return;
      deadline = this.deadline(kind);
    }
    deadline ??= this.autostart(kind);
    // The server's own writes don't come back here, so arm for whatever it started too
    if (deadline !== null && this.armedDeadline !== deadline) await this.armAlarm(deadline);
  }

  /**
   * Starts the countdown of a round of `kind` with `timer.autostart` (being voted on, none
   * running) once a player is connected. Returns its deadline, or null when it didn't start.
   */
  private autostart(kind: ResolvedKind): number | null {
    if (!kind.timer?.autostart || this.connected().players.size === 0) return null;
    const { seconds } = kind.timer;
    this.transact(() => this.startTimer(seconds));
    return this.deadline(kind);
  }

  /** The running countdown of a round of `kind` (server clock), if any. */
  private deadline(kind: ResolvedKind): number | null {
    return kindDeadline(kind, this.session.get(TIMER_STATE_KEY), this.session.get(TIMER_END_KEY));
  }

  /**
   * A kind's countdown ran out: close the round, counting the kind's default for whoever hasn't
   * chosen. Nobody there: nothing is recorded, and the round goes back to waiting for a start.
   */
  private expire(): void {
    if (this.connected().players.size > 0) {
      this.closeRound("timer");
      return;
    }
    const votes = this.document.getMap<unknown>("votes");
    this.transact(() => {
      for (const peerId of Array.from(votes.keys())) votes.delete(peerId);
      this.clearTimer();
    });
  }

  /**
   * Closes the current round, once (no-op when it is already closed):
   * - `"auto"`: only for a kind with `closeWhen`, once the round's voters (see the class comment)
   *   have answered as it says; a kind with a `timer` only once its countdown runs;
   * - `"timer"`: its countdown ran out;
   * - a request (Reveal): only for the kind and round the client saw, once its form is filled in.
   * Whoever of the voters hasn't answered counts as the kind's `defaultValue`. The round is
   * recorded, then (on its own or at its deadline only) the room moves on to the kind its `next`
   * rules lead to, or for a game runs the scene's script (writing `SCRIPT_KEY`) and moves to the
   * scene it goes to; otherwise its result is frozen (`RESULT_KEY`) and it is revealed. Reveal
   * shows the stage being played as it is: it never follows `next` or runs a script.
   */
  private closeRound(cause: CloseCause): void {
    if (this.result() !== null) return;
    const kind = this.playedKind() ?? DEFAULT_KIND;
    const round = roundId(this.session.get(ROUND_KEY));
    if (typeof cause === "object" && (cause.kind !== kind.id || cause.round !== round)) return;
    // A game's scene with rules moves on by itself: a Reveal would end the game for everyone
    if (typeof cause === "object" && kind.script?.rules?.length && this.game()) return;
    if (cause === "auto") {
      if (!kind.closeWhen) return;
      // A countdown kind's round can't close before it starts (its ballot is locked till then)
      if (kind.timer && this.deadline(kind) === null) return;
    }

    const settings = parseSettings(kind, this.session.get(SETTINGS_KEY));
    // A round whose form isn't filled in can't be voted on, so nobody can reveal it (an older
    // or stale client could still ask)
    if (typeof cause === "object" && missingSettings(kind, settings).length > 0) return;
    this.trackPresence();
    const votes = this.document.getMap<unknown>("votes");
    const names = this.document.getMap<unknown>("names");
    const { players: present, observers } = this.connected();
    const ballots: Record<string, string> = {};
    votes.forEach((raw, peerId) => {
      if (observers.has(peerId)) return;
      const vote = parseVote(kind, settings, raw);
      if (vote !== null) ballots[peerId] = vote;
    });
    // One set of voters decides both whether the round closes and where `next` leads
    const now = Date.now();
    const voters = new Set([...present.keys(), ...Object.keys(ballots)]);
    for (const [peerId, at] of this.leftAt) {
      if (now - at < PRESENCE_GRACE_MS && !observers.has(peerId)) voters.add(peerId);
    }
    if (cause === "auto") {
      // Nobody connected: nothing closes on its own
      if (present.size === 0) return;
      if (
        !closesNow(
          kind,
          [...voters].map((peerId) => ballots[peerId]),
        )
      )
        return;
    }
    const { defaultValue } = kind;
    if (defaultValue !== undefined) {
      for (const peerId of voters) ballots[peerId] ??= defaultValue;
    }
    const players: Record<string, string> = {};
    for (const peerId of Object.keys(ballots)) {
      const name = present.get(peerId) ?? names.get(peerId);
      if (typeof name === "string") players[peerId] = name;
    }
    Object.assign(players, Object.fromEntries(present));

    // A game's scene runs its script instead of `next` (scenes have none); Reveal runs neither
    const game = typeof cause === "object" ? null : this.game();
    let script: ScriptState | null = null;
    let next: ResolvedKind | null = null;
    if (game) {
      ({ state: script, next } = runScript(
        game,
        kind,
        this.scriptState(game),
        Object.values(ballots),
        (n) => this.rng(n),
      ));
    } else if (typeof cause !== "object") {
      next = nextKind(kind, Object.values(ballots));
    }
    this.transact(() => {
      if (kind.record !== false) {
        const story = this.sessionString("storyName");
        const entry = {
          id: newRoundId(),
          ...roundEntry(kind, settings, ballots, players, story, now),
        };
        this.document.getArray<HistoryEntry>("history").insert(0, [entry]);
      }
      if (script) this.session.set(SCRIPT_KEY, { vars: { ...script.vars }, steps: script.steps });
      if (next) {
        this.session.set(STAGE_KEY, next);
        // Settings both kinds have (same key) carry over
        this.session.set(SETTINGS_KEY, parseSettings(next, settings));
        for (const peerId of Array.from(votes.keys())) votes.delete(peerId);
        this.session.set(ROUND_KEY, newRoundId());
      } else {
        const result: RoundResult = { round, votes: ballots };
        this.session.set(RESULT_KEY, result);
      }
      // A kind moved on to whose countdown starts on its own starts now (evaluate arms it)
      if (next?.timer?.autostart) this.startTimer(next.timer.seconds);
      else this.clearTimer();
    });
  }

  /** The picked kind, when it is a game (null for every other kind, or while scripts are off). */
  private game(): ResolvedKind | null {
    const picked = roomKind(this.session.get(KIND_KEY));
    return picked && isGame(picked) ? picked : null;
  }

  /**
   * The state the round being closed runs `game`'s script from: a fresh start while `stage` is
   * unset (the root after a pick or New Round), else the stored one.
   */
  private scriptState(game: ResolvedKind): ScriptState {
    const stage = this.session.get(STAGE_KEY);
    return stage === undefined || stage === null
      ? initialScriptState(game)
      : parseScriptState(game, this.session.get(SCRIPT_KEY));
  }

  /** A roll: a whole number from 1 to n (`randomInt`). Tests replace it. */
  private rng(n: number): number {
    return randomInt(n);
  }

  // --- Helpers ---

  private get session(): Y.Map<unknown> {
    return this.document.getMap("session");
  }

  private transact(fn: () => void): void {
    this.document.transact(fn, SERVER_ORIGIN);
  }

  private sessionString(key: string): string {
    const value = this.session.get(key);
    return typeof value === "string" ? value : "";
  }

  /**
   * The kind being played: the picked one, or the one its `next` rules led to. Null while the room
   * plays the default kind, which has nothing for the server to do (contract.spec.ts).
   */
  private playedKind(): ResolvedKind | null {
    return playedKind(this.session.get(KIND_KEY), this.session.get(STAGE_KEY));
  }

  /** Starts a kind's countdown of `seconds` now (server clock). Inside a transaction. */
  private startTimer(seconds: number): void {
    this.session.set(TIMER_STATE_KEY, "running");
    this.session.set(TIMER_END_KEY, Date.now() + seconds * 1000);
    this.session.set(TIMER_PAUSED_KEY, 0);
  }

  private clearTimer(): void {
    this.session.set(TIMER_STATE_KEY, "idle");
    this.session.set(TIMER_END_KEY, null);
    this.session.set(TIMER_PAUSED_KEY, 0);
  }

  private async armAlarm(deadline: number): Promise<void> {
    this.armedDeadline = deadline;
    await this.ctx.storage.setAlarm(deadline);
  }

  /** The current round's result, once it is closed (see `revealedResult`). */
  private result(): RoundResult | null {
    return revealedResult(this.session.get(ROUND_KEY), this.session.get(RESULT_KEY));
  }

  /** Connected players (non-observers, by peerId) and observers (see `connectedPeople`). */
  private connected(): { players: Map<string, string>; observers: Set<string> } {
    return connectedPeople(this.getConnections(), this.document.awareness.getStates());
  }

  /**
   * Notes who dropped out since the last look (for the grace period) and asks for a close check
   * when a player switched to observing: the round's voters shrank without anyone leaving.
   */
  private trackPresence(): void {
    const { players, observers } = this.connected();
    const now = Date.now();
    for (const peerId of this.present.keys()) {
      if (players.has(peerId)) continue;
      if (observers.has(peerId)) this.closeTrigger = true;
      else this.leftAt.set(peerId, now);
    }
    for (const [peerId, at] of this.leftAt) {
      if (players.has(peerId) || observers.has(peerId) || now - at >= PRESENCE_GRACE_MS) {
        this.leftAt.delete(peerId);
      }
    }
    this.present = players;
  }

  private sendTime(conn: Connection): void {
    const msg: ServerMessage = { type: "time", now: Date.now() };
    this.sendCustomMessage(conn, JSON.stringify(msg));
  }
}

/**
 * A uniform whole number from 1 to `n` (1 ≤ n ≤ 2^32) from `crypto.getRandomValues`, without
 * modulo bias: draws that fall in the last, partial block of `n` values are drawn again.
 */
export function randomInt(n: number): number {
  const range = 2 ** 32;
  const limit = range - (range % n);
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const x = buf[0] ?? 0;
    if (x < limit) return (x % n) + 1;
  }
}

/** The user id the Worker attached to a connection (team rooms), if any. */
function userIdOf(conn: { state: unknown }): string | null {
  const value = isRecord(conn.state) ? conn.state[USER_ID_KEY] : undefined;
  return typeof value === "string" ? value : null;
}
