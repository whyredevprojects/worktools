/**
 * What saving (or deleting) will do to the rest of the day, in words, before
 * it happens: the same plan the Worker carries out (shared/domain/edit.ts).
 */

import type { TagDto, WorkDayDto } from "../../../shared/api";
import type { EditPlan, Stretch } from "../../../shared/domain";
import { planLines } from "../../../shared/export/edit-plan";
import type { TimeClock } from "../../../shared/time-entry";

export function stretchesOf(day: WorkDayDto): Stretch[] {
  return [
    ...day.segments.map((s) => ({ id: s.id, kind: "work" as const, start: s.start, end: s.end })),
    ...day.absences.map((a) => ({ id: a.id, kind: "away" as const, start: a.start, end: a.end })),
  ];
}

export function EditPreview({
  day,
  plan,
  tags,
  clock,
}: {
  day: WorkDayDto;
  plan: EditPlan | null;
  tags: readonly TagDto[];
  clock: TimeClock;
}) {
  const lines = plan ? planLines(day, plan, tags, clock) : [];
  return (
    <div role="status">
      {lines.length > 0 ? (
        <wa-callout variant="neutral" appearance="outlined" size="s">
          <wa-icon slot="icon" name="pen"></wa-icon>
          <div className="wa-stack wa-gap-2xs">
            <span>Saving also changes the time around it:</span>
            <ul className="wa-stack wa-gap-3xs wa-list-plain" data-testid="edit-preview">
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </wa-callout>
      ) : null}
    </div>
  );
}
