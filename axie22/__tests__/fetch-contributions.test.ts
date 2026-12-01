import { describe, expect, it } from "vitest";
import { fromGraphQL, looksBroken, toFile } from "../scripts/fetch-contributions.mjs";
import { parseContributions, parseGeneratedAt } from "@/lib/github-contributions";

const gql = (days: [string, number][]) => ({
  data: { user: { contributionsCollection: { contributionCalendar: {
    totalContributions: days.reduce((s, [, c]) => s + c, 0),
    weeks: [{ contributionDays: days.map(([date, contributionCount]) => ({ date, contributionCount })) }],
  } } } },
});

describe("fetch-contributions script", () => {
  it("flattens the calendar, sorted by date", () => {
    const out = fromGraphQL(gql([["2026-11-30", 23], ["2026-11-29", 44], ["2026-12-01", 7]]));
    expect(out.total).toBe(74);
    expect(out.contributions).toEqual([
      { date: "2026-11-29", count: 44 }, { date: "2026-11-30", count: 23 }, { date: "2026-12-01", count: 7 }]);
  });

  it("throws on GraphQL errors or a bad shape", () => {
    expect(() => fromGraphQL({ errors: [{ message: "Bad credentials" }] })).toThrow(/Bad credentials/);
    expect(() => fromGraphQL({ data: { user: null } })).toThrow();
    expect(() => fromGraphQL(gql([]))).toThrow();
  });

  it("treats an all-zero year as broken", () => {
    expect(looksBroken({ contributions: [{ date: "2026-12-01", count: 0 }] })).toBe(true);
    expect(looksBroken({ contributions: [{ date: "2026-12-01", count: 7 }] })).toBe(false);
    expect(looksBroken(null)).toBe(true);
  });

  it("writes a file the site can read back", () => {
    const file = toFile(fromGraphQL(gql([["2026-12-01", 7]])), "github-graphql", new Date("2026-12-01T19:00:00Z"));
    const roundTrip = JSON.parse(JSON.stringify(file));
    expect(parseContributions(roundTrip)).toEqual([{ date: "2026-12-01", count: 7 }]);
    expect(parseGeneratedAt(roundTrip)).toBe("2026-12-01T19:00:00.000Z");
  });
});

describe("site-side parsing", () => {
  it("rejects all-zero data (the old third-party API's failure mode) so the fallback shows", () => {
    expect(parseContributions({ contributions: [{ date: "2026-11-30", count: 0 }, { date: "2026-12-01", count: 0 }] })).toBeNull();
  });
  it("ignores a missing or invalid generatedAt", () => {
    expect(parseGeneratedAt({})).toBeNull();
    expect(parseGeneratedAt({ generatedAt: "nope" })).toBeNull();
  });
});
