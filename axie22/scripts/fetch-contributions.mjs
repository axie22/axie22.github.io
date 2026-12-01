#!/usr/bin/env node
/**
 * Writes public/github-contributions.json for the GitHub Activity graph.
 *
 * Runs in the deploy workflow before `next build`. Uses GitHub's GraphQL API with a personal token
 * (GH_CONTRIB_TOKEN, classic PAT with the `read:user` scope) so private-repo contributions are counted,
 * matching the calendar on github.com/<user>.
 *
 * Never publishes a worse graph than the live one: if the token is missing, the API fails, or the result
 * looks broken (all zeros), it falls back to the copy currently deployed on the site. If that's unavailable
 * too, it writes nothing and the site shows its image fallback.
 *
 * No dependencies: Node 20+ (global fetch).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const QUERY = `query($login: String!) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

/** GraphQL response -> { total, contributions: [{ date, count }] } sorted by date. Throws on a bad shape. */
export function fromGraphQL(json) {
  if (json?.errors?.length) throw new Error(`GraphQL errors: ${json.errors.map((e) => e.message).join("; ")}`);
  const cal = json?.data?.user?.contributionsCollection?.contributionCalendar;
  if (!cal || !Array.isArray(cal.weeks)) throw new Error("Unexpected GraphQL response shape");
  const contributions = cal.weeks
    .flatMap((w) => w.contributionDays ?? [])
    .map((d) => ({ date: d.date, count: d.contributionCount }))
    .filter((d) => typeof d.date === "string" && Number.isFinite(d.count))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (contributions.length === 0) throw new Error("Calendar has no days");
  return { total: cal.totalContributions, contributions };
}

/** A year of all-zero days almost always means a broken fetch, not a quiet year. */
export function looksBroken(data) {
  return !data || !Array.isArray(data.contributions) || data.contributions.length === 0 ||
    data.contributions.every((d) => d.count === 0);
}

export function toFile(data, source, now = new Date()) {
  return { generatedAt: now.toISOString(), source, total: data.total, contributions: data.contributions };
}

async function fetchFromGitHub(login, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "anxie.dev-build" },
    body: JSON.stringify({ query: QUERY, variables: { login } }),
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  return fromGraphQL(await res.json());
}

async function fetchDeployedCopy(siteUrl) {
  const res = await fetch(`${siteUrl.replace(/\/$/, "")}/github-contributions.json`, { cache: "no-store" });
  if (!res.ok) throw new Error(`deployed copy HTTP ${res.status}`);
  const json = await res.json();
  if (looksBroken(json)) throw new Error("deployed copy looks broken");
  return json; // keep its original generatedAt so the site shows how old it really is
}

async function main() {
  const login = process.env.GH_CONTRIB_LOGIN || "axie22";
  const token = process.env.GH_CONTRIB_TOKEN;
  const siteUrl = process.env.SITE_URL || "https://anxie.dev";
  const out = resolve(dirname(fileURLToPath(import.meta.url)), "../public/github-contributions.json");

  let file = null;
  if (token) {
    try {
      const data = await fetchFromGitHub(login, token);
      if (looksBroken(data)) throw new Error("API returned all zeros");
      file = toFile(data, "github-graphql");
      console.log(`contributions: ${data.total} in the last year, ${data.contributions.length} days, last day ${data.contributions.at(-1).date}`);
    } catch (err) {
      console.warn(`::warning::Could not fetch contributions from GitHub: ${err.message}`);
    }
  } else {
    console.warn("::warning::GH_CONTRIB_TOKEN is not set; falling back to the deployed copy.");
  }

  if (!file) {
    try {
      file = await fetchDeployedCopy(siteUrl);
      console.log(`contributions: reusing deployed copy generated at ${file.generatedAt}`);
    } catch (err) {
      console.warn(`::warning::No deployed copy to fall back to (${err.message}); the site will show its image fallback.`);
      return; // write nothing; never fail the deploy over the activity graph
    }
  }

  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(file) + "\n");
  console.log(`wrote ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.warn(`::warning::fetch-contributions crashed: ${err.message}`);
    process.exitCode = 0; // the graph is optional; don't block the deploy
  });
}
