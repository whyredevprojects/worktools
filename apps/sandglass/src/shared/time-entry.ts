/**
 * Typed times. People type a time the way they say it ("9", "930", "9.30",
 * "5:15p", "17h45"), not in the "HH:MM" a native time input insists on.
 * parseTime reads all of those into the "HH:MM" wire value (24-hour, the
 * value instantFor and the API take); formatTime shows that value back in
 * the user's clock; shiftTime steps it for arrow keys and nudge buttons.
 *
 * Pure: used by the browser's time fields and unit-tested.
 */

export type TimeClock = "24" | "12";

const pad = (n: number) => String(n).padStart(2, "0");
const wire = (h: number, m: number) => `${pad(h)}:${pad(m)}`;

const MERIDIEM_RE = /\s*([ap])\.?\s*(?:m\.?)?\s*$/i;

/**
 * Text → "HH:MM", or null when it isn't a time. "" is null too: callers
 * decide whether empty is allowed.
 *
 * Digits alone: 1–2 digits are an hour ("9" → 09:00), 3–4 are hour and
 * minutes ("930" → 09:30, "1745" → 17:45). Any of `: . , h` or a space may
 * separate them. "a"/"am"/"p"/"pm" make it a 12-hour time.
 *
 * With `clock` "12" and no am/pm, a bare 1–6 reads as afternoon ("5" →
 * 17:00): nobody on a 12-hour clock logs work at five in the morning, and
 * 01:00–03:59 would land on the next morning past the 04:00 rollover.
 */
export function parseTime(text: string, clock: TimeClock = "24"): string | null {
  let s = text.trim().toLowerCase();
  if (s === "") return null;

  let meridiem: "a" | "p" | null = null;
  const m = MERIDIEM_RE.exec(s);
  if (m) {
    meridiem = m[1] === "a" ? "a" : "p";
    s = s.slice(0, m.index).trim();
  }

  let hour: number;
  let minute: number;
  const parts = /^(\d{1,2})\s*(?:[:.,h]|\s)\s*(\d{1,2})$/.exec(s);
  if (parts) {
    if (parts[2]?.length !== 2) return null;
    hour = Number(parts[1]);
    minute = Number(parts[2]);
  } else if (/^\d{1,4}$/.test(s)) {
    if (s.length <= 2) {
      hour = Number(s);
      minute = 0;
    } else {
      hour = Number(s.slice(0, -2));
      minute = Number(s.slice(-2));
    }
  } else if (/^\d{1,2}h$/.test(s)) {
    hour = Number(s.slice(0, -1));
    minute = 0;
  } else {
    return null;
  }
  if (minute > 59) return null;

  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "a") hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  } else {
    if (hour > 23) return null;
    if (clock === "12" && hour >= 1 && hour <= 6) hour += 12;
  }
  return wire(hour, minute);
}

/** "HH:MM" → what the user reads: "09:30" or "9:30 AM". Anything else as is. */
export function formatTime(value: string, clock: TimeClock): string {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m || clock === "24") return value;
  const h = Number(m[1]);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * "HH:MM" moved by `minutes`, wrapping round midnight. Steps snap to the
 * step's grid first, so 09:03 + 5 is 09:05 and 09:03 − 5 is 09:00.
 */
export function shiftTime(value: string, minutes: number): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const total = Number(m[1]) * 60 + Number(m[2]);
  const step = Math.abs(minutes);
  let next: number;
  if (step > 1 && total % step !== 0) {
    next = minutes > 0 ? Math.ceil(total / step) * step : Math.floor(total / step) * step;
  } else {
    next = total + minutes;
  }
  const day = 24 * 60;
  next = ((next % day) + day) % day;
  return wire(Math.floor(next / 60), next % 60);
}
