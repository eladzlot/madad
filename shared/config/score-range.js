// Score ranges — the theoretical [min, max] a questionnaire's total and each
// subscale can take, derived from the config alone.
//
// Consumer: the aggregate's trajectory charts, whose y-axis spans the
// instrument's real range (17–85 for the STSS, 5–25 for a five-item 1–5
// subscale) instead of starting at 0.
//
// Mirrors src/engine/scoring.js rule for rule — same item flattening, same
// option resolution, weights applied, reverse scoring ignored (it permutes
// values within the same range), `scoring.exclude` honoured. The unit test
// cross-checks it against the engine on every prod config.
//
// Assumes every shown item is answered. An item inside an `if` branch may
// never be shown, so it can contribute 0. A `required: false` item skipped by
// the patient also contributes 0, but that is not modelled: the axis is for
// the scores a complete administration produces.
//
// `conditional` is true when any scored item sits in an `if` branch. The upper
// end is then a ceiling no real session approaches (the OCSRS's 22 severity
// sliders appear only for checked symptoms: 0–220), so a chart should fit its
// top to the data rather than to that ceiling.
//
// Returns null wherever the range cannot be derived from the config:
// `method: 'custom'` totals, formula subscales, and a total under
// `method: 'subscales'` that sums a formula subscale.

import { resolveItemOptions } from './options.js';
import { isScored } from './item-types.js';

function itemRange(item, questionnaire) {
  let lo;
  let hi;
  if (item.type === 'slider' || item.type === 'rated_text') {
    if (typeof item.min !== 'number' || typeof item.max !== 'number') return null;
    [lo, hi] = [item.min, item.max];
  } else {
    const values = resolveItemOptions(item, questionnaire).map(o => o.value).filter(v => typeof v === 'number');
    if (values.length === 0) return null;
    [lo, hi] = [Math.min(...values), Math.max(...values)];
  }
  const w = item.weight ?? 1;
  return w >= 0 ? [lo * w, hi * w] : [hi * w, lo * w];
}

// Every scored leaf item, with whether it sits inside an `if` branch.
function collect(nodes, conditional, out) {
  for (const node of nodes ?? []) {
    if (node.type === 'if') {
      collect(node.then, true, out);
      collect(node.else, true, out);
    } else if (node.type === 'randomize') {
      collect(node.ids, conditional, out);
    } else if (isScored(node)) {
      out.push({ item: node, conditional });
    }
  }
  return out;
}

// Sum range over a node tree. An `if` contributes whichever branch gives the
// lower minimum and whichever gives the higher maximum, so a branch never
// adds to the other branch's items.
function sumTree(nodes, questionnaire, include) {
  let lo = 0;
  let hi = 0;
  for (const node of nodes ?? []) {
    let r;
    if (node.type === 'if') {
      const a = sumTree(node.then, questionnaire, include);
      const b = sumTree(node.else, questionnaire, include);
      if (!a || !b) return null;
      r = [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
    } else if (node.type === 'randomize') {
      r = sumTree(node.ids, questionnaire, include);
      if (!r) return null;
    } else if (isScored(node) && include(node)) {
      r = itemRange(node, questionnaire);
      if (!r) return null;
    } else {
      continue;
    }
    lo += r[0];
    hi += r[1];
  }
  return [lo, hi];
}

/**
 * @param {object} questionnaire — a questionnaire definition from config
 * @returns {{ total: [number, number] | null, subscales: { [id: string]: [number, number] | null }, conditional: boolean }}
 */
export function scoreRange(questionnaire) {
  const scoring = questionnaire?.scoring;
  if (!scoring || scoring.method === 'none') return { total: null, subscales: {}, conditional: false };

  const { method, subscaleMethod = 'sum', totalMethod, subscales: defs, subscaleFormulas, exclude = [] } = scoring;
  const excluded = new Set(exclude);
  const leaves = collect(questionnaire.items, false, []);
  const byId = new Map(leaves.map(l => [l.item.id, l]));

  const subscales = {};
  for (const [id, itemIds] of Object.entries(defs ?? {})) {
    const members = itemIds.filter(i => !excluded.has(i)).map(i => byId.get(i));
    const ranges = members.map(m => (m ? itemRange(m.item, questionnaire) : null));
    if (members.length === 0 || ranges.some(r => r == null)) { subscales[id] = null; continue; }
    if (subscaleMethod === 'mean') {
      subscales[id] = [Math.min(...ranges.map(r => r[0])), Math.max(...ranges.map(r => r[1]))];
    } else {
      // A conditional item may be skipped, contributing 0 instead of its value.
      subscales[id] = ranges.reduce(([lo, hi], r, k) => {
        const cond = members[k].conditional;
        return [lo + (cond ? Math.min(0, r[0]) : r[0]), hi + (cond ? Math.max(0, r[1]) : r[1])];
      }, [0, 0]);
    }
  }
  for (const id of Object.keys(subscaleFormulas ?? {})) subscales[id] = null;

  const scoredItem = item => !excluded.has(item.id);
  let total = null;
  if (method === 'sum' || (method === 'subscales' && totalMethod === 'sum_of_items')) {
    total = sumTree(questionnaire.items, questionnaire, scoredItem);
  } else if (method === 'average') {
    const ranges = leaves.filter(l => scoredItem(l.item)).map(l => itemRange(l.item, questionnaire));
    if (ranges.length > 0 && ranges.every(Boolean)) {
      total = [Math.min(...ranges.map(r => r[0])), Math.max(...ranges.map(r => r[1]))];
    }
  } else if (method === 'subscales') {
    const all = Object.values(subscales);
    if (all.length > 0 && all.every(Boolean)) {
      total = all.reduce(([lo, hi], r) => [lo + r[0], hi + r[1]], [0, 0]);
    }
  }
  return { total, subscales, conditional: leaves.some(l => l.conditional) };
}
