/**
 * `npm run store:sync` arguments. Kept apart from `index.ts`, which loads
 * `.env.local` on import, so the parsing can be tested without the keys.
 */
import type { CatalogKeySet } from "./credentials";
import type { ConsoleKey } from "./model";

export const CONSOLE_KEYS: readonly ConsoleKey[] = ["apple", "google", "revenuecat"];

export interface Args {
  only: ConsoleKey | null;
  markdown: string | null;
  keys: CatalogKeySet;
  failOn: "drift" | "blockers";
  /**
   * Consoles that must be read. A missing credential for one of these is a
   * blocker, not a skip, so a CI run can't pass without comparing it. A
   * console the catalog turns off (Google with `googlePlay: false`) is never
   * read, so listing it here changes nothing (`consoleOff` in plan.ts).
   */
  require: ConsoleKey[];
  apply: boolean;
  yes: boolean;
  expect: string | null;
}

function flagValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value`);
  return value;
}

function consoleKey(value: string, flag: string): ConsoleKey {
  const key = CONSOLE_KEYS.find((c) => c === value);
  if (!key) throw new Error(`--${flag} takes ${CONSOLE_KEYS.join(", ")}; got "${value}"`);
  return key;
}

/** `all`, or a comma-separated list of consoles. */
export function parseRequire(value: string | undefined): ConsoleKey[] {
  if (value === undefined) return [];
  if (value === "all") return [...CONSOLE_KEYS];
  const keys = value.split(",").map((v) => consoleKey(v.trim(), "require"));
  return CONSOLE_KEYS.filter((c) => keys.includes(c));
}

export function parseArgs(argv: string[]): Args {
  const only = flagValue(argv, "only");
  const keys = flagValue(argv, "keys") ?? "write";
  if (keys !== "write" && keys !== "read") throw new Error("--keys must be write or read");
  const failOn = flagValue(argv, "fail-on") ?? "drift";
  if (failOn !== "drift" && failOn !== "blockers")
    throw new Error("--fail-on must be drift or blockers");
  return {
    only: only === undefined ? null : consoleKey(only, "only"),
    markdown: flagValue(argv, "markdown") ?? null,
    keys,
    failOn,
    require: parseRequire(flagValue(argv, "require")),
    apply: argv.includes("--apply"),
    yes: argv.includes("--yes"),
    expect: flagValue(argv, "expect") ?? null,
  };
}
