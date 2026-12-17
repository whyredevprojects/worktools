import { describe, expect, it } from "vitest";
import { formatTime, parseTime, shiftTime } from "../../src/shared/time-entry";

describe("parseTime", () => {
  it.each([
    ["9", "09:00"],
    ["09", "09:00"],
    ["17", "17:00"],
    ["0", "00:00"],
    ["930", "09:30"],
    ["0930", "09:30"],
    ["1745", "17:45"],
    ["9.30", "09:30"],
    ["9,30", "09:30"],
    ["9.30", "09:30"],
    ["9,30", "09:30"],
    ["9.30", "09:30"],
    ["9,30", "09:30"],
    ["17h", "17:00"],
    ["9.30", "09:30"],
    ["9,30", "09:30"],
    [" 17:45 ", "17:45"],
    ["23:59", "23:59"],
  ])("reads %j as %s on a 24-hour clock", (text, value) => {
    expect(parseTime(text)).toBe(value);
  });

  it.each([
    ["9am", "09:00"],
    ["9 AM", "09:00"],
    ["9a", "09:00"],
    ["5p", "17:00"],
    ["5:15pm", "17:15"],
    ["515p", "17:15"],
    ["5.15 p.m.", "17:15"],
    ["12am", "00:00"],
    ["12:30 am", "00:30"],
    ["12pm", "12:00"],
    ["12:30pm", "12:30"],
  ])("reads %j as %s with am/pm", (text, value) => {
    expect(parseTime(text)).toBe(value);
    expect(parseTime(text, "12")).toBe(value);
  });

  it("reads a bare 1–6 as afternoon on a 12-hour clock only", () => {
    expect(parseTime("5", "12")).toBe("17:00");
    expect(parseTime("530", "12")).toBe("17:30");
    expect(parseTime("1", "12")).toBe("13:00");
    expect(parseTime("7", "12")).toBe("07:00");
    expect(parseTime("12", "12")).toBe("12:00");
    expect(parseTime("17:45", "12")).toBe("17:45");
    expect(parseTime("5")).toBe("05:00");
  });

  it.each([
    "",
    "  ",
    "24",
    "25:00",
    "9:60",
    "960",
    "9:5",
    "13pm",
    "0am",
    "abc",
    "9:30:00",
    "12345",
  ])("refuses %j", (text) => {
    expect(parseTime(text)).toBeNull();
  });
});

describe("formatTime", () => {
  it("shows the wire value in the user's clock", () => {
    expect(formatTime("09:30", "24")).toBe("09:30");
    expect(formatTime("09:30", "12")).toBe("9:30 AM");
    expect(formatTime("00:05", "12")).toBe("12:05 AM");
    expect(formatTime("12:00", "12")).toBe("12:00 PM");
    expect(formatTime("17:45", "12")).toBe("5:45 PM");
    expect(formatTime("", "12")).toBe("");
  });

  it("round-trips through parseTime", () => {
    for (const v of ["00:00", "00:30", "09:05", "12:00", "12:59", "13:00", "23:59"]) {
      expect(parseTime(formatTime(v, "12"), "12")).toBe(v);
      expect(parseTime(formatTime(v, "24"), "24")).toBe(v);
    }
  });
});

describe("shiftTime", () => {
  it("steps by minutes, snapping to the step's grid", () => {
    expect(shiftTime("09:00", 5)).toBe("09:05");
    expect(shiftTime("09:03", 5)).toBe("09:05");
    expect(shiftTime("09:03", -5)).toBe("09:00");
    expect(shiftTime("09:00", -15)).toBe("08:45");
    expect(shiftTime("09:07", 15)).toBe("09:15");
    expect(shiftTime("09:07", 1)).toBe("09:08");
  });

  it("wraps round midnight", () => {
    expect(shiftTime("23:55", 5)).toBe("00:00");
    expect(shiftTime("00:00", -5)).toBe("23:55");
  });

  it("refuses what isn't a wire value", () => {
    expect(shiftTime("", 5)).toBeNull();
    expect(shiftTime("9:00", 5)).toBeNull();
  });
});
