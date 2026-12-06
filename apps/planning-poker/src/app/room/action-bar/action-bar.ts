import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  inject,
} from "@angular/core";
import { RoomService } from "../../services/room.service";

@Component({
  selector: "app-action-bar",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <wa-card appearance="filled">
      <div class="wa-flank" style="align-items: center; flex-wrap: wrap; gap: var(--wa-space-s)">
        @if (room.phase() === 'revealed') {
          <div class="average-display">
            <wa-icon name="chart-bar"></wa-icon>
            <span class="average-value">{{ averageText() }}</span>
            @if (averageValue() !== null) {
              <wa-copy-button
                [attr.value]="averageValue()"
                copy-label="Copy result"
                success-label="Copied!"
              ></wa-copy-button>
            }
          </div>
          <div slot="end" class="wa-cluster wa-gap-s">
            <wa-button variant="brand" appearance="filled" (click)="room.newRound()">
              <wa-icon slot="start" name="plus"></wa-icon>
              New Round
            </wa-button>
            <wa-button variant="neutral" appearance="outlined" (click)="room.resetRound()">
              <wa-icon slot="start" name="arrow-rotate-left"></wa-icon>
              Reset
            </wa-button>
          </div>
        } @else {
          <span class="status-text">
            @if (allVoted()) {
              <wa-icon
                name="circle-check"
                style="color: var(--wa-color-success-fill-loud)"
              ></wa-icon>
            }
            {{ statusMessage() }}
          </span>
          <div slot="end" class="wa-cluster wa-gap-s">
            @if (gameMovesOn()) {
              <wa-button
                variant="neutral"
                appearance="outlined"
                data-testid="restart-game"
                (click)="room.newRound()"
              >
                <wa-icon slot="start" name="backward-step"></wa-icon>
                Restart game
              </wa-button>
            } @else {
              <wa-button
                variant="brand"
                appearance="filled"
                [attr.disabled]="canReveal() ? null : ''"
                (click)="revealAndCopy()"
              >
                <wa-icon slot="start" name="eye"></wa-icon>
                Reveal Votes
              </wa-button>
            }
            <wa-button variant="neutral" appearance="outlined" (click)="room.resetRound()">
              <wa-icon slot="start" name="arrow-rotate-left"></wa-icon>
              Reset
            </wa-button>
            <wa-button
              variant="neutral"
              [attr.appearance]="room.isObserver() ? 'filled' : 'outlined'"
              (click)="room.toggleObserver()"
            >
              <wa-icon slot="start" name="eye-slash"></wa-icon>
              {{ room.isObserver() ? 'Observing' : 'Observe' }}
            </wa-button>
          </div>
        }
      </div>
    </wa-card>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    wa-card {
      --spacing: var(--wa-space-m) var(--wa-space-l);
    }

    .status-text {
      display: flex;
      align-items: center;
      gap: var(--wa-space-xs);
      color: var(--wa-color-neutral-on-quiet);
      font-size: 0.95rem;
    }

    .average-display {
      display: flex;
      align-items: center;
      gap: var(--wa-space-xs);
      color: var(--wa-color-neutral-on-quiet);
    }

    .average-value {
      font-size: 1.25rem;
      font-weight: 700;
      color: var(--wa-color-brand-fill-loud);
    }
  `,
})
export class ActionBarComponent {
  readonly room = inject(RoomService);

  /**
   * Reveal can be asked for: the server is there, the round's form is filled in (a round of a
   * half-filled Poll would be recorded as it is) and, for a kind with a timer, it has started.
   */
  readonly canReveal = computed(
    () =>
      this.room.canAskServer() &&
      !this.room.ballotLocked() &&
      this.room.missingSettings().length === 0,
  );

  /**
   * A game's scene with rules: it moves on by itself, and a Reveal would end the game for
   * everyone (the server refuses one), so the bar offers to restart the game instead.
   */
  readonly gameMovesOn = computed(
    () => this.room.isGame() && (this.room.kind().script?.rules?.length ?? 0) > 0,
  );

  readonly voteCount = computed(() => Object.keys(this.room.ballots()).length);

  readonly voters = computed(() => this.room.uniquePlayers().filter((p) => !p.observer));

  readonly allVoted = computed(() => {
    const voters = this.voters();
    const ballots = this.room.ballots();
    return voters.length > 0 && voters.every((p) => ballots[p.peerId] != null);
  });

  readonly statusMessage = computed(() => {
    if (this.allVoted()) {
      return "All votes in!";
    }
    return `Waiting for votes… (${this.voteCount()}/${this.voters().length})`;
  });

  /**
   * The round's average, for kinds whose result is a mean (`results.stat: "mean"`); null if there
   * are no numeric votes, or the kind doesn't average.
   */
  readonly averageValue = computed(() =>
    this.room.kind().results.stat === "mean" ? this.room.summary().outcome || null : null,
  );

  /** The round's result in one line, as the kind sums it up. */
  readonly averageText = computed(() => this.room.summary().line);

  /**
   * Asks the server to reveal the round and, once it has, for a kind whose result is a mean,
   * copies the average to the clipboard (as the server froze it: it may have counted the kind's
   * default for some).
   */
  async revealAndCopy(): Promise<void> {
    if (!(await this.room.revealVotes())) return;
    const value = this.averageValue();
    if (value === null) return;
    await navigator.clipboard
      .writeText(value)
      .catch((err: unknown) => console.error("Failed to copy the result", err));
  }
}
