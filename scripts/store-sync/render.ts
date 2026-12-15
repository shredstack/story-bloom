/** The plan as terminal text and as the sticky PR comment. Plans hold no secrets. */
import { z } from "zod";
import type { Expectation } from "./apply";
import type { ConsoleKey, Plan, Step, StepStatus } from "./model";

export const COMMENT_MARKER = "<!-- store-catalog-plan -->";
/** The plan's change fingerprints ride in the PR comment, so the merge job can refuse surprises. */
const EXPECT_PREFIX = "<!-- store-catalog-expect:";

const expectationSchema = z.object({
  headSha: z.string().nullable(),
  consoles: z.array(z.enum(["apple", "google", "revenuecat"])),
  fingerprints: z.array(z.string()),
});

/** The expectation embedded in a PR comment (or a bare JSON file). */
export function readExpectation(text: string): Expectation {
  // The renderer writes it last; reading the last one means console text in the
  // plan above it can't pose as the expectation.
  const start = text.lastIndexOf(EXPECT_PREFIX);
  if (start === -1) return expectationSchema.parse(JSON.parse(text));
  const end = text.indexOf(" -->", start);
  const encoded = text.slice(start + EXPECT_PREFIX.length, end);
  return expectationSchema.parse(JSON.parse(Buffer.from(encoded, "base64").toString("utf8")));
}

const CONSOLES: { key: ConsoleKey; title: string }[] = [
  { key: "apple", title: "App Store Connect" },
  { key: "google", title: "Google Play" },
  { key: "revenuecat", title: "RevenueCat" },
];

const ORDER: StepStatus[] = ["blocker", "change", "manual", "info", "extra"];
const LABEL: Record<StepStatus, string> = {
  blocker: "BLOCKER",
  change: "change",
  manual: "manual",
  info: "info",
  extra: "extra",
};
const EMOJI: Record<StepStatus, string> = {
  blocker: "⛔",
  change: "✏️",
  manual: "🖐️",
  info: "ℹ️",
  extra: "➖",
};

function sorted(steps: Step[]): Step[] {
  return [...steps].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
}

function counts(steps: Step[]): string {
  return ORDER.map((s) => [s, steps.filter((x) => x.status === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${LABEL[s]}`)
    .join(", ");
}

export function renderText(plan: Plan): string {
  const lines: string[] = [];
  for (const { key, title } of CONSOLES) {
    const skipped = plan.skipped.find((s) => s.console === key);
    const steps = plan.steps.filter((s) => s.console === key);
    lines.push(
      `\n${title}${skipped ? ` — skipped: ${skipped.reason}` : steps.length ? ` (${counts(steps)})` : " — in sync"}`
    );
    for (const s of sorted(steps))
      lines.push(`  ${LABEL[s.status].padEnd(7)} ${s.target}: ${s.message}`);
  }
  return lines.join("\n");
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function renderMarkdown(plan: Plan, heading: string, expectation?: Expectation): string {
  const blockers = plan.steps.filter((s) => s.status === "blocker").length;
  const changes = plan.steps.filter((s) => s.status === "change").length;
  const lines = [
    COMMENT_MARKER,
    `## ${heading}`,
    "",
    blockers
      ? `**${blockers} blocker(s)** — this can't be applied until they're fixed.`
      : changes
        ? `**${changes} change(s)** will be applied on merge to \`main\`.`
        : "The consoles match the catalog. Nothing to apply.",
    "",
  ];
  for (const { key, title } of CONSOLES) {
    const skipped = plan.skipped.find((s) => s.console === key);
    const steps = plan.steps.filter((s) => s.console === key);
    lines.push(`### ${title}`);
    if (skipped) {
      lines.push(`_Skipped: ${skipped.reason}_`, "");
      continue;
    }
    if (!steps.length) {
      lines.push("In sync.", "");
      continue;
    }
    lines.push("| | Target | Step |", "| --- | --- | --- |");
    for (const s of sorted(steps))
      lines.push(`| ${EMOJI[s.status]} | \`${cell(s.target)}\` | ${cell(s.message)} |`);
    lines.push("");
  }
  lines.push(
    "<sub>Read-only plan from `npm run store:sync`. Nothing is ever deleted or deactivated.</sub>"
  );
  if (expectation) {
    lines.push(
      `${EXPECT_PREFIX}${Buffer.from(JSON.stringify(expectation)).toString("base64")} -->`
    );
  }
  return lines.join("\n");
}
