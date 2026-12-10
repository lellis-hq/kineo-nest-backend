/**
 * The pure half of the coverage gate: read Bun's lcov, read a git diff, and
 * say how much of the changed code the tests actually reached.
 */

/** file → line → hit count, as Bun's lcov reports it. */
export type Coverage = Map<string, Map<number, number>>;

/** file → the lines the diff added or rewrote. */
export type ChangedLines = Map<string, Set<number>>;

/** The path lcov names, as the repository names it. */
export function repoPath(file: string, cwd = process.cwd()): string {
  const normalized = file.replaceAll("\\", "/");
  const root = `${cwd.replaceAll("\\", "/")}/`;
  const relative = normalized.startsWith(root)
    ? normalized.slice(root.length)
    : normalized.replace(/^\.\//, "");
  return relative;
}

export function parseLcov(text: string, cwd = process.cwd()): Coverage {
  const coverage: Coverage = new Map();

  let current: Map<number, number> | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = new Map();
      coverage.set(repoPath(line.slice(3), cwd), current);
      continue;
    }
    if (line === "end_of_record") {
      current = null;
      continue;
    }
    if (!current || !line.startsWith("DA:")) continue;

    const [lineNumber, hits] = line.slice(3).split(",");
    const number = Number(lineNumber);
    if (!Number.isInteger(number)) continue;
    current.set(number, (current.get(number) ?? 0) + (Number(hits) || 0));
  }

  return coverage;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function changedLines(diff: string): ChangedLines {
  const changed: ChangedLines = new Map();

  let file: string | null = null;
  let nextLine = 0;

  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const name = line.slice(4).trim();
      file = name === "/dev/null" ? null : name.replace(/^b\//, "");
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      nextLine = Number(hunk[1]);
      continue;
    }
    if (file === null) continue;

    if (line.startsWith("+")) {
      const lines = changed.get(file) ?? new Set<number>();
      lines.add(nextLine);
      changed.set(file, lines);
      nextLine += 1;
    } else if (line.startsWith(" ")) {
      nextLine += 1;
    }
  }

  return changed;
}

export interface PatchReport {
  total: number;
  covered: number;
  files: Array<{
    file: string;
    total: number;
    covered: number;
    uncovered: number[];
  }>;
}

/**
 * How much of the changed, executable code is covered.
 *
 * A changed line counts only when it is executable: lcov lists it, or, for a
 * file no test imported, it looks like code rather than a blank or a comment.
 */
export function patchCoverage(
  changed: ChangedLines,
  coverage: Coverage,
  options: {
    isExempt: (file: string) => boolean;
    readSource: (file: string) => string | null;
  },
): PatchReport {
  const report: PatchReport = { total: 0, covered: 0, files: [] };

  for (const [file, lines] of changed) {
    if (options.isExempt(file)) continue;

    const hits = coverage.get(file);
    const source = hits ? null : options.readSource(file);
    const uncovered: number[] = [];
    let total = 0;
    let covered = 0;

    for (const line of [...lines].sort((a, b) => a - b)) {
      if (hits) {
        const count = hits.get(line);
        if (count === undefined) continue;
        total += 1;
        if (count > 0) covered += 1;
        else uncovered.push(line);
        continue;
      }

      const text = source?.split("\n")[line - 1]?.trim() ?? "";
      const executable =
        text.length > 0 &&
        !text.startsWith("//") &&
        !text.startsWith("/*") &&
        !text.startsWith("*") &&
        !text.startsWith("*/");
      if (!executable) continue;
      total += 1;
      uncovered.push(line);
    }

    report.total += total;
    report.covered += covered;
    if (total > 0) {
      report.files.push({ file, total, covered, uncovered });
    }
  }

  return report;
}

/** Line coverage over the whole report. */
export function globalCoverage(coverage: Coverage): {
  total: number;
  covered: number;
} {
  let total = 0;
  let covered = 0;
  for (const lines of coverage.values()) {
    for (const hits of lines.values()) {
      total += 1;
      if (hits > 0) covered += 1;
    }
  }
  return { total, covered };
}
