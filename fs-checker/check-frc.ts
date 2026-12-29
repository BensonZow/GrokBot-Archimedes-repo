import path from "node:path";
import { Project } from "./frc/lsp/project.ts";
import { diagnostics } from "./frc/lsp/diagnostics.ts";
import { NodeFiles } from "./frc/util/node-files.ts";

const filePath = process.argv[2];
if (!filePath) {
  console.error("Usage: check-frc.ts <file.fs> [stdDir]");
  process.exit(2);
}

const resolvedFile = path.resolve(filePath);
const stdDir = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(path.dirname(new URL(import.meta.url).pathname), "std");

const files = new NodeFiles();
const dir = path.dirname(resolvedFile);
const project = new Project(files, dir, dir, path.join(dir, "fs-studios.json"), stdDir);

const items = project.snapshot(() => {
  const mod = project.module(resolvedFile);
  if (!mod) throw new Error(`Failed to load FeatureScript module: ${resolvedFile}`);

  const seen = new Set<string>();
  const out: { severity: string; code: string; line: number; col: number; message: string; source: string }[] = [];

  const push = (item: { severity: string; code: string; line: number; col: number; message: string; source: string }) => {
    const key = `${item.severity}|${item.line}|${item.col}|${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const d of diagnostics(mod.parsed)) {
    push({
      severity: d.severity === 1 ? "error" : "warning",
      code: d.code || "syntax",
      line: d.range.start.line + 1,
      col: d.range.start.character + 1,
      message: d.message,
      source: "frc-syntax",
    });
  }

  for (const p of project.check(mod)) {
    const [line, col] = mod.parsed.lineMap.position(p.start);
    push({
      severity: p.severity,
      code: p.code,
      line: line + 1,
      col: col + 1,
      message: p.message,
      source: "frc-check",
    });
  }

  return out;
});

process.stdout.write(JSON.stringify({ file: resolvedFile, items }) + "\n");
