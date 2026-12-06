import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  inject,
} from "@angular/core";
import { RoomService } from "../../services/room.service";

/**
 * A game's variables as a row of small badges (`hp 3 · gold 5 · 🎲 4`): the declared ones in
 * order, then the last roll once there was one. Shown by its parent only while a game is played.
 */
@Component({
  selector: "app-script-hud",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (vars().length > 0 || roll() > 0) {
      <ul class="hud" data-testid="script-hud" aria-label="Game state">
        @for (v of vars(); track v.name) {
          <li>
            <wa-badge variant="neutral" appearance="filled-outlined" pill>
              <span class="name">{{ v.name }}</span>&ngsp;<span class="value">{{ v.value }}</span>
            </wa-badge>
          </li>
        }
        @if (roll() > 0) {
          <li>
            <wa-badge variant="brand" appearance="filled-outlined" pill data-testid="script-roll">
              <wa-icon name="dice" label="Roll"></wa-icon>
              <span class="value">{{ roll() }}</span>
            </wa-badge>
          </li>
        }
      </ul>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .hud {
      display: flex;
      flex-wrap: wrap;
      gap: var(--wa-space-2xs) var(--wa-space-xs);
      margin: 0;
      padding: 0;
      list-style: none;
    }

    wa-badge {
      font-weight: var(--wa-font-weight-normal);
      gap: 0.4em;
    }

    .name {
      color: var(--wa-color-text-quiet);
    }

    .value {
      font-weight: var(--wa-font-weight-semibold);
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class ScriptHudComponent {
  readonly room = inject(RoomService);

  /** The declared variables, in order (`roll` apart). */
  readonly vars = computed(() =>
    Object.entries(this.room.scriptVars())
      .filter(([name]) => name !== "roll")
      .map(([name, value]) => ({ name, value })),
  );
  /** The last roll; 0 before any. */
  readonly roll = computed(() => this.room.scriptVars()["roll"] ?? 0);
}
