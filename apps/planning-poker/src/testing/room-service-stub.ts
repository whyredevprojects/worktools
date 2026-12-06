import { computed, signal } from "@angular/core";
import { vi } from "vitest";
import { POINTS } from "../app/kinds/core";
import type { HistoryRow, Player, RoomEnd } from "../app/services/room.service";
import { roundBallots } from "../app/services/room-logic";
import {
  isAnonymous,
  missingSettings,
  optionLabels,
  optionsOf,
  type ResolvedKind,
  type Settings,
  type SettingValue,
  summarize,
} from "../app/shared/kind";
import { kindDeadline } from "../app/shared/kind-room";
import { hudItems, isGame } from "../app/shared/kind-script";
import type { TeamKindDto } from "../app/shared/team-api";

/** Writable-signal stand-in for RoomService, for component tests. */
export function createRoomServiceStub() {
  const connected = signal(true);
  const serverReady = signal(true);
  const votes = signal<Record<string, string>>({});
  const uniquePlayers = signal<Player[]>([]);
  // The kind and what RoomService derives from it, through the same functions
  const kind = signal<ResolvedKind>(POINTS);
  const settings = signal<Settings>({});
  const scriptVars = signal<Readonly<Record<string, number>>>({});
  const ballots = computed(() => roundBallots(kind(), settings(), votes(), uniquePlayers()));
  const phase = signal<"voting" | "revealed">("voting");
  const timerState = signal<"idle" | "running" | "paused">("idle");
  const timerEndTime = signal<number | null>(null);
  const serverOffset = signal(0);
  const deadline = computed(() => kindDeadline(kind(), timerState(), timerEndTime()));
  return {
    phase,
    votes,
    uniquePlayers,
    kind,
    pickedKind: kind,
    /** RoomService derives it from the doc; tests set it (true: the room never picked a kind). */
    usingDefaultKind: signal(true),
    isGame: computed(() => isGame(kind())),
    /** A game's variables (RoomService reads them from the doc); tests set them. */
    scriptVars,
    scriptHud: computed(() => (isGame(kind()) ? hudItems(kind(), scriptVars()) : [])),
    settings,
    kindRev: signal(0),
    options: computed(() => optionsOf(kind(), settings())),
    labels: computed(() => optionLabels(kind(), settings())),
    missingSettings: computed(() => missingSettings(kind(), settings())),
    anonymous: computed(() => isAnonymous(kind(), settings())),
    ballots,
    summary: computed(() => summarize(kind(), settings(), Object.values(ballots()))),
    connected,
    serverReady,
    serverOutdated: signal(false),
    canAskServer: computed(() => connected() && serverReady()),
    storyName: signal(""),
    isObserver: signal(false),
    timerState,
    timerEndTime,
    kindDeadline: deadline,
    ballotLocked: computed(() => !!kind().timer && phase() === "voting" && deadline() === null),
    settingsLocked: computed(() => phase() === "revealed" || deadline() !== null),
    timerRemainingOnPause: signal(0),
    timerDuration: signal(60),
    timerVisible: signal(false),
    serverOffset,
    serverNow: () => Date.now() + serverOffset(),
    /** The round this client saw revealed live; tests set it with `phase`. */
    revealedLive: signal<string | null>(null),
    roundId: signal(""),
    myPeerId: signal("me"),
    resolvedHistory: signal<HistoryRow[]>([]),
    onlineCount: signal(0),
    ended: signal<RoomEnd | null>(null),
    failedAttempts: signal(0),
    connect: vi.fn<(code: string, name: string) => void>(),
    connectTo: vi.fn<(roomName: string, name: string) => void>(),
    disconnect: vi.fn<() => void>(),
    vote: vi.fn<(value: string) => void>(),
    clearVote: vi.fn<() => void>(),
    selectKind: vi.fn<(kind: ResolvedKind, rev?: number) => void>(),
    setKindList: vi.fn<(list: readonly TeamKindDto[]) => void>(),
    setSetting: vi.fn<(key: string, value: SettingValue) => void>(),
    toggleTimerVisible: vi.fn<() => void>(),
    /** Resolves true (revealed) unless a test says otherwise; it doesn't change `phase`. */
    revealVotes: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    resetRound: vi.fn<() => void>(),
    newRound: vi.fn<() => void>(),
    resetTimer: vi.fn<() => void>(),
    pauseTimer: vi.fn<() => void>(),
    startTimer: vi.fn<() => void>(),
    startKindTimer: vi.fn<() => void>(),
    adjustDuration: vi.fn<(delta: number) => void>(),
    updateHistoryStory: vi.fn<(key: string, story: string) => void>(),
    deleteHistoryEntry: vi.fn<(key: string) => void>(),
    toggleObserver: vi.fn<() => void>(),
    updateStoryName: vi.fn<(name: string) => void>(),
  };
}

export type RoomServiceStub = ReturnType<typeof createRoomServiceStub>;
