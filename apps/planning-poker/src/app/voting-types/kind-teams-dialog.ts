// "Turn on in teams" (section 4.5 of docs/planning-poker/custom-kinds-ux.md): one switch per team
// where the person is owner or admin. Each switch applies at once.
import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from "@angular/core";
import { errorMessage, TeamApiService } from "../services/team-api.service";
import { type CustomKindDto, canManage, type TeamSummaryDto } from "../shared/team-api";

@Component({
  selector: "app-kind-teams-dialog",
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <wa-dialog
      [label]="'Turn on “' + kind().title + '” in teams'"
      [open]="open()"
      (wa-after-hide)="onHidden($event)"
    >
      <div class="wa-stack wa-gap-m">
        <p>Everyone in a team where it is on can pick it in that team's rooms.</p>
        @if (loadError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        } @else if (teams() === null) {
          <wa-spinner></wa-spinner>
        } @else if (rows().length === 0) {
          <p>
            You can use it in your quick rooms. Turning it on for a team needs an owner or admin
            there.
          </p>
        } @else {
          @for (row of rows(); track row.team.id) {
            <div class="row">
              <wa-switch
                [checked]="row.on"
                [disabled]="!row.manager || busy() === row.team.id || (!row.on && !usable())"
                (change)="toggle(row.team, $any($event.target).checked)"
              >
                {{ row.team.name }}
              </wa-switch>
              <span class="meta">{{ row.team.role }}</span>
            </div>
            @if (!row.manager) {
              <p class="meta">You're a member here: only an owner or admin can turn it off.</p>
            }
            @if (errors()[row.team.id]; as message) {
              <p class="error" role="alert">{{ message }}</p>
            }
          }
          <p class="meta">Only teams where you're the owner or an admin can be turned on.</p>
          @if (!usable()) {
            <p class="meta">It needs fixing before it can be turned on anywhere.</p>
          }
        }
      </div>
      <wa-button slot="footer" variant="brand" (click)="closed.emit()">Done</wa-button>
    </wa-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    p {
      margin: 0;
    }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--wa-space-m);
    }
    .meta {
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-s);
    }
    .error {
      color: var(--wa-color-danger-on-quiet);
      font-size: var(--wa-font-size-s);
    }
  `,
})
export class KindTeamsDialogComponent {
  private readonly api = inject(TeamApiService);

  readonly open = input(false);
  readonly kind = input.required<CustomKindDto>();
  /** The type as it is after a switch changed (its `teams`). */
  readonly changed = output<CustomKindDto>();
  readonly closed = output();

  readonly teams = signal<TeamSummaryDto[] | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly busy = signal<string | null>(null);
  readonly errors = signal<Record<string, string>>({});
  readonly usable = computed(() => this.kind().problems === null);
  /** Teams the person manages, plus those it is on in where they are only a member. */
  readonly rows = computed(() => {
    const on = new Set(this.kind().teams.map((t) => t.id));
    return (this.teams() ?? [])
      .filter((team) => canManage(team.role) || on.has(team.id))
      .map((team) => ({ team, on: on.has(team.id), manager: canManage(team.role) }));
  });

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => void this.loadTeams());
    });
  }

  async loadTeams(): Promise<void> {
    this.loadError.set(null);
    this.errors.set({});
    try {
      this.teams.set(await this.api.teams());
    } catch (err) {
      this.loadError.set(errorMessage(err));
    }
  }

  async toggle(team: TeamSummaryDto, on: boolean): Promise<void> {
    this.busy.set(team.id);
    this.errors.update(({ [team.id]: _, ...rest }) => rest);
    try {
      await this.api.setTeamKind(team.id, this.kind().id, on);
      this.changed.emit(await this.api.kind(this.kind().id));
    } catch (err) {
      this.errors.update((e) => ({ ...e, [team.id]: errorMessage(err) }));
      // The switch shows what is stored
      this.changed.emit({ ...this.kind() });
    } finally {
      this.busy.set(null);
    }
  }

  /** Only the dialog's own hide (Escape, overlay) counts, not a nested element's. */
  onHidden(event: Event): void {
    if (event.target === event.currentTarget && this.open()) this.closed.emit();
  }
}
