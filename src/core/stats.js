/**
 * Wilson score interval for a binomial proportion.
 * Returns [low, high] for `failures` out of `total` at ~95% confidence.
 * Chosen over the naive p ± 1.96·sqrt(p(1-p)/n) because whoflaked works with
 * small n (a handful of runs), where the naive interval collapses to [0, 0]
 * for 0 failures and can leave [0, 1].
 */
export function wilson(failures, total, z = 1.959964) {
  if (total <= 0) return [0, 1];
  const p = failures / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function pct(x) {
  return `${Math.round(x * 100)}%`;
}
