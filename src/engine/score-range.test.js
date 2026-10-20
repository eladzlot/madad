// Cross-checks shared/config/score-range.js against the scoring engine. Lives
// here rather than beside score-range.js because shared/ may not import src/.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { score } from './scoring.js';
import { scoreRange } from '../../shared/config/score-range.js';
import { resolveItemOptions } from '../../shared/config/options.js';
import { isScored } from '../../shared/config/item-types.js';

// Cross-check against the scoring engine on every prod questionnaire: answering
// each item with the value that minimises (maximises) its contribution must
// give exactly the range's lower (upper) end. Skips configs with if nodes —
// the engine scores both branches when both are answered, which a real
// session cannot do — and custom/average totals, which are not plain sums.
describe('scoreRange agrees with the scoring engine on prod configs', () => {
  const dir = join(import.meta.dirname, '../../public/configs/prod');
  const questionnaires = readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .flatMap(f => JSON.parse(readFileSync(join(dir, f), 'utf8')).questionnaires ?? []);

  const hasIf = nodes => (nodes ?? []).some(n => n.type === 'if' || (n.type === 'randomize' && hasIf(n.ids)));
  const leaves = nodes => (nodes ?? []).flatMap(n => (n.type === 'randomize' ? leaves(n.ids) : [n])).filter(isScored);

  function extremeAnswers(qn, want) {
    const answers = {};
    for (const item of leaves(qn.items)) {
      const [lo, hi] = item.type === 'slider' || item.type === 'rated_text'
        ? [item.min, item.max]
        : (vals => [Math.min(...vals), Math.max(...vals)])(resolveItemOptions(item, qn).map(o => o.value));
      const flip = Boolean(item.reverse) !== ((item.weight ?? 1) < 0);
      answers[item.id] = (want === 'min') !== flip ? lo : hi;
    }
    return answers;
  }

  for (const qn of questionnaires) {
    const s = qn.scoring;
    if (!s || s.method === 'none' || s.method === 'custom' || hasIf(qn.items)) continue;
    it(qn.id, () => {
      const range = scoreRange(qn);
      const lo = score(qn, extremeAnswers(qn, 'min'));
      const hi = score(qn, extremeAnswers(qn, 'max'));
      if (range.total) {
        expect(lo.total).toBeCloseTo(range.total[0], 9);
        expect(hi.total).toBeCloseTo(range.total[1], 9);
      }
      for (const [id, r] of Object.entries(range.subscales)) {
        if (!r) continue;
        expect(lo.subscales[id]).toBeCloseTo(r[0], 9);
        expect(hi.subscales[id]).toBeCloseTo(r[1], 9);
      }
    });
  }
});
