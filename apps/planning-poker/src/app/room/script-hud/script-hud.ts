import { ChangeDetectionStrategy, Component, CUSTOM_ELEMENTS_SCHEMA, inject } from "@angular/core";
import { RoomService } from "../../services/room.service";

/**
 * A game's state as a row of small badges (`hp 3 · gold 5 · 🎲 4`): what its `script.show`
 * names, in order, or every variable then the last roll (`hudItems`). Shown by its parent only
 * while a game is played.
 */
@Component({
  selector: "app-script-hud",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (room.scriptHud().length > 0) {
      <ul class="hud" data-testid="script-hud" aria-label="Game state">
        @for (item of room.scriptHud(); track item.name) {
          <li>
            @if (item.name === "roll") {
              <wa-badge variant="brand" appearance="filled-outlined" pill data-testid="script-roll">
                <wa-icon name="dice" label="Roll"></wa-icon>
                <span class="value">{{ item.value }}</span>
              </wa-badge>
            } @else {
              <wa-badge variant="neutral" appearance="filled-outlined" pill>
                <span class="name">{{ item.name }}</span>&ngsp;<span class="value">{{
                  item.value
                }}</span>
              </wa-badge>
            }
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
}
