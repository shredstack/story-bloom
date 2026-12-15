/**
 * The repo files a script loads at runtime: its import closure, followed
 * through the tsconfig's path aliases, without `node_modules` and without
 * type-only imports (they carry no value into the running script). A CI path
 * filter has to cover all of these, or an edit to one of them changes what the
 * script does without triggering the job that runs it.
 */
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

function compilerOptions(root: string): ts.CompilerOptions {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(root, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    }
  );
  if (!parsed) throw new Error(`can't read ${join(root, "tsconfig.json")}`);
  return parsed.options;
}

/** `import type …`, `export type …`, or named bindings that are all `type`. */
function isTypeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    const clause = node.exportClause;
    return (
      !!clause &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((e) => e.isTypeOnly)
    );
  }
  const clause = node.importClause;
  if (!clause) return false; // `import "./side-effect"` runs
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  return (
    !!bindings &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((e) => e.isTypeOnly)
  );
}

/** Module specifiers a file loads at runtime, static and `import()`. */
export function runtimeSpecifiers(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !isTypeOnly(node)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Repo-relative paths (forward slashes), sorted, entries included. Several
 * entries share one walk: the union of their closures.
 */
export function runtimeImportClosure(root: string, entry: string | string[]): string[] {
  const options = compilerOptions(root);
  const seen = new Set<string>();
  const stack = (Array.isArray(entry) ? entry : [entry]).map((e) => join(root, e));
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    for (const specifier of runtimeSpecifiers(file, readFileSync(file, "utf8"))) {
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
      if (!resolved || resolved.isExternalLibraryImport) continue;
      if (resolved.resolvedFileName.includes("/node_modules/")) continue;
      if (resolved.extension === ts.Extension.Dts) continue;
      stack.push(resolved.resolvedFileName);
    }
  }
  return [...seen].map((f) => relative(root, f).split("\\").join("/")).sort();
}
