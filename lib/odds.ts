// Launch odds, fitted rather than assumed: a logistic regression on every protocol the snapshot tracks, where the
// label is "its record carries a token". The base rate is 55%, so a model is only worth using if it beats that
// out of sample — which the five-fold AUC this file returns says plainly.
//
//   logit P(token) = b0 + b1·(ln tvl − mean) + b2·(ln age − mean) + b3·(chains − mean)
//                      + b4·((ln tvl)² − mean) + b5·(age unrecorded) + offset(category)
//
// Fitted by Newton's method with a small L2 penalty (so a category with two records cannot run away), and every
// number the page quotes comes from a fold the model did not see.

export interface OddsSample {
  slug: string;
  category: string | null;
  tvl: number;
  age_days: number | null;
  chains: number;
  has_token: boolean;
}

export interface OddsFit {
  beta: number[];
  means: number[];
  offsets: Map<string, number>;
  iterations: number;
  lambda: number;
}

export interface OddsValidation {
  folds: number;
  n: number;
  auc: number;
  auc_base_rate: number;
  accuracy: number;
  brier: number;
  base_rate: number;
}

const LN = Math.log;
const AGE_UNKNOWN = 400;

/** The five columns a protocol contributes; chains is scaled down so it sits on the same footing as the logs,
 * and the unrecorded-age flag carries what the 400-day placeholder would otherwise hide. */
function columns(sample: OddsSample): number[] {
  const lnTvl = LN(Math.max(sample.tvl, 1));
  return [
    lnTvl,
    LN(Math.max(sample.age_days ?? AGE_UNKNOWN, 30)),
    Math.min(sample.chains, 30) / 5,
    (lnTvl * lnTvl) / 100,
    sample.age_days === null || sample.age_days === undefined ? 1 : 0
  ];
}

function meansOf(rows: OddsSample[]): number[] {
  const acc = new Array(rows.length > 0 ? columns(rows[0]!).length : 5).fill(0);
  for (const row of rows) {
    const c = columns(row);
    for (let i = 0; i < acc.length; i += 1) acc[i] += c[i]!;
  }
  return acc.map((v) => v / Math.max(rows.length, 1));
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

/** Newton-Raphson on the penalised log-likelihood: seven parameters, so the Hessian is at most 7x7. */
function solve(matrix: number[][], vector: number[]): number[] | null {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]!]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    if (Math.abs(a[pivot]![col]!) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const p = a[col]![col]!;
    for (let c = col; c <= n; c += 1) a[col]![c] = a[col]![c]! / p;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = a[r]![col]!;
      if (f === 0) continue;
      for (let c = col; c <= n; c += 1) a[r]![c] = a[r]![c]! - f * a[col]![c]!;
    }
  }
  return a.map((row) => row[n]!);
}

function design(sample: OddsSample, means: number[], offsets: Map<string, number>): number[] {
  const c = columns(sample).map((v, i) => v - means[i]!);
  return [1, ...c, offsets.get(sample.category ?? '(uncategorised)') ?? 0];
}

export function fitOdds(rows: OddsSample[], lambda = 1): OddsFit {
  const means = meansOf(rows);
  // Category enters as a fixed offset (its mean label rate, shrunk), not as free coefficients: 31 categories on
  // 758 rows would otherwise fit noise.
  const base = rows.filter((r) => r.has_token).length / Math.max(rows.length, 1);
  const byCategory = new Map<string, { yes: number; n: number }>();
  for (const row of rows) {
    const key = row.category ?? '(uncategorised)';
    const entry = byCategory.get(key) ?? { yes: 0, n: 0 };
    entry.n += 1;
    if (row.has_token) entry.yes += 1;
    byCategory.set(key, entry);
  }
  const offsets = new Map<string, number>();
  const shrink = 20;
  for (const [key, entry] of byCategory) {
    const rate = (entry.yes + shrink * base) / (entry.n + shrink);
    offsets.set(key, Math.log(rate / (1 - rate)) - Math.log(base / (1 - base)));
  }

  let beta = [Math.log(base / (1 - base)), 0, 0, 0, 0, 0, 1];
  const size = beta.length;
  for (let it = 0; it < 25; it += 1) {
    const grad = new Array(size).fill(0);
    const hess: number[][] = Array.from({ length: size }, () => new Array(size).fill(0));
    for (const row of rows) {
      const x = design(row, means, offsets);
      const p = sigmoid(x.reduce((s, v, i) => s + v * beta[i]!, 0));
      const y = row.has_token ? 1 : 0;
      for (let i = 0; i < size; i += 1) {
        grad[i] += (y - p) * x[i]!;
        for (let j = 0; j < size; j += 1) hess[i]![j] -= p * (1 - p) * x[i]! * x[j]!;
      }
    }
    for (let i = 1; i < size; i += 1) {
      grad[i] -= lambda * beta[i]!;
      hess[i]![i] -= lambda;
    }
    // Newton's step solves H·d = -grad with H negative-definite; flip the sign for the solver.
    const step = solve(hess.map((r) => r.map((v) => -v)), grad);
    if (step === null) break;
    beta = beta.map((v, i) => v + step[i]!);
  }
  return { beta, means, offsets, iterations: 25, lambda };
}

export function predictOdds(fit: OddsFit, sample: Omit<OddsSample, 'has_token' | 'slug'>): number {
  const x = design({ ...sample, slug: '', has_token: false }, fit.means, fit.offsets);
  return Math.min(0.97, Math.max(0.02, sigmoid(x.reduce((s, v, i) => s + v * fit.beta[i]!, 0))));
}

function auc(scored: { y: number; p: number }[]): number {
  let wins = 0;
  let pairs = 0;
  for (let i = 0; i < scored.length; i += 1) {
    for (let j = i + 1; j < scored.length; j += 1) {
      if (scored[i]!.y === scored[j]!.y) continue;
      pairs += 1;
      const positive = scored[i]!.y === 1 ? scored[i]! : scored[j]!;
      const negative = scored[i]!.y === 1 ? scored[j]! : scored[i]!;
      if (positive.p > negative.p) wins += 1;
      else if (positive.p === negative.p) wins += 0.5;
    }
  }
  return pairs === 0 ? 0.5 : wins / pairs;
}

/** Five-fold cross-validation: the model is fitted on four folds and scored on the fifth, every fold once. */
export function validateOdds(rows: OddsSample[], folds = 5, lambda = 1): OddsValidation {
  const ordered = [...rows].sort((a, b) => LN(a.tvl) - LN(b.tvl));
  const scored: { y: number; p: number }[] = [];
  const baseScored: { y: number; p: number }[] = [];
  let correct = 0;
  for (let k = 0; k < folds; k += 1) {
    const holdout: OddsSample[] = [];
    const train: OddsSample[] = [];
    ordered.forEach((row, i) => (i % folds === k ? holdout : train).push(row));
    const fit = fitOdds(train, lambda);
    const trainRate = train.filter((r) => r.has_token).length / Math.max(train.length, 1);
    for (const row of holdout) {
      const p = predictOdds(fit, row);
      scored.push({ y: row.has_token ? 1 : 0, p });
      baseScored.push({ y: row.has_token ? 1 : 0, p: trainRate });
      if ((p >= 0.5) === row.has_token) correct += 1;
    }
  }
  return {
    folds,
    n: rows.length,
    auc: auc(scored),
    auc_base_rate: auc(baseScored),
    accuracy: correct / Math.max(scored.length, 1),
    brier: scored.reduce((s, v) => s + (v.p - v.y) ** 2, 0) / Math.max(scored.length, 1),
    base_rate: rows.filter((r) => r.has_token).length / Math.max(rows.length, 1)
  };
}
