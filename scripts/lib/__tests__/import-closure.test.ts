import { describe, expect, it } from "vitest";
import { runtimeSpecifiers } from "../import-closure";

describe("runtimeSpecifiers", () => {
  it("follows imports and re-exports that carry a value", () => {
    const text = [
      `import { a } from "./a";`,
      `import b from "./b";`,
      `import * as c from "./c";`,
      `import "./side-effect";`,
      `import { type T, d } from "./d";`,
      `export { e } from "./e";`,
      `export * from "./f";`,
      `const g = await import("./g");`,
    ].join("\n");
    expect(runtimeSpecifiers("x.ts", text)).toEqual([
      "./a",
      "./b",
      "./c",
      "./side-effect",
      "./d",
      "./e",
      "./f",
      "./g",
    ]);
  });

  it("skips imports that are types only", () => {
    const text = [
      `import type { A } from "./a";`,
      `import { type B, type C } from "./b";`,
      `export type { D } from "./d";`,
      `export { type E } from "./e";`,
    ].join("\n");
    expect(runtimeSpecifiers("x.ts", text)).toEqual([]);
  });
});
