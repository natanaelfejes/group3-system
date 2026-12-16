export async function runCases(cases, { skipDb = false, each } = {}) {
  const failed = [];
  for (const [name, fn, needsDb] of cases) {
    if (needsDb && skipDb) {
      console.log(`# skipped case: ${name}`);
      continue;
    }
    try {
      await each?.();
      await fn();
    } catch (e) {
      failed.push(`[${name}] ${e?.stack ?? e}`);
    }
  }
  if (failed.length) throw new Error(`${failed.length} of ${cases.length} cases failed:\n${failed.join('\n\n')}`);
}
