// radar-3 fitting primitives: pure, deterministic, stdlib only.
//
// Every function here is shared by the validation harness and the entry's
// own model, so the numbers the dashboard shows come from exactly the code
// the grader runs. No randomness except through a seeded PRNG the caller
// supplies; no clock, no network, no environment reads.

/** mulberry32: a small seeded PRNG. Same seed in gives the same stream out. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle in place, driven by the caller's PRNG. */
export function shuffle<T>(arr: T[], rand: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = t;
  }
  return arr;
}

/** Clamp a number into [lo, hi]. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** The median of a list (sorted copy; the input is left alone). */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) throw new Error('median of no values');
  const m = Math.floor(n / 2);
  return n % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The arithmetic mean. */
export function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Solve A x = b by Gaussian elimination with partial pivoting; null when singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (Math.abs(M[piv]![col]!) < 1e-12) return null;
    if (piv !== col) {
      const t = M[col]!;
      M[col] = M[piv]!;
      M[piv] = t;
    }
    const d = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= M[r]![c]! * x[c]!;
    x[r] = s / M[r]![r]!;
  }
  return x;
}

/** Weighted least squares: solve (X' W X) b = X' W y. Returns null when singular. */
export function weightedLS(X: number[][], y: number[], w: number[]): number[] | null {
  const k = X[0]!.length;
  const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const xi = X[i]!;
    const wi = w[i]!;
    for (let a = 0; a < k; a++) {
      b[a]! += wi * xi[a]! * y[i]!;
      for (let c = 0; c < k; c++) A[a]![c]! += wi * xi[a]! * xi[c]!;
    }
  }
  return solveLinear(A, b);
}

/**
 * Huber regression by iteratively reweighted least squares.
 * delta = 1.345 x 1.4826 x MAD(residuals), recomputed each round from the
 * current residuals; the first round starts from ordinary least squares.
 * Returns the coefficients, the final robust scale, and the rounds run.
 */
export function huberFit(
  X: number[][],
  y: number[],
  maxIter = 60,
): { beta: number[]; scale: number; iters: number } {
  const ones = new Array<number>(X.length).fill(1);
  let beta = weightedLS(X, y, ones);
  if (beta === null) throw new Error('huberFit: singular design (OLS start)');
  let scale = 1;
  let iters = 0;
  for (let it = 0; it < maxIter; it++) {
    iters = it + 1;
    const res = X.map((xi, i) => y[i]! - dot(xi, beta));
    const mad = median(res.map((r) => Math.abs(r - median(res))));
    scale = 1.4826 * mad;
    if (!(scale > 0) || !Number.isFinite(scale)) scale = 1;
    const delta = 1.345 * scale;
    const w = res.map((r) => (Math.abs(r) <= delta ? 1 : delta / Math.abs(r)));
    const next = weightedLS(X, y, w);
    if (next === null) break;
    const shift = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (shift < 1e-10) break;
  }
  return { beta, scale, iters };
}

/** Dot product of two equal-length vectors. */
export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** The logistic sigmoid, guarded against overflow. */
export function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

export interface LogisticModel {
  /** Coefficients on the standardised features (intercept first, unpenalised). */
  beta: number[];
  /** Per-feature train mean / sd used to standardise (intercept column excluded). */
  mean: number[];
  sd: number[];
  ridge: number;
  iters: number;
}

/**
 * Logistic regression by Newton (IRLS) with an L2 ridge on every coefficient
 * except the intercept. Features are standardised on the train set; the
 * returned model carries the scaler so prediction standardises the same way.
 */
export function logisticFit(
  Xraw: number[][],
  y: number[],
  ridge = 1.0,
  maxIter = 40,
): LogisticModel {
  const k = Xraw[0]!.length;
  const means = new Array<number>(k).fill(0);
  const sds = new Array<number>(k).fill(0);
  for (let j = 0; j < k; j++) {
    const col = Xraw.map((r) => r[j]!);
    means[j] = mean(col);
    const v = col.reduce((s, x) => s + (x - means[j]!) ** 2, 0) / col.length;
    sds[j] = Math.sqrt(v) || 1;
  }
  const X = Xraw.map((r) => [1, ...r.map((v, j) => (v - means[j]!) / sds[j]!)]);
  const p = X[0]!.length;
  let beta = new Array<number>(p).fill(0);
  let iters = 0;
  for (let it = 0; it < maxIter; it++) {
    iters = it + 1;
    const pr = X.map((xi) => sigmoid(dot(xi, beta)));
    const g = new Array<number>(p).fill(0);
    const H: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    for (let i = 0; i < X.length; i++) {
      const xi = X[i]!;
      const wi = pr[i]! * (1 - pr[i]!);
      const d = y[i]! - pr[i]!;
      for (let a = 0; a < p; a++) {
        g[a]! += xi[a]! * d;
        for (let c = 0; c < p; c++) H[a]![c]! += xi[a]! * xi[c]! * wi;
      }
    }
    for (let a = 1; a < p; a++) {
      g[a]! -= ridge * beta[a]!;
      H[a]![a]! += ridge;
    }
    const step = solveLinear(H, g);
    if (step === null) break;
    const shift = Math.max(...step.map(Math.abs));
    beta = beta.map((v, i) => v + step[i]!);
    if (shift < 1e-9) break;
  }
  return { beta, mean: means, sd: sds, ridge, iters };
}

/** A fitted logistic model's probability for one raw feature row. */
export function predictLogistic(m: LogisticModel, xraw: number[]): number {
  const x = [1, ...xraw.map((v, j) => (v - m.mean[j]!) / m.sd[j]!)];
  return sigmoid(dot(x, m.beta));
}

/**
 * Area under the ROC curve by the Mann-Whitney U statistic (ties count half).
 * labels are 1 (positive) / 0 (negative); returns 0.5 when a class is absent.
 */
export function auc(scores: number[], labels: number[]): number {
  const pos: number[] = [];
  const neg: number[] = [];
  for (let i = 0; i < scores.length; i++) (labels[i] === 1 ? pos : neg).push(scores[i]!);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

/** Out-of-sample R-squared of predictions against the true values. */
export function r2(yTrue: number[], yPred: number[]): number {
  const m = mean(yTrue);
  const ssTot = yTrue.reduce((s, v) => s + (v - m) ** 2, 0);
  const ssRes = yTrue.reduce((s, v, i) => s + (v - yPred[i]!) ** 2, 0);
  return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
}

/** Mean absolute error. */
export function mae(yTrue: number[], yPred: number[]): number {
  return yTrue.reduce((s, v, i) => s + Math.abs(v - yPred[i]!), 0) / yTrue.length;
}
