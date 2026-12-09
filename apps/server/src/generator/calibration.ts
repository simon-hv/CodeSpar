import path from 'node:path';
import type { Calibration } from '@mock-coding/shared';
import { designIssues, type ProblemDesign } from './design.js';
import type { FileMap } from './fileBlocks.js';

/** SPEC §3 targets: ≈ 10–25 files, ≈ 500–1500 LOC. */
export const FILES_RANGE = [10, 25] as const;
export const LOC_RANGE = [500, 1500] as const;

const IGNORED = new Set(['.gitignore', 'package-lock.json']);

/** Counts workspace files and non-blank source/test lines. */
export function calibrate(
  workspace: FileMap,
  codeExtensions: string[],
  design: ProblemDesign,
): Calibration {
  let files = 0;
  let loc = 0;
  for (const [rel, content] of workspace) {
    if (IGNORED.has(path.posix.basename(rel))) continue;
    files++;
    if (codeExtensions.includes(path.posix.extname(rel))) {
      loc += content.split('\n').filter((l) => l.trim() !== '').length;
    }
  }
  const issues = designIssues(design);
  return {
    files,
    loc,
    filesInRange: files >= FILES_RANGE[0] && files <= FILES_RANGE[1],
    locInRange: loc >= LOC_RANGE[0] && loc <= LOC_RANGE[1],
    bugsOk: !issues.some((i) => i.includes('bug')),
    featureOk: !issues.some((i) => i.includes('feature')),
  };
}

/** Text fed back to the model when the size is way off target (repair rounds). */
export function calibrationAdvice(c: Calibration): string[] {
  const out: string[] = [];
  if (!c.filesInRange) out.push(`workspace has ${c.files} files; target ${FILES_RANGE.join('–')}`);
  if (!c.locInRange)
    out.push(`workspace has ${c.loc} lines of code; target ${LOC_RANGE.join('–')}`);
  return out;
}
