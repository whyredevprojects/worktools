/**
 * A time you can type the way you say it. A plain text field, not a native
 * time input: those make you aim at hour, minute and AM/PM segments one by
 * one, and on a phone they open a spinner. Here "930", "9.30", "5:15p" or
 * "1745" all work (see shared/time-entry), focus selects the whole value so
 * typing replaces it, ↑/↓ step 5 minutes (Shift: 1), and the −5/+5 buttons
 * do the same for a thumb.
 *
 * The value is the "HH:MM" wire value. onChange gets that on every keystroke,
 * "" when the field is emptied, or null while the text isn't a time, so a
 * form can refuse to save it instead of saving the old value. Fields that
 * save as they go (Settings) use onCommit instead: it fires once, on blur,
 * Enter or a step, with a valid time that differs from the value.
 */

import type WaInput from "@awesome.me/webawesome/dist/components/input/input.js";
import { useEffect, useRef, useState } from "react";
import { formatTime, parseTime, shiftTime, type TimeClock } from "../../shared/time-entry";

const STEP = 5;

export function TimeField({
  label,
  value,
  onChange,
  onCommit,
  clock,
  hint,
  required = false,
  disabled = false,
  size = "m",
  focusOnOpen = false,
  fallback,
  nudge = true,
  className,
}: {
  label: string;
  /** "HH:MM" or "". */
  value: string;
  onChange?: (value: string | null) => void;
  onCommit?: (value: string) => void;
  clock: TimeClock;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  size?: "s" | "m";
  /** Marks the field for the enclosing wa-dialog to focus when it opens. */
  focusOnOpen?: boolean;
  /** Where ↑/↓ and −5/+5 start from while the field is empty ("HH:MM"). */
  fallback?: () => string;
  /** The −5/+5 buttons (off in tight grids; ↑/↓ still step). */
  nudge?: boolean;
  className?: string;
}) {
  const ref = useRef<WaInput | null>(null);
  const focused = useRef(false);
  const keepSelection = useRef(false);
  const [hasFocus, setHasFocus] = useState(false);
  const [draft, setDraft] = useState(() => formatTime(value, clock));
  const [invalid, setInvalid] = useState(false);

  // Follow the value from outside (a dialog opening on another row) unless
  // the user is typing in the field.
  useEffect(() => {
    if (focused.current) return;
    setDraft(formatTime(value, clock));
    setInvalid(false);
  }, [value, clock]);

  useEffect(() => {
    ref.current?.toggleAttribute("autofocus", focusOnOpen);
  }, [focusOnOpen]);

  useEffect(() => {
    ref.current?.setCustomValidity(invalid ? "Type a time like 9:30 or 1745." : "");
  }, [invalid]);

  function read(text: string) {
    setDraft(text);
    if (text.trim() === "") {
      setInvalid(false);
      onChange?.("");
      return;
    }
    const parsed = parseTime(text, clock);
    setInvalid(parsed === null);
    onChange?.(parsed);
  }

  function commit(next: string | null) {
    if (next !== null && next !== value) onCommit?.(next);
  }

  function step(minutes: number) {
    const base = parseTime(draft, clock) ?? (draft.trim() === "" ? (fallback?.() ?? null) : null);
    if (base === null) return;
    const next = shiftTime(base, minutes);
    if (next === null) return;
    setDraft(formatTime(next, clock));
    setInvalid(false);
    onChange?.(next);
    commit(next);
  }

  const parsed = parseTime(draft, clock);
  // Say how an ambiguous entry was read ("530" → "Reads as 5:30 PM").
  const reading =
    hasFocus && parsed !== null && formatTime(parsed, clock) !== draft.trim()
      ? `Reads as ${formatTime(parsed, clock)}`
      : null;
  const shownHint = invalid ? "Type a time like 9:30 or 1745." : (reading ?? hint ?? "");

  return (
    <wa-input
      ref={(el: WaInput | null) => {
        ref.current = el;
      }}
      label={label}
      value={draft}
      required={required}
      disabled={disabled}
      size={size}
      hint={shownHint}
      autocomplete="off"
      inputmode={clock === "24" ? "decimal" : "text"}
      enterkeyhint="done"
      placeholder={clock === "24" ? "09:00" : "9:00 AM"}
      className={["sg-time-field", invalid ? "sg-time-field-invalid" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      onInput={(e) => read(String((e.target as WaInput).value ?? ""))}
      onFocus={() => {
        focused.current = true;
        setHasFocus(true);
        // Select everything, so typing replaces the time instead of editing
        // it. Now, not a frame later: a fast typist's first digit would be
        // selected and lost. A click's own mouseup would undo it, so that
        // one mouseup is cancelled.
        ref.current?.select();
        keepSelection.current = true;
      }}
      onMouseUp={(e) => {
        if (keepSelection.current) e.preventDefault();
        keepSelection.current = false;
      }}
      onBlur={() => {
        focused.current = false;
        keepSelection.current = false;
        setHasFocus(false);
        const p = parseTime(draft, clock);
        if (p !== null) setDraft(formatTime(p, clock));
        commit(p);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(parseTime(draft, clock));
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const size = e.shiftKey ? 1 : STEP;
        step(e.key === "ArrowUp" ? size : -size);
      }}
    >
      {nudge ? (
        <span slot="end" className="sg-time-field-nudge">
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label={`${STEP} minutes earlier`}
            onClick={() => step(-STEP)}
          >
            −{STEP}
          </button>
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label={`${STEP} minutes later`}
            onClick={() => step(STEP)}
          >
            +{STEP}
          </button>
        </span>
      ) : null}
    </wa-input>
  );
}
