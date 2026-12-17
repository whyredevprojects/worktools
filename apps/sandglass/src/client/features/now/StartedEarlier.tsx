/**
 * "Started earlier" (concept §2 "Forgotten clock-in"): clock in at the
 * scheduled start, 15 or 30 minutes ago, or a custom time. Backdated
 * punches are marked as edited.
 */

import { useState } from "react";
import type { SettingsDto } from "../../../shared/api/common";
import { formatClock, type Instant } from "../../../shared/domain";
import { earlierOptions } from "../../../shared/now/earlier";
import { instantOnWorkDate } from "../../../shared/now/model";
import { TimeField } from "../../components/TimeField";
import { Dialog } from "../../components/ui";

export function StartedEarlierDialog({
  open,
  onClose,
  onPick,
  now,
  date,
  timeZone,
  settings,
  expectedStart,
  notBefore,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (at: Instant) => void;
  now: Instant;
  date: string;
  timeZone: string;
  settings: SettingsDto;
  expectedStart: Instant | null;
  notBefore: Instant | null;
}) {
  const [custom, setCustom] = useState<string | null>("");
  const [error, setError] = useState<string | null>(null);
  const clock = (at: Instant) => formatClock(at, timeZone, settings.display.clockFormat);
  const options = earlierOptions(now, expectedStart, notBefore, clock);

  const pick = (at: Instant) => {
    setError(null);
    setCustom("");
    onPick(at);
  };

  return (
    <Dialog open={open} label="When did you start?" onClose={onClose}>
      <div className="wa-stack wa-gap-m">
        <div className="wa-stack wa-gap-xs">
          {options.map((o) => (
            <wa-button
              key={o.key}
              appearance="outlined"
              variant="neutral"
              onClick={() => pick(o.at)}
            >
              <wa-icon slot="start" name="clock-rotate-left"></wa-icon>
              {o.label}
            </wa-button>
          ))}
        </div>
        <form
          className="wa-cluster wa-gap-xs wa-align-items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom === null) {
              setError("That isn't a time: try 8:45 or 0845.");
              return;
            }
            if (!custom) return;
            const at = instantOnWorkDate(date, custom, timeZone, settings.rolloverHour);
            if (at > now) {
              setError("That time is in the future.");
              return;
            }
            pick(at);
          }}
        >
          <TimeField
            label="Another time"
            value={custom ?? ""}
            clock={settings.display.clockFormat}
            required
            nudge={false}
            onChange={(v) => {
              setError(null);
              setCustom(v);
            }}
          />
          <wa-button type="submit" variant="neutral" disabled={!custom}>
            Clock in
          </wa-button>
        </form>
        {error ? (
          <p className="wa-caption-m sg-now-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="wa-caption-m sg-quiet">A clock-in entered by hand carries the edited mark.</p>
      </div>
    </Dialog>
  );
}
