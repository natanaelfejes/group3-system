// Runs the cases of one table test. Every case runs, a failure names its case, and all failures are reported together.
// A case is [name, fn] or [name, fn, needsDb]; needsDb cases are skipped when skipDb is set.
export async function runCases(cases, { skipDb = false, each } = {}) {
  const failed = [];
  for (const [name, fn, needsDb] of cases) {
    if (needsDb && skipDb) continue;
    try {
      await each?.();
      await fn();
    } catch (e) {
      failed.push(`[${name}] ${e?.stack ?? e}`);
    }
  }
  if (failed.length) throw new Error(`${failed.length} of ${cases.length} cases failed:\n${failed.join('\n\n')}`);
}
