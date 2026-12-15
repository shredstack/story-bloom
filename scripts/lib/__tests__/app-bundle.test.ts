import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeImportClosure } from "../import-closure";

/**
 * The store catalog (lib/billing/store-catalog*.ts, store-listing.ts) is
 * tooling: it validates with `zod`, a devDependency. The Next app must never
 * load it at runtime, or a devDependency becomes part of the production
 * bundle. Type-only imports are fine (they carry nothing into the bundle).
 */
const ROOT = join(__dirname, "../../..");
const TOOLING_ONLY = /^lib\/billing\/store-(catalog|listing)/;

function appEntries(): string[] {
  const files = readdirSync(join(ROOT, "app"), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join("app", f).split("\\").join("/"));
  return [...files, "middleware.ts"];
}

describe("app bundle", () => {
  const closure = runtimeImportClosure(ROOT, appEntries());

  it("walks the app's own modules", () => {
    // Guards the guard: an empty or broken walk would pass the check below.
    expect(closure).toContain("lib/billing/access.ts");
  });

  it("never loads the store catalog at runtime", () => {
    expect(closure.filter((f) => TOOLING_ONLY.test(f))).toEqual([]);
  });
});
