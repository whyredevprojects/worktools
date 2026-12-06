import { computed, DestroyRef, Injectable, InjectionToken, inject, signal } from "@angular/core";
import YProvider from "y-partyserver/provider";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { environment } from "../../environments/environment";
import { DEFAULT_KIND } from "../kinds/core";
import {
  isAnonymous,
  missingSettings,
  optionLabels,
  optionsOf,
  parseSettings,
  type ResolvedKind,
  type SettingValue,
  summarize,
} from "../shared/kind";
import {
  KIND_KEY,
  KIND_REV_KEY,
  kindDeadline,
  newRoundId,
  playedKind,
  RESULT_KEY,
  ROUND_KEY,
  type RoundResult,
  revealedResult,
  roomKind,
  roundId,
  SCRIPT_KEY,
  SETTINGS_KEY,
  STAGE_KEY,
  TIMER_END_KEY,
  TIMER_PAUSED_KEY,
  TIMER_STATE_KEY,
} from "../shared/kind-room";
import { hudItems, isGame, scriptVars } from "../shared/kind-script";
import { type ClientMessage, type HistoryEntry, parseServerMessage } from "../shared/room-protocol";
import { anonymousRoomName, CLOSE_CODES, PARTY, type TeamKindDto } from "../shared/team-api";
import {
  type HistoryRow,
  historyKeys,
  type Player,
  resolveHistory,
  roomPlayers,
  roundBallots,
} from "./room-logic";

export type { HistoryRow, Player } from "./room-logic";

/** The parts of y-partyserver's `YProvider` that RoomService uses. */
export interface ProviderLike {
  readonly awareness: Awareness;
  on(event: "status", cb: (e: { status: string }) => void): void;
  on(event: "synced", cb: (synced: boolean) => void): void;
  on(event: "custom-message", cb: (raw: string) => void): void;
  /** Every WebSocket close, before the provider schedules a reconnect. */
  on(event: "connection-close", cb: (e: CloseEvent | null) => void): void;
  sendMessage(msg: string): void;
  /** Closes the socket and stops reconnecting (the doc and awareness stay). */
  disconnect(): void;
  destroy(): void;
}

/**
 * Why the server ended this client's connection for good (team rooms only): the session was
 * closed or its team deleted, the user left or was removed, or no signed-in user reached it.
 */
export type RoomEnd = "closed" | "removed" | "unauthorized";

const END_BY_CLOSE_CODE: ReadonlyMap<number, RoomEnd> = new Map([
  [CLOSE_CODES.sessionClosed, "closed"],
  [CLOSE_CODES.removed, "removed"],
  [CLOSE_CODES.unauthorized, "unauthorized"],
]);

export type YProviderFactory = (
  host: string,
  room: string,
  doc: Y.Doc,
  opts: { party: string },
) => ProviderLike;

/** Creates the realtime provider; tests swap in a fake that opens no WebSocket. */
export const Y_PROVIDER_FACTORY = new InjectionToken<YProviderFactory>("Y_PROVIDER_FACTORY", {
  providedIn: "root",
  factory: () => (host, room, doc, opts) => new YProvider(host, room, doc, opts),
});

export type { HistoryEntry } from "../shared/room-protocol";

@Injectable({ providedIn: "root" })
export class RoomService {
  private doc: Y.Doc | null = null;
  private provider: ProviderLike | null = null;
  private destroyRef = inject(DestroyRef);
  private createProvider = inject(Y_PROVIDER_FACTORY);

  readonly storyName = signal("");
  /** The current round's id (`ROUND_KEY`). */
  readonly roundId = signal("");
  private readonly resultRaw = signal<unknown>(undefined);
  /** The current round's result as the server froze it when it closed; null while voting. */
  readonly result = computed<RoundResult | null>(() =>
    revealedResult(this.roundId(), this.resultRaw()),
  );
  /** The round is closed (the server froze its result) or still being voted on. */
  readonly phase = computed<"voting" | "revealed">(() => (this.result() ? "revealed" : "voting"));
  /** The votes in the doc right now. */
  private readonly liveVotes = signal<Record<string, string>>({});
  /**
   * peerId → vote: the votes being cast or, once the round is closed, its frozen result (a vote
   * that lands after the close changes nothing).
   */
  readonly votes = computed(() => this.result()?.votes ?? this.liveVotes());
  /** Reveal requests waiting for their round to close (see `revealVotes`). */
  private revealWaiters: { round: string; settle: (revealed: boolean) => void }[] = [];
  private readonly players = signal<Player[]>([]);
  /** peerId → last known display name, persisted in Yjs so departed voters stay labeled. */
  private readonly peerNames = signal<Record<string, string>>({});
  readonly timerDuration = signal(60);
  readonly timerEndTime = signal<number | null>(null);
  readonly timerState = signal<"idle" | "running" | "paused">("idle");
  readonly timerRemainingOnPause = signal(0);
  readonly timerVisible = signal(false);

  // --- The voting kind (see shared/kind.ts). Stored resolved in the doc, so every client plays
  // the same rules; whatever isn't a kind this client can play reads as the default kind. ---
  private readonly kindRaw = signal<unknown>(undefined);
  private readonly stageRaw = signal<unknown>(undefined);
  private readonly settingsRaw = signal<unknown>(undefined);
  /** A game's running state as the server stored it (`SCRIPT_KEY`). */
  private readonly scriptRaw = signal<unknown>(undefined);
  /**
   * The `rev` of the saved voting type the room picked (`TeamKindDto.rev`), 0 for any other kind.
   * New Round takes a newer version of it from `kindList` (custom-kinds-ux.md, section 6).
   */
  readonly kindRev = signal(0);
  /** The saved types this client's picker offers, newest versions (see `setKindList`). */
  private kindList: readonly TeamKindDto[] = [];
  /** The kind the room picked. Nothing playable in the doc = the default kind. */
  readonly pickedKind = computed(() => roomKind(this.kindRaw()) ?? DEFAULT_KIND);
  /** The kind being played: the picked one, or the one its `next` rules led to. */
  readonly kind = computed(() => playedKind(this.kindRaw(), this.stageRaw()) ?? DEFAULT_KIND);
  /** The picked kind is a game (its `script` has scenes; docs/planning-poker/scripted-kinds.md). */
  readonly isGame = computed(() => isGame(this.pickedKind()));
  /**
   * A game's variables (declared ones in order, then `roll`): the start values while the room
   * plays the root, else what the server stored. Empty for any other kind.
   */
  readonly scriptVars = computed<Readonly<Record<string, number>>>(() =>
    this.isGame() ? scriptVars(this.pickedKind(), this.stageRaw(), this.scriptRaw()) : {},
  );
  /** What the room shows of the game's state (its `script.show`; see `hudItems`). */
  readonly scriptHud = computed(() =>
    this.isGame() ? hudItems(this.pickedKind(), this.scriptVars()) : [],
  );
  /** The room never picked a (playable) kind, so it plays the default kind. */
  readonly usingDefaultKind = computed(() => roomKind(this.kindRaw()) === null);
  readonly settings = computed(() => parseSettings(this.kind(), this.settingsRaw()));
  readonly options = computed(() => optionsOf(this.kind(), this.settings()));
  /** Vote value → the option's text. */
  readonly labels = computed(() => optionLabels(this.kind(), this.settings()));
  /** Labels of the settings to fill in before the round can be voted on. */
  readonly missingSettings = computed(() => missingSettings(this.kind(), this.settings()));
  /** The round never says who voted what. */
  readonly anonymous = computed(() => isAnonymous(this.kind(), this.settings()));
  /** peerId → vote, for the votes that count (see `roundBallots`); frozen once revealed. */
  readonly ballots = computed(
    () =>
      this.result()?.votes ??
      roundBallots(this.kind(), this.settings(), this.votes(), this.uniquePlayers()),
  );
  readonly summary = computed(() =>
    summarize(this.kind(), this.settings(), Object.values(this.ballots())),
  );

  /**
   * When the running countdown of a kind with a `timer` ends, on the server's clock; null when
   * the kind has none or nobody started it.
   */
  readonly kindDeadline = computed(() =>
    kindDeadline(this.kind(), this.timerState(), this.timerEndTime()),
  );
  /**
   * A kind with a `timer`: nobody can vote until its countdown runs (someone presses Start, or,
   * with `timer.autostart`, the server starts it).
   */
  readonly ballotLocked = computed(
    () => !!this.kind().timer && this.phase() === "voting" && this.kindDeadline() === null,
  );
  /**
   * The round's form (its settings) can't change: the round is revealed, or its kind's countdown
   * is running (a required field cleared then would hide the ballot while the clock runs).
   */
  readonly settingsLocked = computed(
    () => this.phase() === "revealed" || this.kindDeadline() !== null,
  );
  /** Estimated server clock minus local clock, in ms (from the server's `time` messages). */
  readonly serverOffset = signal(0);

  /** One per peerId (tabs of one browser count once), keeping departed voters for the round. */
  readonly uniquePlayers = computed(() =>
    roomPlayers(this.players(), this.votes(), this.peerNames()),
  );
  readonly onlineCount = computed(() => this.uniquePlayers().filter((p) => !p.offline).length);

  private readonly history = signal<HistoryEntry[]>([]);
  /** History entry key → its story as renamed (`historyStories` map). */
  private readonly historyStories = signal<Record<string, string>>({});
  /**
   * The id of the round this client saw being revealed while it was in the room (not one that
   * was already revealed when it joined); null until then.
   */
  readonly revealedLive = signal<string | null>(null);
  readonly myPeerId = signal("");
  readonly connected = signal(false);
  /**
   * The server has sent its clock (`time`), so requests to it (`close`) can take effect and
   * `serverNow` is an estimate of its clock.
   */
  readonly serverReady = signal(false);
  /** Synced with a server that never sent `time`: it is out of date. */
  readonly serverOutdated = signal(false);
  /** Requests to the server (closing a round, starting a kind's countdown) can take effect. */
  readonly canAskServer = computed(() => this.connected() && this.serverReady());
  readonly isObserver = signal(false);
  /** Set when the server closed the connection for good; no reconnect is attempted then. */
  readonly ended = signal<RoomEnd | null>(null);
  /**
   * Closes since the last successful connection (other than an end). A team room's upgrade
   * refused by the Worker (closed session, no access) shows up only as these, so the team room
   * page asks the API why once they pile up.
   */
  readonly failedAttempts = signal(0);

  readonly resolvedHistory = computed<HistoryRow[]>(() =>
    resolveHistory(
      this.history(),
      this.uniquePlayers().filter((p) => !p.offline),
      this.peerNames(),
      this.historyStories(),
    ),
  );

  /** Joins an anonymous quick room by its 6-character code. */
  connect(roomCode: string, playerName: string): void {
    this.connectTo(anonymousRoomName(roomCode), playerName);
  }

  /** Joins a room by its full name (a team session's `t-{id}`). */
  connectTo(roomName: string, playerName: string): void {
    this.disconnect();

    this.doc = new Y.Doc();
    const peerId = this.getOrCreatePeerId();
    this.myPeerId.set(peerId);
    let synced = false;

    // `party` is the kebab-cased Durable Object binding name in wrangler.jsonc
    const provider = this.createProvider(environment.partyHost, roomName, this.doc, {
      party: PARTY,
    });
    this.provider = provider;
    provider.on("status", ({ status }: { status: string }) => {
      this.connected.set(status === "connected");
      if (status === "connected" && this.doc) {
        this.failedAttempts.set(0);
        this.send({ type: "hello", clientId: this.doc.clientID });
      }
    });
    provider.on("connection-close", (event) => {
      if (this.provider !== provider) return;
      const end = event ? END_BY_CLOSE_CODE.get(event.code) : undefined;
      if (end) {
        // The server refuses this client from now on: stop the provider's reconnect loop
        provider.disconnect();
        this.connected.set(false);
        this.ended.set(end);
      } else {
        this.failedAttempts.update((n) => n + 1);
      }
    });
    provider.on("synced", (isSynced: boolean) => {
      // A current server sends `time` on connect, ahead of the sync reply
      if (isSynced) this.serverOutdated.set(!this.serverReady());
      if (!isSynced || synced) return;
      synced = true;
      initSession();
    });
    provider.on("custom-message", (raw: string) => this.onServerMessage(raw));

    // Set awareness
    const savedObserver = localStorage.getItem("pp-observer") === "true";
    this.isObserver.set(savedObserver);
    provider.awareness.setLocalState({
      name: playerName,
      peerId,
      observer: savedObserver || undefined,
    });

    const sessionMap = this.doc.getMap("session");
    const votesMap = this.doc.getMap("votes");
    const namesMap = this.doc.getMap<string>("names");
    const historyArray = this.doc.getArray<HistoryEntry>("history");
    const storiesMap = this.doc.getMap<string>("historyStories");

    // Initialize session if empty. Only after the first sync: writing defaults into the empty
    // local doc would race with (and could overwrite) the room's existing values.
    const initSession = () => {
      if (!this.doc) return;
      this.doc.transact(() => {
        if (namesMap.get(peerId) !== playerName) {
          namesMap.set(peerId, playerName);
        }
        if (!sessionMap.has("storyName")) {
          sessionMap.set("storyName", "");
        }
        if (!sessionMap.has("timerDuration")) {
          sessionMap.set("timerDuration", 60);
        }
        if (!sessionMap.has("timerState")) {
          sessionMap.set("timerState", "idle");
        }
        if (!sessionMap.has("timerVisible")) {
          sessionMap.set("timerVisible", false);
        }
      });
    };

    // Observe session map
    const syncSession = () => {
      const wasRevealed = this.result() !== null;
      this.storyName.set((sessionMap.get("storyName") as string) ?? "");
      this.roundId.set(roundId(sessionMap.get(ROUND_KEY)));
      this.resultRaw.set(sessionMap.get(RESULT_KEY));
      this.timerDuration.set((sessionMap.get("timerDuration") as number) ?? 60);
      this.timerEndTime.set((sessionMap.get("timerEndTime") as number) ?? null);
      this.timerState.set(
        (sessionMap.get("timerState") as "idle" | "running" | "paused") ?? "idle",
      );
      this.timerRemainingOnPause.set((sessionMap.get("timerRemainingOnPause") as number) ?? 0);
      this.timerVisible.set((sessionMap.get("timerVisible") as boolean) ?? false);
      this.kindRaw.set(sessionMap.get(KIND_KEY));
      this.stageRaw.set(sessionMap.get(STAGE_KEY));
      this.settingsRaw.set(sessionMap.get(SETTINGS_KEY));
      this.scriptRaw.set(sessionMap.get(SCRIPT_KEY));
      const rev = sessionMap.get(KIND_REV_KEY);
      this.kindRev.set(typeof rev === "number" ? rev : 0);
      // Seen live: revealed by a change after this client's first sync (the sync itself brings
      // in a round that was already revealed)
      const result = this.result();
      if (synced && !wasRevealed && result) this.revealedLive.set(result.round);
      this.settleReveals();
    };
    sessionMap.observe(syncSession);
    syncSession();

    // Observe votes
    const syncVotes = () => {
      const v: Record<string, string> = {};
      votesMap.forEach((val, key) => {
        v[key] = val as string;
      });
      this.liveVotes.set(v);
    };
    votesMap.observe(syncVotes);
    syncVotes();

    // Observe peer names
    const syncNames = () => {
      this.peerNames.set(namesMap.toJSON() as Record<string, string>);
    };
    namesMap.observe(syncNames);
    syncNames();

    // Observe history
    const syncHistory = () => {
      this.history.set(historyArray.toArray());
    };
    historyArray.observe(syncHistory);
    syncHistory();
    const syncStories = () => {
      this.historyStories.set(storiesMap.toJSON() as Record<string, string>);
    };
    storiesMap.observe(syncStories);
    syncStories();

    // Observe awareness for players
    const awareness = provider.awareness;
    const syncPlayers = () => {
      const states = awareness.getStates();
      const playerList: Player[] = [];
      states.forEach((state: Record<string, unknown>) => {
        if (state?.["name"] && state?.["peerId"]) {
          playerList.push({
            name: state["name"] as string,
            peerId: state["peerId"] as string,
            observer: !!state["observer"],
          });
        }
      });
      this.players.set(playerList);
    };
    awareness.on("change", syncPlayers);
    syncPlayers();

    this.destroyRef.onDestroy(() => this.disconnect());
  }

  disconnect(): void {
    if (this.provider) {
      this.provider.destroy();
      this.provider = null;
    }
    if (this.doc) {
      this.doc.destroy();
      this.doc = null;
    }
    this.connected.set(false);
    this.ended.set(null);
    this.failedAttempts.set(0);
    this.serverReady.set(false);
    this.serverOutdated.set(false);
    this.isObserver.set(false);
    this.players.set([]);
    this.peerNames.set({});
    this.liveVotes.set({});
    this.history.set([]);
    this.historyStories.set({});
    this.revealedLive.set(null);
    this.roundId.set("");
    this.resultRaw.set(undefined);
    this.settleReveals(true);
    this.storyName.set("");
    this.timerDuration.set(60);
    this.timerEndTime.set(null);
    this.timerState.set("idle");
    this.timerRemainingOnPause.set(0);
    this.timerVisible.set(false);
    this.kindRaw.set(undefined);
    this.stageRaw.set(undefined);
    this.settingsRaw.set(undefined);
    this.scriptRaw.set(undefined);
    this.kindRev.set(0);
    this.kindList = [];
    this.serverOffset.set(0);
  }

  toggleObserver(): void {
    if (!this.provider) return;
    const next = !this.isObserver();
    this.isObserver.set(next);
    if (next) {
      localStorage.setItem("pp-observer", "true");
    } else {
      localStorage.removeItem("pp-observer");
    }
    const current = this.provider.awareness.getLocalState() ?? {};
    this.provider.awareness.setLocalState({ ...current, observer: next || undefined });
    if (next) {
      // Remove any existing vote when becoming an observer
      this.doc?.getMap("votes").delete(this.myPeerId());
    }
  }

  vote(value: string): void {
    // A closed round's result is frozen: a vote now would only linger until the next round
    if (this.ballotLocked() || this.phase() === "revealed") return;
    this.doc?.getMap("votes").set(this.myPeerId(), value);
  }

  clearVote(): void {
    if (this.phase() === "revealed") return;
    this.doc?.getMap("votes").delete(this.myPeerId());
  }

  /**
   * Reveal: asks the server to close the current round as it is (it closes every round, once, and
   * ignores a request for a round that has moved on). Needs the server, like any request.
   * Resolves true once this round is revealed; false when the request couldn't be sent, the room
   * moved on to another round, the connection was dropped, or nothing happened for 10 s. A round
   * whose form isn't filled in (`missingSettings`) can't be revealed.
   */
  revealVotes(): Promise<boolean> {
    if (
      !this.doc ||
      !this.canAskServer() ||
      this.phase() === "revealed" ||
      this.missingSettings().length > 0
    ) {
      return Promise.resolve(false);
    }
    const round = this.roundId();
    if (!this.send({ type: "close", kind: this.kind().id, round })) return Promise.resolve(false);
    return new Promise((resolve) => {
      const waiter = {
        round,
        settle: (revealed: boolean) => {
          clearTimeout(timeout);
          this.revealWaiters = this.revealWaiters.filter((w) => w !== waiter);
          resolve(revealed);
        },
      };
      const timeout = setTimeout(() => waiter.settle(false), 10_000);
      this.revealWaiters.push(waiter);
    });
  }

  /** Settles the reveal requests whose round closed or moved on (all of them with `drop`). */
  private settleReveals(drop = false): void {
    for (const waiter of [...this.revealWaiters]) {
      if (this.result()?.round === waiter.round) waiter.settle(true);
      else if (drop || this.roundId() !== waiter.round) waiter.settle(false);
    }
  }

  /**
   * Renames a history entry (by its `HistoryRow.key`). Stored apart from the entry, under its
   * key, so two people renaming it at once leave one entry (the last name wins).
   */
  updateHistoryStory(key: string, newStory: string): void {
    if (
      !this.doc ||
      !historyKeys(this.doc.getArray<HistoryEntry>("history").toArray()).includes(key)
    ) {
      return;
    }
    this.doc.getMap<string>("historyStories").set(key, newStory);
  }

  /** Deletes a history entry (by its `HistoryRow.key`), and its rename. */
  deleteHistoryEntry(key: string): void {
    const doc = this.doc;
    if (!doc) return;
    const historyArray = doc.getArray<HistoryEntry>("history");
    const index = historyKeys(historyArray.toArray()).indexOf(key);
    if (index === -1) return;
    doc.transact(() => {
      historyArray.delete(index, 1);
      doc.getMap<string>("historyStories").delete(key);
    });
  }

  resetRound(): void {
    const doc = this.doc;
    if (!doc) return;
    doc.transact(() => {
      const votesMap = doc.getMap("votes");
      for (const k of Array.from(votesMap.keys())) votesMap.delete(k);
      doc.getMap("session").set(ROUND_KEY, newRoundId());
      // Same transaction as the round change: the server must never see one without the other
      this.resetTimer();
    });
  }

  newRound(): void {
    if (!this.doc) return;
    const sessionMap = this.doc.getMap("session");
    const votesMap = this.doc.getMap("votes");

    this.doc.transact(() => {
      // Clear votes
      for (const k of Array.from(votesMap.keys())) votesMap.delete(k);

      // A new round
      sessionMap.set(ROUND_KEY, newRoundId());
      sessionMap.set("storyName", "");
      // Back to the kind the room picked, with a blank form, in its newest version if the
      // picker has a newer one (a stale list never has, so it can't downgrade the room)
      sessionMap.delete(STAGE_KEY);
      sessionMap.delete(SETTINGS_KEY);
      const newer = this.newerVersion(this.pickedKind().id);
      if (newer) {
        sessionMap.set(KIND_KEY, newer.kind);
        sessionMap.set(KIND_REV_KEY, newer.rev);
      }
      this.resetTimer();
    });
  }

  // --- Voting kind ---

  /**
   * Switches the room to voting with `kind` (a fresh round, unless it is already picked in this
   * version). `rev`: a saved type's `TeamKindDto.rev`; picking it again with a newer one starts
   * a fresh round with that version.
   */
  selectKind(kind: ResolvedKind, rev?: number): void {
    this.playKind(kind, rev);
  }

  /** The saved types the picker offers, so New Round can take a newer version of one. */
  setKindList(list: readonly TeamKindDto[]): void {
    this.kindList = list;
  }

  private newerVersion(kindId: string): TeamKindDto | undefined {
    const entry = this.kindList.find((k) => k.kind.id === kindId);
    return entry && entry.rev > this.kindRev() ? entry : undefined;
  }

  setSetting(key: string, value: SettingValue): void {
    if (this.settingsLocked()) return;
    this.doc?.getMap("session").set(SETTINGS_KEY, { ...this.settings(), [key]: value });
  }

  private playKind(kind: ResolvedKind, rev = 0): void {
    const doc = this.doc;
    if (!doc || (kind.id === this.pickedKind().id && rev <= this.kindRev())) return;
    doc.transact(() => {
      const sessionMap = doc.getMap("session");
      const votesMap = doc.getMap("votes");
      sessionMap.set(KIND_KEY, kind);
      if (rev > 0) sessionMap.set(KIND_REV_KEY, rev);
      else sessionMap.delete(KIND_REV_KEY);
      sessionMap.delete(STAGE_KEY);
      sessionMap.delete(SETTINGS_KEY);
      for (const k of Array.from(votesMap.keys())) votesMap.delete(k);
      sessionMap.set(ROUND_KEY, newRoundId());
      // In this transaction, or the server sees the new kind with a stale timer deadline
      this.resetTimer();
    });
  }

  updateStoryName(name: string): void {
    this.doc?.getMap("session").set("storyName", name);
  }

  toggleTimerVisible(): void {
    if (!this.doc) return;
    this.doc.getMap("session").set("timerVisible", !this.timerVisible());
  }

  startTimer(): void {
    if (!this.doc) return;
    const sessionMap = this.doc.getMap("session");
    const remaining =
      this.timerState() === "paused" ? this.timerRemainingOnPause() : this.timerDuration();
    this.doc.transact(() => {
      // On the server's clock, so a client whose own clock is off shows everyone the same time
      sessionMap.set("timerEndTime", this.serverNow() + remaining * 1000);
      sessionMap.set("timerState", "running");
      sessionMap.set("timerRemainingOnPause", 0);
    });
  }

  pauseTimer(): void {
    if (!this.doc) return;
    const endTime = this.timerEndTime();
    if (!endTime) return;
    const remaining = Math.max(0, (endTime - this.serverNow()) / 1000);
    const sessionMap = this.doc.getMap("session");
    this.doc.transact(() => {
      sessionMap.set("timerState", "paused");
      sessionMap.set("timerRemainingOnPause", remaining);
      sessionMap.set("timerEndTime", null);
    });
  }

  resetTimer(): void {
    if (!this.doc) return;
    const sessionMap = this.doc.getMap("session");
    this.doc.transact(() => {
      sessionMap.set("timerState", "idle");
      sessionMap.set("timerEndTime", null);
      sessionMap.set("timerRemainingOnPause", 0);
    });
  }

  adjustDuration(delta: number): void {
    if (!this.doc) return;
    const sessionMap = this.doc.getMap("session");
    const newDuration = Math.max(10, this.timerDuration() + delta);
    // Shift the countdown by what the duration actually changed, not the requested delta
    const applied = newDuration - this.timerDuration();
    this.doc.transact(() => {
      sessionMap.set("timerDuration", newDuration);
      if (this.timerState() === "running") {
        const endTime = this.timerEndTime();
        if (endTime) {
          sessionMap.set("timerEndTime", endTime + applied * 1000);
        }
      } else if (this.timerState() === "paused") {
        sessionMap.set(
          "timerRemainingOnPause",
          Math.max(0, this.timerRemainingOnPause() + applied),
        );
      }
    });
  }

  /**
   * Starts the countdown of a kind with a `timer` (unlocking the ballot), on the server's clock
   * as this client estimates it; the server closes the round when it runs out. Votes cast before
   * it started (by an older client) don't count. Does nothing for `timer.autostart`: the server
   * starts that one.
   */
  startKindTimer(): void {
    const doc = this.doc;
    const timer = this.kind().timer;
    if (!doc || !timer || timer.autostart || !this.ballotLocked() || !this.canAskServer()) return;
    if (this.missingSettings().length > 0) return;
    doc.transact(() => {
      const votesMap = doc.getMap("votes");
      for (const k of Array.from(votesMap.keys())) votesMap.delete(k);
      const sessionMap = doc.getMap("session");
      sessionMap.set(TIMER_END_KEY, this.serverNow() + timer.seconds * 1000);
      sessionMap.set(TIMER_STATE_KEY, "running");
      sessionMap.set(TIMER_PAUSED_KEY, 0);
    });
  }

  /** Current time on the server's clock, as estimated from its `time` messages. */
  serverNow(): number {
    return Date.now() + this.serverOffset();
  }

  /** Sends a request to the server; returns false (and does nothing) while disconnected. */
  private send(msg: ClientMessage): boolean {
    if (!this.provider || !this.connected()) return false;
    try {
      this.provider.sendMessage(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private onServerMessage(raw: string): void {
    const msg = parseServerMessage(raw);
    if (msg?.type === "time") {
      // Ignores one-way latency (tens of ms), which is fine for a 1-minute countdown
      this.serverOffset.set(msg.now - Date.now());
      this.serverReady.set(true);
      this.serverOutdated.set(false);
    }
  }

  private getOrCreatePeerId(): string {
    const key = "pp-peer-id";
    let id = localStorage.getItem(key);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(key, id);
    }
    return id;
  }
}
