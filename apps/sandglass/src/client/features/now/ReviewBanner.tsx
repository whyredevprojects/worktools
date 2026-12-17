/**
 * Needs review (concept §2 "Forgotten clock-out"): "When did you leave on
 * Tuesday?" with one-tap answers and a custom time. Until it is answered
 * the day counts only up to the moment it hit zero.
 */

import { useQueryClient } from "@tanstack/react-query";
import { weekdayName } from "@workspace/dates";
import { useState } from "react";
import type { SettingsDto } from "../../../shared/api/common";
import type { ReviewDto } from "../../../shared/api/now";
import { formatClock, type Instant, REVIEW_END_LABELS } from "../../../shared/domain";
import { timeOf } from "../../../shared/export/edit-time";
import { instantOnWorkDate } from "../../../shared/now/model";
import { TimeField } from "../../components/TimeField";
import { errorMessage } from "../../lib/api";
import { showToast } from "../../lib/toast";
import { resolveReview } from "./queries";

function dayName(date: string, today: string): string {
  return date === today ? "today" : weekdayName(date);
}

function ReviewItem({
  review,
  today,
  settings,
}: {
  review: ReviewDto;
  today: string;
  settings: SettingsDto;
}) {
  const qc = useQueryClient();
  const [custom, setCustom] = useState<string | null>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { day } = review;
  const clock = (at: Instant) => formatClock(at, day.timeZone, settings.display.clockFormat);
  const name = dayName(day.date, today);

  const resolve = async (end: Instant) => {
    setBusy(true);
    setError(null);
    try {
      await resolveReview(qc, { clientId: crypto.randomUUID(), date: day.date, end });
      showToast(`${name === "today" ? "Today" : name} ends at ${clock(end)}.`, "check");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <wa-callout variant="warning" appearance="outlined" className="sg-now-review">
      <wa-icon slot="icon" name="circle-question"></wa-icon>
      <div className="wa-stack wa-gap-s">
        <div className="wa-stack wa-gap-3xs">
          <h2 className="wa-heading-s">
            When did you leave {name === "today" ? "" : "on "}
            {name}?
          </h2>
          <p className="wa-caption-m">
            You clocked in at {clock(review.segmentStart)} and never clocked out. Until you say, the
            day counts up to when its full hours were spent.
          </p>
        </div>
        <div className="wa-cluster wa-gap-xs">
          {review.options.map((o) => (
            <wa-button
              key={o.kind}
              size="s"
              appearance="outlined"
              variant="neutral"
              disabled={busy}
              onClick={() => void resolve(o.at)}
            >
              {REVIEW_END_LABELS[o.kind]} · {clock(o.at)}
            </wa-button>
          ))}
        </div>
        <form
          className="wa-cluster wa-gap-xs wa-align-items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (!custom) return;
            void resolve(instantOnWorkDate(day.date, custom, day.timeZone, settings.rolloverHour));
          }}
        >
          <TimeField
            size="s"
            label="Another time"
            value={custom ?? ""}
            clock={settings.display.clockFormat}
            required
            fallback={() => timeOf(review.segmentStart, day.timeZone)}
            onChange={setCustom}
          />
          <wa-button size="s" type="submit" variant="neutral" disabled={busy || !custom}>
            Save
          </wa-button>
        </form>
        {error ? (
          <p className="wa-caption-m sg-now-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </wa-callout>
  );
}

export function ReviewBanner({
  reviews,
  today,
  settings,
}: {
  reviews: readonly ReviewDto[];
  today: string;
  settings: SettingsDto;
}) {
  if (reviews.length === 0) return null;
  return (
    <div className="wa-stack wa-gap-s">
      {reviews.map((r) => (
        <ReviewItem key={r.segmentId} review={r} today={today} settings={settings} />
      ))}
    </div>
  );
}
