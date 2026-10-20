// scales.js — pure scale and tick math for trajectory charts.
// No DOM, no formatting beyond numbers; unit-tested directly (D-10's
// complexity guardrail: geometry lives here, the Lit component only stamps).

/**
 * Linear y scale mapping [0, domainMax] onto [rangeBottom, rangeTop].
 * SVG y grows downward, so rangeBottom > rangeTop.
 */
export function linearScale(domainMax, rangeBottom, rangeTop) {
  const span = rangeBottom - rangeTop;
  return (v) => rangeBottom - (v / domainMax) * span;
}

/**
 * Linear y scale mapping [domainMin, domainMax] onto [rangeBottom, rangeTop],
 * for an axis that starts at the instrument's minimum rather than at 0.
 */
export function rangeScale(domainMin, domainMax, rangeBottom, rangeTop) {
  const span = rangeBottom - rangeTop;
  const d = domainMax - domainMin || 1;
  return (v) => rangeBottom - ((v - domainMin) / d) * span;
}

/**
 * Time x scale over an explicit [domainStart, domainEnd] onto
 * [rangeStart, rangeEnd] (LTR — older on the left, D-10).
 */
export function timeScale([domainStart, domainEnd], rangeStart, rangeEnd) {
  const min = domainStart.getTime();
  const max = domainEnd.getTime();
  if (max === min) return () => rangeStart;
  return (d) => rangeStart + ((d.getTime() - min) / (max - min)) * (rangeEnd - rangeStart);
}

/**
 * X-axis time domain: real session span, padded so the axis always covers
 * at least `minSlots` session-intervals (AGGREGATE_SPEC §5.4 as revised —
 * D-13). With fewer sessions than that, the points cluster left and the
 * empty right side reads as "future"; with enough sessions the domain is
 * simply first→last. The slot width is the median observed inter-session
 * interval (robust to one long gap), defaulting to a week when there are
 * not yet two sessions.
 */
export function paddedTimeDomain(allDates, minSlots = 5) {
  const WEEK = 7 * 24 * 3600 * 1000;
  // Distinct sessions, not points: the shared domain (D-14) is built from
  // every chart's points, so two instruments per PDF give each session date
  // twice. Counted raw, 3 sessions looked like 6 and skipped the D-13
  // minimum span, and the duplicate gaps of 0 skewed the median interval.
  const seen = new Set();
  const dates = allDates.filter((d) => !seen.has(d.getTime()) && seen.add(d.getTime()));
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (dates.length >= minSlots) return [first, last];

  let interval = WEEK;
  if (dates.length >= 2) {
    const gaps = dates.slice(1).map((d, i) => d.getTime() - dates[i].getTime()).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    if (median > 0) interval = median;
  }
  const paddedEnd = first.getTime() + (minSlots - 1) * interval;
  return [first, new Date(Math.max(last.getTime(), paddedEnd))];
}

/**
 * Tick values for a [0, max] axis: a step of 1/2/5×10ⁿ giving 3–7 ticks,
 * always including 0 and never exceeding max.
 */
export function yTickValues(max) {
  if (!(max > 0)) return [0];
  const targetCount = 5;
  const rawStep = max / targetCount;
  const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const step = [1, 2, 5, 10].map(m => m * pow).find(s => max / s <= targetCount + 2) ?? 10 * pow;
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

/**
 * Round max up to the next tick boundary so the top of the chart is a
 * labelled line rather than an arbitrary value.
 */
export function niceMax(max) {
  if (!(max > 0)) return 1;
  const ticks = yTickValues(max);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  return Math.ceil(max / step) * step;
}

/**
 * Tick values for a [min, max] axis. Both ends are always labelled — they are
 * the instrument's real floor and ceiling. Between them sit the multiples of
 * a 1/2/5×10ⁿ step (3–7 ticks over the span), minus any within half a step
 * of an end, where its label would crowd the end's.
 * `sparse` returns the two ends only (subscale small multiples).
 */
export function rangeTickValues(min, max, { sparse = false } = {}) {
  if (!(max > min)) return [min];
  if (sparse) return [min, max];
  const span = max - min;
  const step = yTickValues(span).length > 1 ? yTickValues(span)[1] : span;
  const ticks = [min];
  for (let v = Math.ceil(min / step) * step; v < max; v += step) {
    const r = Math.round(v * 100) / 100;
    if (r - min > step / 2 && max - r > step / 2) ticks.push(r);
  }
  ticks.push(max);
  return ticks;
}
