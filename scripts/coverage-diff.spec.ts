import { describe, expect, test } from "bun:test";
import {
  changedLines,
  globalCoverage,
  parseLcov,
  patchCoverage,
  repoPath,
} from "./coverage-diff";

const CWD = "/repo";

const LCOV = [
  "SF:/repo/src/a.ts",
  "DA:1,1",
  "DA:2,0",
  "DA:3,2",
  "end_of_record",
  "SF:/repo/src/b.ts",
  "DA:10,0",
  "end_of_record",
].join("\n");

describe("repoPath", () => {
  test("strips the working directory", () => {
    expect(repoPath("/repo/src/a.ts", CWD)).toBe("src/a.ts");
    expect(repoPath("./src/a.ts", CWD)).toBe("src/a.ts");
  });
});

describe("parseLcov", () => {
  test("reads each file's line hits", () => {
    const coverage = parseLcov(LCOV, CWD);

    expect([...coverage.keys()]).toEqual(["src/a.ts", "src/b.ts"]);
    expect(coverage.get("src/a.ts")?.get(2)).toBe(0);
    expect(coverage.get("src/a.ts")?.get(3)).toBe(2);
  });

  test("ignores lines outside a record", () => {
    expect(parseLcov("DA:1,1\n", CWD).size).toBe(0);
  });
});

describe("changedLines", () => {
  test("collects the added lines, at their new numbers", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,4 @@",
      " context",
      "-removed",
      "+added one",
      "+added two",
      " tail",
    ].join("\n");

    expect([...(changedLines(diff).get("src/a.ts") ?? [])]).toEqual([11, 12]);
  });

  test("skips a deleted file", () => {
    const diff = [
      "diff --git a/src/gone.ts b/src/gone.ts",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-gone",
    ].join("\n");

    expect(changedLines(diff).size).toBe(0);
  });
});

describe("patchCoverage", () => {
  const changed = new Map([
    ["src/a.ts", new Set([1, 2, 3])],
    ["src/b.ts", new Set([10])],
    ["src/new.ts", new Set([1, 2, 3])],
  ]);
  const sources: Record<string, string> = {
    "src/new.ts": "// a comment\nconst x = 1;\n",
  };

  test("counts the executable changed lines, per file", () => {
    const report = patchCoverage(changed, parseLcov(LCOV, CWD), {
      isExempt: () => false,
      readSource: (file) => sources[file] ?? null,
    });

    expect(report.total).toBe(5);
    expect(report.covered).toBe(2);

    const a = report.files.find((entry) => entry.file === "src/a.ts");
    expect(a?.covered).toBe(2);
    expect(a?.uncovered).toEqual([2]);

    const fresh = report.files.find((entry) => entry.file === "src/new.ts");
    expect(fresh?.total).toBe(1);
    expect(fresh?.uncovered).toEqual([2]);
  });

  test("skips the exempt files", () => {
    const report = patchCoverage(changed, parseLcov(LCOV, CWD), {
      isExempt: (file) => file === "src/b.ts",
      readSource: () => null,
    });

    expect(report.files.map((entry) => entry.file)).not.toContain("src/b.ts");
  });
});

describe("globalCoverage", () => {
  test("sums the executable lines", () => {
    expect(globalCoverage(parseLcov(LCOV, CWD))).toEqual({
      total: 4,
      covered: 2,
    });
  });
});
