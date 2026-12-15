import { readFileSync, readdirSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeImportClosure } from "../../lib/import-closure";
import { STORE_CATALOG } from "../../../lib/billing/store-catalog";

/**
 * Nobody runs the catalog sync by hand: a PR's `store-catalog` job (ci.yml)
 * plans it and `sync_store_catalog.yml` applies it on merge, then stages
 * subscriptions for App Review (`store:review-items -- --apply`) with the same
 * write key. Both start only when a changed file matches their path list. So
 * every file either command loads, and every file the sync reads, must be on
 * both lists, and the lists must be the same. A file missing from them is a change that merges green and never
 * reaches the stores. This suite runs in ci.yml's `test` job, on every PR.
 */
const ROOT = join(__dirname, "../../..");
const WORKFLOWS = join(ROOT, ".github/workflows");
const read = (file: string) => readFileSync(join(WORKFLOWS, file), "utf8");

/** The `- item` lines directly under the first line matching `heading`. */
function yamlListAfter(text: string, heading: RegExp): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) throw new Error(`no line matches ${heading}`);
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s*-\s+(.+?)\s*$/.exec(line);
    if (!m?.[1]) break;
    items.push(m[1].replace(/^["']|["']$/g, ""));
  }
  if (items.length === 0) throw new Error(`no list under ${heading}`);
  return items;
}

const prFilter = yamlListAfter(read("ci.yml"), /^\s+catalog:\s*\|?\s*$/);
const mergePaths = yamlListAfter(read("sync_store_catalog.yml"), /^\s+paths:\s*$/);

/** The commands the merge job's Apply step runs with the write key. */
const reviewItemsClosure = runtimeImportClosure(ROOT, "scripts/store-release/asc-review-items.ts");

/** What the sync and the review staging load (code), and what the sync reads (review screenshots). */
const inputs = [
  ...runtimeImportClosure(ROOT, "scripts/store-sync/index.ts"),
  ...reviewItemsClosure,
  ...STORE_CATALOG.products.flatMap((p) =>
    p.status !== "legacy" && p.reviewScreenshot ? [p.reviewScreenshot] : []
  ),
];

const uncovered = (patterns: string[]) =>
  inputs.filter((file) => !patterns.some((p) => matchesGlob(file, p)));

describe("store catalog CI triggers", () => {
  it("plans on a PR and applies on merge for the same files", () => {
    expect([...prFilter].sort()).toEqual([...mergePaths].sort());
  });

  it("follows the sync into the catalog, its ids, its copy and the brand", () => {
    // Guards the guard: an empty closure would make the checks below vacuous.
    expect(inputs).toEqual(
      expect.arrayContaining([
        "lib/billing/ids.ts",
        "lib/billing/store-catalog.ts",
        "lib/billing/store-catalog-schema.ts",
        "lib/billing/store-listing.ts",
        "lib/brand.ts",
      ])
    );
  });

  it("follows the review staging into its own files", () => {
    expect(reviewItemsClosure).toEqual(
      expect.arrayContaining([
        "scripts/store-release/asc-review-items.ts",
        "scripts/store-release/review-items.ts",
      ])
    );
  });

  it("triggers the PR plan for every file the sync loads or reads", () => {
    expect(uncovered(prFilter)).toEqual([]);
  });

  it("triggers the merge apply for every file the sync loads or reads", () => {
    expect(uncovered(mergePaths)).toEqual([]);
  });

  // A console skipped for want of a key would pass the job without being read.
  it("requires every console in every CI run of the sync", () => {
    const runs = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .flatMap((file) =>
        read(file)
          .split("\n")
          .filter((l) => /^\s*npm run (-s )?store:sync(:apply)?\b/.test(l))
          .map((line) => ({ file, line: line.trim() }))
      );
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(runs.filter((r) => !/--require all\b/.test(r.line))).toEqual([]);
  });

  // It cancels a rejected App Review submission: a person decides that, never CI.
  it("never cancels a review submission from a workflow", () => {
    const uses = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .filter((file) => read(file).includes("--replace-rejected"));
    expect(uses).toEqual([]);
  });
});

/**
 * The text that describes these workflows to a person: docs and the
 * workflows' own comments. A sentence there that still states an old
 * behaviour is a doc that lies, so the two claims this sync has outgrown fail
 * here rather than in a reader's head.
 */
const describingText = [
  ...readdirSync(join(ROOT, "docs"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => join("docs", f)),
  ...readdirSync(WORKFLOWS)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => join(".github/workflows", f)),
].map((file) => ({ file, text: readFileSync(join(ROOT, file), "utf8") }));

const linesMatching = (pattern: RegExp) =>
  describingText.flatMap(({ file, text }) =>
    text
      .split("\n")
      .map((line, i) => ({ at: `${file}:${i + 1}`, line }))
      .filter(({ line }) => pattern.test(line))
      .map(({ at }) => at)
  );

describe("docs describe the catalog CI as it runs", () => {
  it("call the drift check daily, as its cron is", () => {
    const cron = /cron:\s*"([^"]+)"/.exec(read("store_catalog_drift.yml"))?.[1];
    // Day-of-month, month and day-of-week all `*`: once a day. Changing the
    // cadence means changing this test and every doc that names it.
    expect(cron?.split(/\s+/).slice(2)).toEqual(["*", "*", "*"]);
    expect(
      linesMatching(/\bweek(ly|'s)\b[^.|\n]{0,40}\bdrift\b|\bdrift (check|run)s? (runs )?weekly\b/i)
    ).toEqual([]);
  });

  it("never say a CI run passes before its keys exist", () => {
    expect(
      linesMatching(/\b(passes|runs) cleanly before (its|the) [\w-]*\s?(secrets|keys)\b/i)
    ).toEqual([]);
  });
});
