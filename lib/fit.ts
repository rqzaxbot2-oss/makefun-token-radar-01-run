// Fitting the value curve: instead of pricing a sector with one flat multiple, fit how market cap per dollar
// of TVL falls as a protocol gets bigger, and let age and chain breadth move it a little. Then score the whole
// thing out of sample, so the page can quote what the curve actually explains rather than assert that it is right.
//
//   ln(ratio) = a + b·(ln tvl − mean ln tvl) + c·(ln age − mean ln age) + d·(ln chains − mean ln chains) + offset(cat)
//
// The fit is Huber's: a row whose residual is inside delta keeps full weight, a row outside is down-weighted to
// delta/|r|, so the handful of records that are a sub-product carrying a parent's market cap cannot bend the line.
// Category offsets are the mean residual of the category, shrunk toward zero by n/(n+4), because a category with
// one live protocol has no business moving the price of everything else in it.

export interface Sample {
  slug: string;
  name: string;
  category: string | null;
  tvl: number;
  ratio: number;
  age_days: number | null;
  chains: number;
}

export interface Fit {
  beta: number[];
  mean: number[];
  offsets: Map<string, number>;
  delta: number;
  iterations: number;
  features: number;
}

export interface FitOptions {
  delta: number;
  iterations: number;
  /** Which columns the fit uses: 1 = TVL only, 2 = TVL and age, 3 = TVL, age and chains. */
  features: number;
}

const LN = Math.log;
const AGE_FLOOR = 30;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The raw columns of one row, before centring: TVL, age and chains, each on a log scale. */
function columns(row: { tvl: number; age_days: number | null; chains: number }, features: number): number[] {
  const out = [LN(Math.max(row.tvl, 1))];
  if (features >= 2) out.push(LN(Math.max(row.age_days ?? 365, AGE_FLOOR)));
  if (features >= 3) out.push(LN(Math.max(row.chains, 1)) + 1);
  return out;
}

function means(rows: Sample[], features: number): number[] {
  const acc = new Array(features).fill(0);
  for (const row of rows) {
    const c = columns(row, features);
    for (let i = 0; i < features; i += 1) acc[i] += c[i]!;
  }
  return acc.map((v) => v / Math.max(rows.length, 1));
}

/** Gaussian elimination for a small dense system; returns the solution or null when it is singular. */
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
      const factor = a[r]![col]!;
      if (factor === 0) continue;
      for (let c = col; c <= n; c += 1) a[r]![c] = a[r]![c]! - factor * a[col]![c]!;
    }
  }
  return a.map((row) => row[n]!);
}

/** Weighted least squares for the centred design, returning the coefficients of the centred columns. */
function weightedFit(rows: Sample[], ys: number[], ws: number[], mean: number[], features: number): number[] {
  const size = features + 1;
  const xtx: number[][] = Array.from({ length: size }, () => new Array(size).fill(0));
  const xty: number[] = new Array(size).fill(0);
  rows.forEach((row, i) => {
    const c = columns(row, features).map((v, k) => v - mean[k]!);
    const design = [1, ...c];
    const w = ws[i]!;
    for (let r = 0; r < size; r += 1) {
      xty[r] += w * design[r]! * ys[i]!;
      for (let k = 0; k < size; k += 1) xtx[r]![k] += w * design[r]! * design[k]!;
    }
  });
  // A hair of ridge: a fold whose design is near-singular (one chain everywhere, one age everywhere) would
  // otherwise divide by a pivot close to zero and hand back infinities.
  for (let r = 0; r < size; r += 1) xtx[r]![r] += 1e-6;
  const solved = solve(xtx, xty);
  if (solved === null || solved.some((v) => !Number.isFinite(v))) return [median(ys), ...new Array(features).fill(0)];
  return solved;
}

/** Category offsets: each category's mean residual, shrunk toward zero so one sample cannot set a sector. */
function offsetsFor(rows: Sample[], residuals: number[]): Map<string, number> {
  const byCategory = new Map<string, number[]>();
  rows.forEach((row, i) => {
    const key = row.category ?? '(uncategorised)';
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [residuals[i]!]);
    else list.push(residuals[i]!);
  });
  const offsets = new Map<string, number>();
  const shrink = 4;
  for (const [key, list] of byCategory) {
    const mean = list.reduce((s, v) => s + v, 0) / list.length;
    offsets.set(key, (list.length * mean) / (list.length + shrink));
  }
  return offsets;
}

export function fitCurve(rows: Sample[], options: FitOptions): Fit {
  const mean = means(rows, options.features);
  const ys = rows.map((r) => LN(r.ratio));
  let ws = rows.map(() => 1);
  let beta = new Array(options.features + 1).fill(0);
  for (let it = 0; it < options.iterations; it += 1) {
    beta = weightedFit(rows, ys, ws, mean, options.features);
    ws = rows.map((row, i) => {
      const c = columns(row, options.features).map((v, k) => v - mean[k]!);
      let predicted = beta[0]!;
      for (let k = 0; k < options.features; k += 1) predicted += beta[k + 1]! * c[k]!;
      const r = Math.abs(ys[i]! - predicted);
      return r <= options.delta ? 1 : options.delta / r;
    });
  }
  const residuals = rows.map((row, i) => {
    const c = columns(row, options.features).map((v, k) => v - mean[k]!);
    let predicted = beta[0]!;
    for (let k = 0; k < options.features; k += 1) predicted += beta[k + 1]! * c[k]!;
    return ys[i]! - predicted;
  });
  return { beta, mean, offsets: offsetsFor(rows, residuals), delta: options.delta, iterations: options.iterations, features: options.features };
}

/** The log ratio a fit predicts for one protocol. */
export function predictLogRatio(fit: Fit, row: { tvl: number; age_days: number | null; chains: number; category: string | null }): number {
  const c = columns(row, fit.features).map((v, k) => v - fit.mean[k]!);
  let predicted = fit.beta[0]!;
  for (let k = 0; k < fit.features; k += 1) predicted += fit.beta[k + 1]! * c[k]!;
  return predicted + (fit.offsets.get(row.category ?? '(uncategorised)') ?? 0);
}

export function predictRatio(fit: Fit, row: { tvl: number; age_days: number | null; chains: number; category: string | null }): number {
  return Math.exp(predictLogRatio(fit, row));
}

export interface Validation {
  features: number;
  folds: number;
  n: number;
  curve_mae: number;
  curve_median_error_pct: number;
  flat_mae: number;
  flat_median_error_pct: number;
  auc: number;
  r2: number;
  coefficients: number[];
  delta: number;
  iterations: number;
}

/**
 * Five-fold cross-validation over the live protocols: the curve and the flat median are each fitted on four
 * folds and scored on the fifth, and the AUC asks how well the curve's ranking separates the protocols whose
 * ratio is above the market median from the ones below it.
 */
export function crossValidate(rows: Sample[], folds: number, options: FitOptions): Validation {
  const empty: Validation = {
    features: options.features, folds, n: rows.length, curve_mae: 0, curve_median_error_pct: 0,
    flat_mae: 0, flat_median_error_pct: 0, auc: 0.5, r2: 0, coefficients: [], delta: options.delta, iterations: options.iterations
  };
  if (rows.length < folds * 4) return empty;
  const ordered = [...rows].sort((a, b) => LN(a.tvl) - LN(b.tvl));
  const curveErr: number[] = [];
  const flatErr: number[] = [];
  const curvePct: number[] = [];
  const flatPct: number[] = [];
  const scored: { truth: number; pred: number }[] = [];
  const marketMedian = median(rows.map((r) => r.ratio));
  for (let k = 0; k < folds; k += 1) {
    const holdout: Sample[] = [];
    const train: Sample[] = [];
    ordered.forEach((row, i) => (i % folds === k ? holdout : train).push(row));
    const fit = fitCurve(train, options);
    const flat = median(train.map((r) => r.ratio));
    for (const row of holdout) {
      const truth = LN(row.ratio);
      const predicted = predictLogRatio(fit, row);
      curveErr.push(Math.abs(truth - predicted));
      flatErr.push(Math.abs(truth - LN(flat)));
      curvePct.push(Math.abs(Math.exp(truth - predicted) - 1));
      flatPct.push(Math.abs(Math.exp(truth - LN(flat)) - 1));
      scored.push({ truth: row.ratio, pred: Math.exp(predicted) });
    }
  }
  let wins = 0;
  let pairs = 0;
  for (let i = 0; i < scored.length; i += 1) {
    for (let j = i + 1; j < scored.length; j += 1) {
      const a = scored[i]!;
      const b = scored[j]!;
      const ta = a.truth > marketMedian;
      const tb = b.truth > marketMedian;
      if (ta === tb) continue;
      pairs += 1;
      if (a.pred === b.pred) wins += 0.5;
      else if (ta ? a.pred > b.pred : b.pred > a.pred) wins += 1;
    }
  }
  const meanOf = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / Math.max(xs.length, 1);
  const meanTruth = meanOf(scored.map((s) => LN(s.truth)));
  const ssTot = scored.reduce((s, v) => s + (LN(v.truth) - meanTruth) ** 2, 0);
  const ssRes = scored.reduce((s, v) => s + (LN(v.truth) - LN(Math.max(v.pred, 1e-6))) ** 2, 0);
  const sortedCurve = [...curvePct].sort((a, b) => a - b);
  const sortedFlat = [...flatPct].sort((a, b) => a - b);
  const full = fitCurve(rows, options);
  return {
    features: options.features,
    folds,
    n: rows.length,
    curve_mae: meanOf(curveErr),
    curve_median_error_pct: sortedCurve[Math.floor(sortedCurve.length / 2)] ?? 0,
    flat_mae: meanOf(flatErr),
    flat_median_error_pct: sortedFlat[Math.floor(sortedFlat.length / 2)] ?? 0,
    auc: pairs === 0 ? 0.5 : wins / pairs,
    r2: ssTot === 0 ? 0 : 1 - ssRes / ssTot,
    coefficients: full.beta,
    delta: options.delta,
    iterations: options.iterations
  };
}

export interface ExtraChecks {
  cohort_miss: number;
  cohort_flat_miss: number;
  cohort_mae: number;
  cohort_flat_mae: number;
  placebo_mae: number;
  placebo_auc: number;
}

/**
 * Two more held-out checks the page quotes beside the five-fold numbers. The cohort check fits the curve on
 * the older half of the live protocols and scores it on the protocols first tracked more recently — the
 * closest thing to a walk-forward a single snapshot allows — against the flat market median fitted on the
 * same older half. The placebo shuffles the category labels deterministically and re-runs the whole
 * cross-validation: if the offsets were noise, shuffled labels would score the same.
 */
export function extraChecks(rows: Sample[], options: FitOptions): ExtraChecks {
  const byAge = [...rows].sort((a, b) => (b.age_days ?? 0) - (a.age_days ?? 0));
  const half = Math.floor(byAge.length / 2);
  const train = byAge.slice(0, half);
  const test = byAge.slice(half);
  const fit = fitCurve(train, options);
  const flat = median(train.map((r) => r.ratio));
  const curveErr = test.map((r) => Math.abs(LN(r.ratio) - predictLogRatio(fit, r)));
  const flatErr = test.map((r) => Math.abs(LN(r.ratio) - LN(flat)));
  const meanOf = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / Math.max(xs.length, 1);
  let seed = 20261214;
  const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const cats = rows.map((r) => r.category);
  for (let i = cats.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = cats[i]!;
    cats[i] = cats[j]!;
    cats[j] = tmp;
  }
  const placebo = crossValidate(rows.map((r, i) => ({ ...r, category: cats[i]! })), 5, options);
  return {
    cohort_miss: Math.exp(median(curveErr)),
    cohort_flat_miss: Math.exp(median(flatErr)),
    cohort_mae: meanOf(curveErr),
    cohort_flat_mae: meanOf(flatErr),
    placebo_mae: placebo.curve_mae,
    placebo_auc: placebo.auc
  };
}
