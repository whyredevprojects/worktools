// My voting types, /voting-types (section 4.1 of docs/planning-poker/custom-kinds-ux.md): the
// types a person saved. Only they can edit them.
import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  inject,
  type OnInit,
  signal,
} from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { errorMessage, TeamApiService } from "../services/team-api.service";
import { canonicalText } from "../shared/custom-kind";

import { type CustomKindDto, LIMITS, type MyKindsDto } from "../shared/team-api";
import { ConfirmDialogComponent, type PendingConfirm } from "../teams/confirm-dialog";
import { copyText, formatDay } from "../teams/room-format";
import { KindTeamsDialogComponent } from "./kind-teams-dialog";

const listOf = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

@Component({
  selector: "app-voting-types-page",
  imports: [RouterLink, ConfirmDialogComponent, KindTeamsDialogComponent],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <div class="page wa-stack wa-gap-l">
      <a routerLink="/" class="back">← Your teams</a>
      <header class="wa-split">
        <h1>My voting types</h1>
        <wa-button
          variant="brand"
          [disabled]="!data()?.canCreate"
          [attr.title]="data()?.canCreate ? null : 'Delete a voting type to add another'"
          routerLink="/voting-types/new"
        >
          <wa-icon slot="start" name="plus"></wa-icon>
          New voting type
        </wa-button>
      </header>
      @if (loadError(); as message) {
        <wa-callout variant="danger" role="alert">
          <wa-icon slot="icon" name="circle-exclamation"></wa-icon>
          {{ message }}
          <wa-button size="s" appearance="outlined" variant="neutral" (click)="load()">Try again</wa-button>
        </wa-callout>
      } @else if (data(); as d) {
        @if (d.kinds.length > 0) {
          <p class="meta">{{ d.kinds.length }} of {{ limit }} · only you can edit these</p>
          <ul class="kinds">
            @for (k of d.kinds; track k.id) {
              <li class="kind">
                <div>
                  <a [routerLink]="['/voting-types', k.id]" class="title">{{ k.title }}</a>
                  @if (k.problems) {
                    <wa-badge variant="danger" pill>Needs fixing</wa-badge>
                  }
                  <div class="meta">{{ detail(k) }}</div>
                </div>
                <wa-dropdown placement="bottom-end" (wa-select)="onMenu(k, $event)">
                  <wa-button slot="trigger" appearance="plain" variant="neutral" size="s" [attr.aria-label]="'Actions for ' + k.title">
                    <wa-icon name="ellipsis"></wa-icon>
                  </wa-button>
                  <wa-dropdown-item value="edit">
                    <wa-icon slot="icon" name="pen"></wa-icon>
                    Edit
                  </wa-dropdown-item>
                  <wa-dropdown-item value="teams">
                    <wa-icon slot="icon" name="users"></wa-icon>
                    Turn on in teams…
                  </wa-dropdown-item>
                  @if (d.canCreate) {
                    <wa-dropdown-item value="duplicate">
                      <wa-icon slot="icon" name="copy"></wa-icon>
                      Duplicate
                    </wa-dropdown-item>
                  }
                  <wa-dropdown-item value="copy">
                    <wa-icon slot="icon" name="code"></wa-icon>
                    Copy JSON
                  </wa-dropdown-item>
                  <wa-dropdown-item value="delete" variant="danger">
                    <wa-icon slot="icon" name="trash"></wa-icon>
                    Delete
                  </wa-dropdown-item>
                </wa-dropdown>
              </li>
            }
          </ul>
        } @else {
          <p>
            A voting type is what a room votes with: a deck, a poll, a yes/no question. Save your
            own here and turn them on for your teams.
          </p>
        }
        @if (message(); as text) {
          <p class="meta" role="status">{{ text }}</p>
        }
      } @else {
        <wa-spinner aria-label="Loading your voting types"></wa-spinner>
      }
    </div>
    <app-confirm-dialog
      [confirm]="pending()"
      (accepted)="runPending()"
      (cancelled)="pending.set(null)"
    />
    @if (teamsFor(); as k) {
      <app-kind-teams-dialog
        [open]="true"
        [kind]="k"
        (changed)="replace($event)"
        (closed)="teamsFor.set(null)"
      />
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .page {
      max-width: 720px;
      margin: 0 auto;
      padding: var(--wa-space-xl);
    }
    h1 {
      margin: 0;
      font-size: var(--wa-font-size-2xl);
    }
    p {
      margin: 0;
    }
    .back {
      color: var(--wa-color-text-quiet);
    }
    .meta {
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-s);
    }
    .kinds {
      list-style: none;
      margin: 0;
      padding: 0;
      border: var(--wa-border-width-s) solid var(--wa-color-surface-border);
      border-radius: var(--wa-border-radius-m);
    }
    .kind {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: var(--wa-space-m);
      padding: var(--wa-space-s) var(--wa-space-m);
    }
    .kind + .kind {
      border-top: var(--wa-border-width-s) solid var(--wa-color-surface-border);
    }
    .title {
      font-weight: 600;
    }
  `,
})
export class VotingTypesPageComponent implements OnInit {
  private readonly api = inject(TeamApiService);
  private readonly router = inject(Router);

  readonly limit = LIMITS.kindsPerPerson;
  readonly data = signal<MyKindsDto | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly pending = signal<PendingConfirm | null>(null);
  readonly teamsFor = signal<CustomKindDto | null>(null);
  private readonly kinds = computed(() => this.data()?.kinds ?? []);

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.loadError.set(null);
    try {
      this.data.set(await this.api.myKinds());
    } catch (err) {
      this.loadError.set(errorMessage(err));
    }
  }

  /** "Payments team, Ops · edited 2 Dec", or where it stands without teams. */
  detail(k: CustomKindDto): string {
    const teams = k.teams.map((t) => t.name);
    const stageOf = this.kinds().filter((other) =>
      ((other.manifest as { next?: { kind?: unknown }[] } | null)?.next ?? []).some(
        (rule) => rule.kind === (k.manifest as { id?: unknown } | null)?.id,
      ),
    );
    const where = teams.length
      ? `${teams.join(", ")}${k.problems ? " (hidden there until fixed)" : ""}`
      : "Not on in a team";
    const parts = [where];
    if (stageOf.length) parts.push(`a stage of ${listOf(stageOf.map((o) => o.title))}`);
    parts.push(`edited ${formatDay(k.updatedAt)}`);
    return parts.join(" · ");
  }

  onMenu(k: CustomKindDto, event: Event): void {
    const value = (event as CustomEvent<{ item?: { value?: string } }>).detail?.item?.value;
    if (value === "edit") void this.router.navigate(["/voting-types", k.id]);
    else if (value === "teams") this.teamsFor.set(k);
    else if (value === "duplicate") {
      void this.router.navigate(["/voting-types/new"], { queryParams: { from: k.id } });
    } else if (value === "copy") void this.copyJson(k);
    else if (value === "delete") this.confirmDelete(k);
  }

  replace(k: CustomKindDto): void {
    this.teamsFor.set(k);
    this.data.update((d) => d && { ...d, kinds: d.kinds.map((x) => (x.id === k.id ? k : x)) });
  }

  async copyJson(k: CustomKindDto): Promise<void> {
    const ok = await copyText(canonicalText(k.manifest));
    this.message.set(ok ? `Copied the JSON of ${k.title}` : "Couldn't copy the JSON");
  }

  confirmDelete(k: CustomKindDto): void {
    const teams = k.teams.map((t) => t.name);
    const where = teams.length
      ? ` It's on in ${listOf(teams)} and disappears from their rooms. Rounds already running keep their copy.`
      : "";
    this.pending.set({
      title: `Delete ${k.title}?`,
      message: `Delete ${k.title}?${where} This can't be undone.`,
      confirmLabel: "Delete",
      run: async () => {
        await this.api.deleteKind(k.id);
        await this.load();
      },
    });
  }

  async runPending(): Promise<void> {
    const pending = this.pending();
    this.pending.set(null);
    if (!pending) return;
    try {
      await pending.run();
    } catch (err) {
      this.message.set(errorMessage(err));
    }
  }
}
