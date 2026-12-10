/**
 * The coverage gate.
 *
 * Two checks, both read from Bun's lcov report:
 * - patch: the executable lines this branch added or rewrote are covered. This
 *   is the durable one: legacy code and e2e-only infrastructure no longer drag
 *   the number down, and untested new code still fails.
 * - global lines: a low net over the whole unit report.
 *
 * Bun has no diff-coverage flag, so the report is parsed here and compared with
 * `git diff` against the merge base. The e2e suites are not part of this run:
 * each boots its own application in its own process, and a file is only
 * counted by a run that imported it.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import {
  changedLines,
  globalCoverage,
  parseLcov,
  patchCoverage,
} from "./coverage-diff";

const MIN_PATCH = Number(process.env.COVERAGE_MIN_PATCH ?? 0.9);
const MIN_GLOBAL_LINES = Number(process.env.COVERAGE_MIN_LINES ?? 0.9);
const COVERAGE_DIR = ".coverage";
const BASE_REFS = ["origin/master", "master"];

/** Files the unit suite is not meant to own. */
const EXEMPT = [
  /^src\/generated\//,
  /\.d\.ts$/,
  /\.(spec|test|e2e\.test)\.ts$/,
  /^src\/main\.ts$/,
];

function isExempt(file: string): boolean {
  return EXEMPT.some((rule) => rule.test(file));
}

function git(args: string[]): string | null {
  const run = Bun.spawnSync(["git", ...args], {
    stdout: "pipe",
    stderr: "ignore",
  });
  return run.exitCode === 0 ? run.stdout.toString() : null;
}

function baseCommit(): string | null {
  for (const ref of BASE_REFS) {
    const base = git(["merge-base", ref, "HEAD"])?.trim();
    if (base) return base;
  }
  return null;
}

rmSync(COVERAGE_DIR, { recursive: true, force: true });

const suite = Bun.spawnSync(
  [
    "bun",
    "test",
    "src",
    "--path-ignore-patterns",
    "**/e2e/**",
    "--isolate",
    "--coverage",
    "--coverage-reporter=lcov",
    `--coverage-dir=${COVERAGE_DIR}`,
  ],
  { stdout: "inherit", stderr: "inherit" },
);

if (suite.exitCode !== 0) {
  // A failing suite is the test suite's own gate, not this one's.
  process.exit(suite.exitCode ?? 1);
}

const lcovPath = `${COVERAGE_DIR}/lcov.info`;
if (!existsSync(lcovPath)) {
  console.error(
    `\n✖ No lcov report at ${lcovPath} — the gate cannot tell where it stands.`,
  );
  process.exit(1);
}

const coverage = parseLcov(readFileSync(lcovPath, "utf8"));
const global = globalCoverage(coverage);
const globalPercent = global.total > 0 ? global.covered / global.total : 1;

const base = baseCommit();
const diff = base
  ? git(["diff", "--unified=0", base, "HEAD", "--", "src"])
  : null;
const patch =
  diff !== null
    ? patchCoverage(changedLines(diff), coverage, {
        isExempt,
        readSource: (file) => {
          try {
            return readFileSync(file, "utf8");
          } catch {
            return null;
          }
        },
      })
    : null;
const patchPercent = patch && patch.total > 0 ? patch.covered / patch.total : 1;

const line = (ok: boolean, label: string, measured: number, floor: number) =>
  `${ok ? "✔" : "✖"} ${label}: ${(measured * 100).toFixed(2)}% (floor ${(floor * 100).toFixed(0)}%)`;

console.log("");
if (!base) {
  console.log("(no merge base found: patch coverage skipped)");
} else if (patch && patch.total === 0) {
  console.log("✔ patch: no executable line changed");
} else if (patch) {
  console.log(
    line(patchPercent >= MIN_PATCH, "patch", patchPercent, MIN_PATCH),
  );
  for (const file of patch.files) {
    if (file.uncovered.length === 0) continue;
    console.log(`  ${file.file}: uncovered ${file.uncovered.join(", ")}`);
  }
}
console.log(
  line(
    globalPercent >= MIN_GLOBAL_LINES,
    "global lines",
    globalPercent,
    MIN_GLOBAL_LINES,
  ),
);

if (patchPercent < MIN_PATCH || globalPercent < MIN_GLOBAL_LINES) {
  console.error(
    "\n✖ Coverage fell below a floor. Cover the changed lines, or raise the floor\n" +
      "when the work is done: a floor that can only go up keeps the number honest.",
  );
  process.exit(1);
}
