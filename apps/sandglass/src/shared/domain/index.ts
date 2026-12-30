/**
 * The Sandglass domain core: pure, shared by the Worker and the browser,
 * and unit-tested in test/unit/domain-*.test.ts. Feature code imports from
 * "src/shared/domain" (this barrel) and never re-implements the arithmetic.
 */

export * from "./allowance";
export * from "./balance";
export * from "./day";
export * from "./edit";
export * from "./format";
export * from "./override";
export * from "./payperiod";
export * from "./review";
export * from "./settings";
export * from "./snapshot";
export * from "./tags";
export * from "./time";
export * from "./timesheet";
export * from "./types";
export * from "./validate";
export * from "./workday";
