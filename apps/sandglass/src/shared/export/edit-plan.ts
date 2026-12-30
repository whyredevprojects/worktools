/** An edit's effect on the rest of the day, in words (pure; shown by EditPreview). */

import type { TagDto, WorkDayDto } from "../api";
import { type EditPlan, formatClock, type Instant } from "../domain";
import type { TimeClock } from "../time-entry";

export function planLines(
  day: WorkDayDto,
  plan: EditPlan,
  tags: readonly Pick<TagDto, "id" | "name">[],
  clock: TimeClock,
): string[] {
  const at = (t: Instant) => formatClock(t, day.timeZone, clock);
  const over = (day.computedAt ?? 0) >= day.window.end;
  const span = (s: { start: Instant; end: Instant | null }) =>
    `${at(s.start)}–${s.end === null ? (over ? "no end" : "now") : at(s.end)}`;
  const rows = [
    ...day.segments.map((s) => ({ ...s, name: "Work" })),
    ...day.absences.map((a) => ({
      ...a,
      name: tags.find((t) => t.id === a.tagId)?.name ?? "Time away",
    })),
  ].sort((a, b) => a.start - b.start);

  return rows.flatMap((row) => {
    const gone = plan.removed.find((r) => r.id === row.id);
    if (gone) return gone.merged ? [] : [`${row.name} ${span(row)} is removed`];
    const pieces = [
      ...plan.updated.filter((u) => u.id === row.id),
      ...plan.added.filter((a) => a.from === row.id),
    ].map(span);
    // A change of seconds only reads the same: nothing to say.
    if (pieces.length === 0 || (pieces.length === 1 && pieces[0] === span(row))) return [];
    return [`${row.name} ${span(row)} becomes ${pieces.join(" and ")}`];
  });
}
