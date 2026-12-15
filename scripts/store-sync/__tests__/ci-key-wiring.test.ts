import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keyContentVariables } from "../credentials";

/**
 * How CI gets store keys. The write and release keys live in Google Secret
 * Manager and reach a job as files, so no workflow may pass them inline (on
 * GitHub Free any branch's workflow can read a GitHub secret). Docs that say
 * which variable CI passes must name one a workflow really sets.
 */
const ROOT = join(__dirname, "../../..");
const WORKFLOWS = join(ROOT, ".github/workflows");

const workflowText = readdirSync(WORKFLOWS)
  .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
  .map((f) => ({ file: f, text: readFileSync(join(WORKFLOWS, f), "utf8") }));

/** Workflows that set `name` as an env variable or read it as a GitHub secret. */
function workflowsSetting(name: string): string[] {
  const envKey = new RegExp(`^\\s+${name}:`, "m");
  const secret = new RegExp(`secrets\\.${name}\\b`);
  return workflowText
    .filter(({ text }) => envKey.test(text) || secret.test(text))
    .map((w) => w.file);
}

describe("CI store-key wiring", () => {
  it.each(["write", "release"] as const)(
    "never passes the %s key set inline from GitHub",
    (keys) => {
      for (const name of keyContentVariables(keys)) {
        expect({ name, workflows: workflowsSetting(name) }).toEqual({ name, workflows: [] });
      }
    }
  );

  // Caches on main are writable by the dependency steward's unreviewed `npm ci`,
  // so a job that can mint a Google identity must install from the registry.
  it("installs without the shared cache in every job that can sign in to Google", () => {
    const offenders: string[] = [];
    for (const { file, text } of workflowText) {
      const jobsAt = text.search(/^jobs:\s*$/m);
      if (jobsAt < 0) continue;
      const jobs = text
        .slice(jobsAt)
        .split(/^(?= {2}[A-Za-z_][\w-]*:\s*$)/m)
        .slice(1);
      for (const job of jobs) {
        if (!/^\s+id-token:\s*write\b/m.test(job)) continue;
        const installs = job.match(/uses:\s*\.\/\.github\/actions\/setup-deps\b/g)?.length ?? 0;
        const uncached = job.match(/^\s+cache:\s*["']false["']/gm)?.length ?? 0;
        if (installs > uncached) offenders.push(`${file}: ${job.trim().split(":")[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("names in .env.example only key variables CI really sets", () => {
    const example = readFileSync(join(ROOT, ".env.example"), "utf8");
    const claimed = [...example.matchAll(/CI passes [^()\n]*?\bas ([A-Z][A-Z0-9_]+)/g)].map(
      (m) => m[1] ?? ""
    );
    for (const name of claimed) {
      expect({ name, set: workflowsSetting(name).length > 0 }).toEqual({ name, set: true });
    }
  });
});
