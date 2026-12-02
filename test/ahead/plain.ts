// A plain module (no script class): it counts its evaluations, so the suite can tell that import() after
// evaluate_ahead gets the module evaluate_ahead evaluated.
const counted = globalThis as { plainEvaluations?: number };
counted.plainEvaluations = (counted.plainEvaluations ?? 0) + 1;
export const evaluations = counted.plainEvaluations;
