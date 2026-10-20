import { describe, it, expect } from 'vitest';
import { scoreRange } from './score-range.js';

const likert = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => ({ label: String(lo + i), value: lo + i }));
const q = (extra) => ({ id: 'x', defaultOptionSetId: 's', optionSets: { s: likert(1, 5) }, ...extra });
const sel = (id, more = {}) => ({ id, type: 'select', text: id, ...more });

describe('scoreRange', () => {
  it('sums item ranges for method sum, ignoring reverse and honouring exclude', () => {
    const r = scoreRange(q({
      items: [{ id: 'i', type: 'instructions', text: '' }, sel('1'), sel('2', { reverse: true }), sel('3')],
      scoring: { method: 'sum', exclude: ['3'] },
    }));
    expect(r.total).toEqual([2, 10]);
  });

  it('applies weights, including negative ones', () => {
    const r = scoreRange(q({ items: [sel('1', { weight: 2 }), sel('2', { weight: -1 })], scoring: { method: 'sum' } }));
    expect(r.total).toEqual([2 - 5, 10 - 1]);
  });

  it('gives each subscale its own range and the total their sum', () => {
    const r = scoreRange(q({
      items: [sel('1'), sel('2'), sel('3')],
      scoring: { method: 'subscales', subscales: { a: ['1', '2'], b: ['3'] } },
    }));
    expect(r.subscales).toEqual({ a: [2, 10], b: [1, 5] });
    expect(r.total).toEqual([3, 15]);
  });

  it('uses the item range for mean subscales', () => {
    const r = scoreRange(q({
      items: [sel('1'), sel('2'), sel('3')],
      scoring: { method: 'subscales', subscaleMethod: 'mean', subscales: { a: ['1', '2'], b: ['3'] } },
    }));
    expect(r.subscales).toEqual({ a: [1, 5], b: [1, 5] });
    expect(r.total).toEqual([2, 10]);
  });

  it('sums items for totalMethod sum_of_items', () => {
    const r = scoreRange(q({
      items: [sel('1'), sel('2'), sel('3')],
      scoring: { method: 'subscales', subscaleMethod: 'mean', totalMethod: 'sum_of_items', subscales: { a: ['1', '2'] } },
    }));
    expect(r.total).toEqual([3, 15]);
  });

  it('takes the wider branch of an if node rather than adding both', () => {
    const r = scoreRange(q({
      items: [sel('1'), { id: 'c', type: 'if', condition: 'item.1 > 1', then: [sel('2'), sel('3')], else: [] }],
      scoring: { method: 'sum' },
    }));
    expect(r.total).toEqual([1, 15]);
    expect(r.conditional).toBe(true);
  });

  it('lets a conditional item contribute 0 to a subscale', () => {
    const r = scoreRange(q({
      items: [sel('1'), { id: 'c', type: 'if', condition: 'item.1 > 1', then: [sel('2')], else: [] }],
      scoring: { method: 'subscales', subscales: { a: ['1', '2'] } },
    }));
    expect(r.subscales.a).toEqual([1, 10]);
  });

  it('reads slider bounds', () => {
    const r = scoreRange(q({ items: [{ id: 's', type: 'slider', text: '', min: 0, max: 10 }], scoring: { method: 'sum' } }));
    expect(r.total).toEqual([0, 10]);
  });

  it('returns null where the config cannot say', () => {
    expect(scoreRange(q({ items: [sel('1')], scoring: { method: 'custom', customFormula: 'item.1 * 2' } })).total).toBeNull();
    const f = scoreRange(q({
      items: [sel('1')],
      scoring: { method: 'subscales', subscales: { a: ['1'] }, subscaleFormulas: { b: 'item.1' } },
    }));
    expect(f.subscales).toEqual({ a: [1, 5], b: null });
    expect(f.total).toBeNull();
    expect(scoreRange(q({ items: [sel('1')] }))).toEqual({ total: null, subscales: {}, conditional: false });
  });
});
