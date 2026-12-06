// The voting type editor, /voting-types/new and /voting-types/:kindId (section 4.2 of
// docs/planning-poker/custom-kinds-ux.md): paste the JSON, read the problems, try the preview,
// Save, choose teams.
import {
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  computed,
  DestroyRef,
  inject,
  type OnInit,
  signal,
} from "@angular/core";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { POINTS } from "../kinds/core";
import { ApiError, errorMessage, isNotFound, TeamApiService } from "../services/team-api.service";
import { canonicalText, type SavedKind } from "../shared/custom-kind";
import type { KindDef } from "../shared/kind";
import { type CustomKindDto, KIND_ERROR_CODES } from "../shared/team-api";
import { copyText } from "../teams/room-format";
import {
  checkEditorText,
  copyOf,
  type EditorCheck,
  formatText,
  NEW_KIND_ID,
  sizeLine,
  stripFence,
} from "./editor-check";
import { KindPreviewComponent } from "./kind-preview";
import { KindTeamsDialogComponent } from "./kind-teams-dialog";

const CHECK_DELAY_MS = 200;

/** Point voting as a manifest (it has no `next` rules). */
const { next: _, ...POINTS_MANIFEST } = POINTS;

const savedKinds = (kinds: readonly CustomKindDto[]): SavedKind[] =>
  kinds.map((k) => ({ id: k.id, manifest: k.manifest, updatedAt: k.updatedAt }));

@Component({
  selector: "app-kind-editor",
  imports: [RouterLink, KindPreviewComponent, KindTeamsDialogComponent],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <div class="page wa-stack wa-gap-l">
      <a routerLink="/voting-types" class="back">← My voting types</a>
      @if (notFound()) {
        <wa-callout variant="neutral">
          <wa-icon slot="icon" name="circle-info"></wa-icon>
          Voting type not found. It may have been deleted, or it isn't one of yours.
        </wa-callout>
      } @else if (loadError(); as message) {
        <wa-callout variant="danger" role="alert">
          <wa-icon slot="icon" name="circle-exclamation"></wa-icon>
          {{ message }}
          <wa-button size="s" appearance="outlined" variant="neutral" (click)="load()">Try again</wa-button>
        </wa-callout>
      } @else if (loaded()) {
        <header class="wa-split">
          <h1>{{ heading() }}</h1>
          <div class="wa-cluster wa-gap-s">
            @if (saved(); as k) {
              <wa-button appearance="outlined" variant="neutral" (click)="teamsOpen.set(true)">
                Teams ({{ k.teams.length }})
              </wa-button>
            }
            <wa-button variant="brand" [disabled]="!canSave()" [loading]="saving()" (click)="save()">
              Save
            </wa-button>
          </div>
        </header>
        @if (inUse(); as line) {
          <p class="meta">{{ line }}</p>
        }
        @if (status(); as message) {
          <p class="meta" role="status">{{ message }}</p>
        }

        <div class="columns">
          <div class="wa-stack wa-gap-s">
            <wa-textarea
              class="json"
              label="JSON"
              rows="18"
              resize="vertical"
              spellcheck="false"
              placeholder="Paste the JSON for a voting type"
              [value]="text()"
              (input)="onInput($event)"
            ></wa-textarea>
            <div class="wa-cluster wa-gap-s">
              <wa-button size="s" appearance="outlined" variant="neutral" (click)="format()">
                Format
              </wa-button>
              <wa-dropdown (wa-select)="startFrom($event)">
                <wa-button slot="trigger" size="s" appearance="outlined" variant="neutral" with-caret>
                  Start from
                </wa-button>
                @for (option of starters(); track option.id) {
                  <wa-dropdown-item [value]="option.id">{{ option.title }}</wa-dropdown-item>
                }
              </wa-dropdown>
              <span class="meta">{{ size() }}</span>
            </div>
            @if (!text().trim()) {
              <p class="meta">
                Describe the voting type to Claude with the <code>voting-kind</code> skill, or give
                any assistant the instructions.
                <wa-button size="s" appearance="plain" variant="brand" (click)="copyInstructions()">
                  Copy instructions for an AI assistant
                </wa-button>
              </p>
            }
            <div role="alert" class="check" data-testid="kind-check">
              @switch (check().state) {
                @case ("not-json") {
                  <p class="bad">✗ Not valid JSON: {{ notJson() }}</p>
                }
                @case ("problems") {
                  <p class="bad">✗ {{ problems().length }} {{ problems().length === 1 ? 'problem' : 'problems' }}</p>
                  <ul>
                    @for (problem of problems(); track $index) {
                      <li>{{ problem }}</li>
                    }
                  </ul>
                }
                @case ("valid") {
                  <p class="good">✓ {{ valid()?.summary }}</p>
                  @if (valid()?.warning; as warning) {
                    <p class="meta">{{ warning }}</p>
                  }
                }
              }
            </div>
          </div>
          <div class="preview" [class.dim]="check().state !== 'valid'">
            <h2>Preview</h2>
            @if (previewKind(); as kind) {
              <app-kind-preview [kind]="kind" />
            } @else {
              <p class="meta">The preview appears here.</p>
            }
          </div>
        </div>
      }
    </div>
    @if (saved(); as k) {
      <app-kind-teams-dialog
        [open]="teamsOpen()"
        [kind]="k"
        (changed)="saved.set($event)"
        (closed)="teamsOpen.set(false)"
      />
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: `
    .page {
      max-width: 1100px;
      margin: 0 auto;
      padding: var(--wa-space-xl);
    }
    h1 {
      margin: 0;
      font-size: var(--wa-font-size-2xl);
    }
    h2 {
      margin: 0 0 var(--wa-space-s);
      font-size: var(--wa-font-size-m);
    }
    .back {
      color: var(--wa-color-text-quiet);
    }
    .meta {
      margin: 0;
      color: var(--wa-color-text-quiet);
      font-size: var(--wa-font-size-s);
    }
    .columns {
      display: grid;
      gap: var(--wa-space-l);
      grid-template-columns: 1fr;
    }
    @media (min-width: 900px) {
      .columns {
        grid-template-columns: 1fr 1fr;
      }
    }
    .json::part(textarea) {
      font-family: var(--wa-font-family-code);
      font-size: var(--wa-font-size-s);
    }
    .check p,
    .check ul {
      margin: 0;
    }
    .bad {
      color: var(--wa-color-danger-on-quiet);
    }
    .good {
      color: var(--wa-color-success-on-quiet);
    }
    .dim {
      opacity: 0.5;
    }
  `,
})
export class KindEditorComponent implements OnInit {
  private readonly api = inject(TeamApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** The kind id in the URL; null for a new type. */
  private kindId = this.route.snapshot.paramMap.get("kindId");
  readonly loaded = signal(false);
  readonly notFound = signal(false);
  readonly loadError = signal<string | null>(null);
  /** The saved type (null until the first save of a new one). */
  readonly saved = signal<CustomKindDto | null>(null);
  /** The person's other types, for the set rules. */
  private readonly others = signal<SavedKind[]>([]);
  readonly text = signal("");
  readonly check = signal<EditorCheck>({ state: "empty" });
  /** The last valid kind, for a dimmed preview while the text has problems. */
  private readonly lastValid = signal<EditorCheck | null>(null);
  readonly serverProblems = signal<string[] | null>(null);
  readonly saving = signal(false);
  readonly status = signal<string | null>(null);
  readonly teamsOpen = signal(false);
  readonly starters = signal<{ id: string; title: string; manifest: KindDef }[]>([
    { id: POINTS.id, title: POINTS.title, manifest: POINTS_MANIFEST },
  ]);

  readonly valid = computed(() => {
    const c = this.check();
    return c.state === "valid" ? c : null;
  });
  readonly notJson = computed(() => {
    const c = this.check();
    return c.state === "not-json" ? c.message : "";
  });
  readonly problems = computed(() => {
    const c = this.check();
    return this.serverProblems() ?? (c.state === "problems" ? c.problems : []);
  });
  readonly previewKind = computed(() => {
    const c = this.valid() ?? this.lastValid();
    return c?.state === "valid" ? c.resolved : null;
  });
  readonly heading = computed(
    () => this.valid()?.kind.title ?? this.saved()?.title ?? "New voting type",
  );
  readonly size = computed(() => sizeLine(this.text()));
  /** The text differs from what is saved. */
  readonly dirty = computed(() => {
    const saved = this.saved();
    if (!saved) return this.text().trim() !== "";
    return formatText(this.text()) !== canonicalText(saved.manifest);
  });
  readonly canSave = computed(
    () => this.valid() !== null && this.dirty() && this.serverProblems() === null,
  );
  readonly inUse = computed(() => {
    const teams = this.saved()?.teams ?? [];
    if (teams.length === 0) return null;
    const names = teams.map((t) => t.name);
    const list =
      names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return `On in ${list}. Saving changes it there from the next round.`;
  });

  constructor() {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (this.dirty()) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      window.removeEventListener("beforeunload", beforeUnload);
    });
  }

  ngOnInit(): void {
    void this.load();
    void import("../kinds/plugins.generated").then(({ PLUGIN_KINDS }) =>
      this.starters.update((s) => [
        ...s,
        ...PLUGIN_KINDS.map((manifest) => ({ id: manifest.id, title: manifest.title, manifest })),
      ]),
    );
  }

  async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const mine = await this.api.myKinds();
      const kindId = this.kindId;
      const current = kindId ? mine.kinds.find((k) => k.id === kindId) : undefined;
      if (kindId && !current) {
        this.notFound.set(true);
        return;
      }
      this.others.set(savedKinds(mine.kinds.filter((k) => k.id !== kindId)));
      if (current) {
        this.saved.set(current);
        this.setText(canonicalText(current.manifest));
        // Just saved for the first time: offer to turn it on in teams
        if ((history.state as { teams?: boolean } | null)?.teams) this.teamsOpen.set(true);
      } else {
        // Duplicate (?from=) or Copy to my voting types (a manifest in the navigation state)
        const from = this.route.snapshot.queryParamMap.get("from");
        const source = from
          ? mine.kinds.find((k) => k.id === from)?.manifest
          : (history.state as { manifest?: unknown } | null)?.manifest;
        if (source) this.setText(canonicalText(copyOf(source as KindDef, this.others())));
      }
      this.runCheck();
      this.loaded.set(true);
    } catch (err) {
      this.loadError.set(errorMessage(err));
    }
  }

  /** Whether the router may leave the page (asks when there are unsaved changes). */
  canLeave(): boolean {
    return !this.dirty() || window.confirm("Discard your changes?");
  }

  onInput(event: Event): void {
    const value = (event.target as { value?: string } | null)?.value ?? "";
    const stripped = stripFence(value);
    this.text.set(stripped);
    if (stripped !== value) (event.target as unknown as { value: string }).value = stripped;
    this.serverProblems.set(null);
    this.status.set(null);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.runCheck(), CHECK_DELAY_MS);
  }

  format(): void {
    this.setText(formatText(this.text()));
  }

  startFrom(event: Event): void {
    const value = (event as CustomEvent<{ item?: { value?: string } }>).detail?.item?.value;
    const starter = this.starters().find((s) => s.id === value);
    if (starter) this.setText(canonicalText(copyOf(starter.manifest, this.others())));
  }

  async copyInstructions(): Promise<void> {
    try {
      const res = await fetch("/kind-skill/SKILL.md");
      const ok = res.ok && (await copyText(await res.text()));
      this.status.set(ok ? "Instructions copied" : "Couldn't copy the instructions");
    } catch {
      this.status.set("Couldn't copy the instructions");
    }
  }

  async save(): Promise<void> {
    const valid = this.valid();
    if (!valid || this.saving()) return;
    this.saving.set(true);
    this.status.set(null);
    try {
      const saved = this.saved();
      const result = saved
        ? await this.api.updateKind(saved.id, valid.kind)
        : await this.api.createKind(valid.kind);
      this.saved.set(result);
      this.setText(canonicalText(result.manifest));
      this.status.set("Saved");
      if (!saved) {
        // The route makes a new editor: it opens Teams from the navigation state
        this.kindId = result.id;
        await this.router.navigate(["/voting-types", result.id], {
          replaceUrl: true,
          state: { teams: true },
        });
      }
    } catch (err) {
      const fields = err instanceof ApiError ? err.fields["manifest"] : undefined;
      if (fields && (err as ApiError).code !== KIND_ERROR_CODES.kindLimit) {
        this.serverProblems.set(fields.split("\n"));
      } else if (isNotFound(err)) {
        this.notFound.set(true);
      } else {
        this.status.set(errorMessage(err));
      }
    } finally {
      this.saving.set(false);
    }
  }

  private setText(text: string): void {
    this.text.set(text);
    this.serverProblems.set(null);
    this.runCheck();
  }

  private runCheck(): void {
    const check = checkEditorText(
      this.text(),
      this.saved()?.id ?? NEW_KIND_ID,
      this.others(),
      this.saved()?.manifest ?? null,
    );
    this.check.set(check);
    if (check.state === "valid") this.lastValid.set(check);
  }
}
