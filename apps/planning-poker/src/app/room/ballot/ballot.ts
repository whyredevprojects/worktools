import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  inject,
} from "@angular/core";
import { RoomService } from "../../services/room.service";
import { optionText, promptOf } from "../../shared/kind";

/** The ballot of the kind being played: its options as cards or as radios. */
@Component({
  selector: "app-ballot",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (room.missingSettings().length > 0 && room.phase() === 'voting') {
      <p class="hint" data-testid="ballot-waiting">
        Voting starts once this is filled in: {{ room.missingSettings().join(', ') }}
      </p>
    } @else {
      @if (room.kind().ballot === 'cards') {
        @if (prompt()) {
          <p class="prompt" [class.scene]="room.isGame()">{{ prompt() }}</p>
        }
        <div class="card-grid" [class.disabled]="closed()">
          @for (option of room.options(); track option.value) {
            <wa-button
              class="poker-card"
              appearance="outlined"
              [attr.variant]="selected() === option.value ? 'brand' : 'neutral'"
              [attr.data-selected]="selected() === option.value ? '' : null"
              [attr.disabled]="closed() ? '' : null"
              (click)="choose(option.value)"
              >{{ text(option) }}</wa-button
            >
          }
        </div>
      } @else {
        <wa-radio-group
          orientation="vertical"
          [attr.label]="room.isGame() ? null : prompt() || null"
          [value]="selected()"
          [attr.disabled]="closed() ? '' : null"
          (change)="room.vote($any($event.target).value)"
        >
          @if (room.isGame() && prompt()) {
            <span slot="label" class="prompt scene">{{ prompt() }}</span>
          }
          @for (option of room.options(); track option.value) {
            <wa-radio [value]="option.value">{{ text(option) }}</wa-radio>
          }
        </wa-radio-group>
      }
      @if (room.ballotLocked() && !room.kind().timer?.autostart) {
        <p class="hint" data-testid="ballot-locked">Voting opens when the timer starts.</p>
      }
      @if (defaultText(); as fallback) {
        <p class="hint">No answer counts as “{{ fallback }}”.</p>
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .prompt {
      margin: 0 0 var(--wa-space-s);
      font-weight: 600;
    }

    /* A game's scene: a few sentences of story, read rather than scanned */
    .prompt.scene {
      display: block;
      font-weight: var(--wa-font-weight-normal);
      line-height: var(--wa-line-height-normal);
      white-space: pre-line;
      text-wrap: pretty;
      max-width: 65ch;
    }

    /* A long word (a pasted URL) wraps instead of widening the page */
    .prompt,
    wa-radio-group,
    wa-radio,
    wa-radio-group::part(label),
    wa-radio::part(label) {
      overflow-wrap: anywhere;
      min-width: 0;
      max-width: 100%;
    }

    .hint {
      margin: var(--wa-space-xs) 0 0;
      font-size: 0.85rem;
      color: var(--wa-color-neutral-on-quiet);
    }

    .card-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
      gap: var(--wa-space-s);
    }

    .card-grid.disabled {
      opacity: 0.5;
      pointer-events: none;
    }

    .poker-card {
      aspect-ratio: 2/3;
      font-size: 1.25rem;
      font-weight: 700;
    }

    .poker-card[data-selected] {
      box-shadow: var(--wa-shadow-m);
      transform: translateY(-4px);
    }

    .poker-card::part(base) {
      height: 100%;
      border-radius: var(--wa-border-radius-l);
      border-width: 2px;
    }
  `,
})
export class BallotComponent {
  readonly room = inject(RoomService);
  readonly text = optionText;

  /** The prompt, its placeholders filled in from the settings and, in a game, its variables. */
  readonly prompt = computed(() =>
    promptOf(this.room.kind(), this.room.settings(), this.room.scriptVars()),
  );
  /** Nobody can vote: the round is revealed, or its countdown hasn't started. */
  readonly closed = computed(() => this.room.phase() === "revealed" || this.room.ballotLocked());
  readonly selected = computed(() => this.room.ballots()[this.room.myPeerId()] ?? null);
  /** The option counted for those who don't choose, as text. */
  readonly defaultText = computed(() => {
    const value = this.room.kind().defaultValue;
    return value === undefined ? null : (this.room.labels()[value] ?? null);
  });

  choose(value: string): void {
    if (this.closed()) return;
    if (this.selected() !== value) this.room.vote(value);
    else if (this.room.kind().reclickClears) this.room.clearVote();
  }
}
