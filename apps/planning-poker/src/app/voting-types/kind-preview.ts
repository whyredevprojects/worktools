// The preview of a voting type (section 4.4 of docs/planning-poker/custom-kinds-ux.md): the
// room's own settings form, ballot and per-option results, on a small in-memory stand-in for
// RoomService. No Yjs, no socket. Used by the editor and by the team page's View dialog. A game
// (docs/planning-poker/scripted-kinds.md) is played here too: when a scene's round closes on its
// own, its script runs locally (`runScript`, `Math.random` dice) as the server would run it.
import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  effect,
  Injectable,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { BallotComponent } from "../room/ballot/ballot";
import { KindSettingsComponent } from "../room/kind-settings/kind-settings";
import { OptionResultsComponent } from "../room/option-results/option-results";
import { ScriptHudComponent } from "../room/script-hud/script-hud";
import { RoomService } from "../services/room.service";
import { type Player, roundBallots } from "../services/room-logic";
import {
  closesNow,
  isAnonymous,
  missingSettings,
  nextKind,
  optionLabels,
  optionsOf,
  parseSettings,
  type ResolvedKind,
  type SettingValue,
  summarize,
} from "../shared/kind";
import {
  hudItems,
  initialScriptState,
  isGame,
  runScript,
  type ScriptState,
} from "../shared/kind-script";

const YOU = "you";
const ANA = "ana";
const BEN = "ben";

/** The parts of RoomService the room's kind components read, for three made-up voters. */
@Injectable()
export class PreviewRoom {
  readonly kind = signal<ResolvedKind | null>(null);
  readonly myPeerId = signal(YOU);
  readonly phase = signal<"voting" | "revealed">("voting");
  /**
   * The round closed on its own (`closeWhen`) or its countdown ran out, so its `next` rules
   * apply; false after Reveal, which shows the stage as it is (as in a room).
   */
  readonly closedOnItsOwn = signal(false);
  /**
   * A kind with a `timer`: someone pressed Start, or it starts itself (`autostart`). The preview
   * doesn't count down.
   */
  readonly timerStarted = signal(false);
  /** The game being played (the kind previewed, when it is one), else null. */
  readonly game = signal<ResolvedKind | null>(null);
  readonly isGame = computed(() => this.game() !== null);
  /** The game's state: at the start of the scene, then, once its script ran, after it. */
  readonly scriptState = signal<ScriptState | null>(null);
  readonly scriptVars = computed(() => this.scriptState()?.vars ?? {});
  readonly scriptHud = computed(() => {
    const game = this.game();
    return game ? hudItems(game, this.scriptVars()) : [];
  });
  /** The scene the game's script moved on to when this round closed on its own, if any. */
  readonly scriptNext = signal<ResolvedKind | null>(null);
  /** Dice for `script.roll`: a whole number from 1 to n. Tests replace it. */
  rng: (n: number) => number = (n) => 1 + Math.floor(Math.random() * n);
  readonly ballotLocked = computed(
    () => !!this.kind()?.timer && this.phase() === "voting" && !this.timerStarted(),
  );
  private readonly settingsRaw = signal<unknown>(undefined);
  /** Your vote and Ben's; Ana always answers the first option. */
  private readonly ownVotes = signal<Record<string, string>>({});
  readonly uniquePlayers = signal<Player[]>([
    { peerId: YOU, name: "You" },
    { peerId: ANA, name: "Ana" },
    { peerId: BEN, name: "Ben" },
  ]);

  private readonly playing = computed(() => this.kind() as ResolvedKind);
  readonly settings = computed(() => parseSettings(this.playing(), this.settingsRaw()));
  readonly options = computed(() => optionsOf(this.playing(), this.settings()));
  readonly labels = computed(() => optionLabels(this.playing(), this.settings()));
  readonly missingSettings = computed(() => missingSettings(this.playing(), this.settings()));
  readonly anonymous = computed(() => isAnonymous(this.playing(), this.settings()));
  readonly votes = computed(() => {
    const first = this.options()[0]?.value;
    const ready = this.missingSettings().length === 0 && !this.ballotLocked();
    return { ...(first && ready ? { [ANA]: first } : {}), ...this.ownVotes() };
  });
  readonly ballots = computed(() =>
    roundBallots(this.playing(), this.settings(), this.votes(), this.uniquePlayers()),
  );
  readonly summary = computed(() =>
    summarize(this.playing(), this.settings(), Object.values(this.ballots())),
  );

  vote(value: string): void {
    if (this.phase() === "voting" && !this.ballotLocked())
      this.ownVotes.update((v) => ({ ...v, [YOU]: value }));
  }

  clearVote(): void {
    this.ownVotes.update(({ [YOU]: _, ...rest }) => rest);
  }

  setSetting(key: string, value: SettingValue): void {
    this.settingsRaw.set({ ...this.settings(), [key]: value });
  }

  answerForBen(): void {
    const last = this.options().at(-1)?.value;
    if (last && this.phase() === "voting" && !this.ballotLocked())
      this.ownVotes.update((v) => ({ ...v, [BEN]: last }));
  }

  /**
   * Reveals, counting the kind's default for whoever hasn't chosen (as the room does). `onItsOwn`:
   * the round closed by itself or its countdown ran out, rather than someone pressing Reveal.
   */
  reveal(onItsOwn = false): void {
    const fallback = this.playing().defaultValue;
    if (fallback !== undefined) {
      for (const id of [YOU, BEN]) {
        if (this.ballots()[id] === undefined) {
          this.ownVotes.update((v) => ({ ...v, [id]: fallback }));
        }
      }
    }
    this.closedOnItsOwn.set(onItsOwn);
    // A game's scene runs its script only when its round closed on its own, never on Reveal
    const game = this.game();
    const state = this.scriptState();
    if (onItsOwn && game && state) {
      const ballots = Object.values(this.ballots());
      const ran = runScript(game, this.playing(), state, ballots, this.rng);
      this.scriptState.set(ran.state);
      this.scriptNext.set(ran.next);
    }
    this.phase.set("revealed");
  }

  /** A fresh round of `kind` (the settings form starts blank). */
  start(kind: ResolvedKind): void {
    this.kind.set(kind);
    this.settingsRaw.set(undefined);
    this.ownVotes.set({});
    this.phase.set("voting");
    this.closedOnItsOwn.set(false);
    this.timerStarted.set(!!kind.timer?.autostart);
    this.scriptNext.set(null);
  }
}

@Component({
  selector: "app-kind-preview",
  imports: [BallotComponent, KindSettingsComponent, OptionResultsComponent, ScriptHudComponent],
  providers: [PreviewRoom, { provide: RoomService, useExisting: PreviewRoom }],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (room.kind(); as kind) {
      <div class="wa-stack wa-gap-m preview" data-testid="kind-preview">
        @if (stages().length > 1) {
          <wa-button size="s" appearance="plain" variant="neutral" (click)="back()">
            ← Stage {{ stages().length - 1 }}
          </wa-button>
        }
        @if (room.isGame()) {
          <app-script-hud />
        }
        @if (kind.settings) {
          <app-kind-settings />
        }
        <app-ballot />
        @if (kind.results.layout === 'per-option' && (revealed() || kind.visibility === 'live')) {
          <app-option-results />
        }
        @if (revealed()) {
          @if (kind.results.layout === 'per-person') {
            <ul class="answers">
              @for (row of answers(); track row.name) {
                <li>
                  @if (!room.anonymous()) {
                    <strong>{{ row.name }}:</strong>
                  }
                  {{ row.answer }}
                </li>
              }
            </ul>
          }
          <p class="result" data-testid="preview-result">{{ room.summary().line }}</p>
          @if (room.summary().celebrate) {
            <p>🎉 Everyone agrees</p>
          }
          @if (next(); as stage) {
            <wa-button
              size="s"
              appearance="plain"
              variant="brand"
              data-testid="preview-next"
              (click)="follow(stage)"
            >
              Next: {{ stage.title }}
            </wa-button>
          } @else if (room.isGame() && room.closedOnItsOwn()) {
            <p class="hint" data-testid="preview-game-over">The game ends here.</p>
          }
        }
        <div class="wa-cluster wa-gap-s">
          @if (revealed()) {
            <wa-button size="s" variant="neutral" (click)="newRound()">New round</wa-button>
          } @else if (room.ballotLocked()) {
            <wa-button
              size="s"
              variant="brand"
              data-testid="preview-start-timer"
              [attr.disabled]="room.missingSettings().length > 0 ? '' : null"
              (click)="room.timerStarted.set(true)"
            >
              Start timer ({{ kind.timer?.seconds }} s)
            </wa-button>
          } @else {
            <wa-button size="s" variant="brand" (click)="room.reveal(!!kind.timer)">
              {{ kind.timer ? 'Time’s up' : 'Reveal' }}
            </wa-button>
            @if (benWaiting()) {
              <wa-button size="s" appearance="outlined" variant="neutral" (click)="room.answerForBen()">
                Answer for Ben
              </wa-button>
            }
          }
        </div>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .answers {
      margin: 0;
      padding-inline-start: var(--wa-space-l);
    }
    .result {
      margin: 0;
      font-weight: 600;
    }
    .hint {
      margin: 0;
      font-size: 0.85rem;
      color: var(--wa-color-neutral-on-quiet);
    }
  `,
})
export class KindPreviewComponent {
  readonly room = inject(PreviewRoom);
  /** The kind to preview, resolved (stages inlined). */
  readonly kind = input.required<ResolvedKind>();
  /** The stages (a game's scenes) followed so far, the first being `kind`. */
  readonly stages = signal<ResolvedKind[]>([]);
  /** A game: its state as each of `stages` started, for Back. */
  private states: ScriptState[] = [];

  readonly revealed = computed(() => this.room.phase() === "revealed");
  readonly benWaiting = computed(
    () => this.room.missingSettings().length === 0 && this.room.ballots()[BEN] === undefined,
  );
  readonly answers = computed(() => {
    const labels = this.room.labels();
    const ballots = this.room.ballots();
    return this.room.uniquePlayers().map((p) => ({
      name: p.name,
      answer:
        ballots[p.peerId] !== undefined ? (labels[ballots[p.peerId] as string] ?? "") : "no answer",
    }));
  });
  /**
   * The stage the kind's `next` rules (a game: the scene's script) lead to after this round, if
   * any (not after Reveal).
   */
  readonly next = computed(() => {
    if (this.room.isGame()) return this.room.closedOnItsOwn() ? this.room.scriptNext() : null;
    const kind = this.room.kind();
    return kind?.closeWhen && this.room.closedOnItsOwn()
      ? nextKind(kind, Object.values(this.room.ballots()))
      : null;
  });

  constructor() {
    effect(() => {
      const kind = this.kind();
      untracked(() => this.restart(kind));
    });
    // With closeWhen, the round closes once all three have answered as it says, as the server
    // would
    effect(() => {
      const kind = this.room.kind();
      const ballots = this.room.ballots();
      const votes = this.room.uniquePlayers().map((p) => ballots[p.peerId]);
      if (kind && closesNow(kind, votes) && this.room.phase() === "voting") {
        untracked(() => this.room.reveal(true));
      }
    });
  }

  /** Plays `kind` from its start (a game: its root, with its start values). */
  private restart(kind: ResolvedKind): void {
    const game = isGame(kind) ? kind : null;
    const state = game && initialScriptState(game);
    this.states = state ? [state] : [];
    this.room.game.set(game);
    this.room.scriptState.set(state);
    this.stages.set([kind]);
    this.room.start(kind);
  }

  /** A fresh round: of the stage as it is, or, in a game, of the whole game (as New Round does). */
  newRound(): void {
    const current = this.room.kind();
    if (this.room.isGame()) this.restart(this.kind());
    else if (current) this.room.start(current);
  }

  follow(stage: ResolvedKind): void {
    const state = this.room.scriptState();
    if (state) this.states = [...this.states, state];
    this.stages.update((s) => [...s, stage]);
    this.room.start(stage);
  }

  back(): void {
    const stages = this.stages().slice(0, -1);
    const previous = stages.at(-1);
    if (!previous) return;
    this.stages.set(stages);
    if (this.room.isGame()) {
      this.states = this.states.slice(0, stages.length);
      this.room.scriptState.set(this.states.at(-1) ?? null);
    }
    this.room.start(previous);
  }
}
