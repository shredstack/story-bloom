/** Argument and exit handling shared by the store-release commands. */
import { appendFileSync } from "node:fs";
import { describeError } from "../store-sync/http";

/** `--name value`, or undefined when absent. A flag with no value is an error. */
export function flagValue(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value`);
  return value;
}

/** A line in the GitHub Actions run summary, when there is one. */
export function summary(line: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${line}\n`);
}

/** Step outputs for later jobs, when running in GitHub Actions. */
export function setOutputs(outputs: Record<string, string>): void {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  appendFileSync(
    file,
    Object.entries(outputs)
      .map(([k, v]) => `${k}=${v}\n`)
      .join("")
  );
}

/** Run a command's main; print one readable line and exit 1 on failure. */
export function run(main: () => Promise<void>): void {
  main().catch((err: unknown) => {
    const message = describeError(err);
    console.error(`✗ ${message}`);
    summary(`**Failed:** ${message}`);
    process.exit(1);
  });
}
