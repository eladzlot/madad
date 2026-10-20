// @vitest-environment happy-dom
// Tests for <trajectory-chart>. The geometry is pinned in
// chart-model.test.js; here we assert the component stamps the model into
// SVG and that the interaction layer (tooltip, keyboard, selection, table)
// behaves.
import '../../../tests/setup-dom.js';
import { describe, it, expect, vi } from 'vitest';
import { fixture, html as testHtml } from '@open-wc/testing';
import './trajectory-chart.js';

const D = (iso) => new Date(iso);

function series(points) {
  return { questionnaireId: 'phq9', title: 'שאלון דיכאון (PHQ-9)', points };
}

function pts(n, extra = {}) {
  return Array.from({ length: n }, (_, i) => ({
    sessionId: i,
    sessionKey: 'phq9',
    date: D(`2026-01-${String(i + 1).padStart(2, '0')}T10:00:00Z`),
    total: i + 2,
    subscales: {},
    alerts: [],
    ...extra,
  }));
}

async function makeEl(props = {}) {
  const el = await fixture(testHtml`<trajectory-chart></trajectory-chart>`);
  Object.assign(el, props);
  await el.updateComplete;
  return el;
}

const markers = (el) => [...el.shadowRoot.querySelectorAll('.marker')];

describe('trajectory-chart — rendering', () => {
  it('renders title, markers, and a line for two points', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    expect(el.shadowRoot.querySelector('h3').textContent).toContain('PHQ-9');
    expect(markers(el)).toHaveLength(2);
    expect(el.shadowRoot.querySelector('path')).not.toBeNull();
  });

  it('renders a single point with no line', async () => {
    const el = await makeEl({ series: series(pts(1)) });
    expect(markers(el)).toHaveLength(1);
    expect(el.shadowRoot.querySelector('path')).toBeNull();
  });

  it('renders severity bands and cutoff lines from the questionnaire config', async () => {
    const el = await makeEl({
      series: series(pts(1)),
      questionnaire: {
        interpretations: {
          type: 'severity',
          ranges: [
            { min: 0, max: 9, label: 'קל' },
            { min: 10, max: 27, label: 'חמור' },
          ],
          cutoffs: [{ value: 10, label: 'סף' }],
        },
      },
    });
    expect(el.shadowRoot.querySelectorAll('rect')).toHaveLength(2);
    const texts = [...el.shadowRoot.querySelectorAll('text')].map(t => t.textContent);
    expect(texts).toContain('קל');
    expect(texts).toContain('סף');
  });

  it('marks alert sessions with a doubled, achromatic alert ring', async () => {
    const el = await makeEl({
      series: series(pts(1, { alerts: [{ message: 'מחשבות אובדניות', severity: 'critical' }] })),
    });
    const circles = [...el.shadowRoot.querySelectorAll('circle:not(.hit)')];
    expect(circles).toHaveLength(3);   // marker + two rings (tap targets aside)

    // The ring takes --clin-alert-ring, NOT --color-no. The series line and the
    // threshold already spend the blue-yellow axis that survives protanopia and
    // deuteranopia, so a red ring sat ΔE 6.1 from the threshold under deutan;
    // this one separates by lightness, and the second ring is what keeps it
    // reading as an alert rather than as the keyboard focus state.
    const rings = circles.filter(c => c.getAttribute('fill') === 'none');
    expect(rings).toHaveLength(2);
    expect(rings.map(c => c.getAttribute('r'))).toEqual(['8.5', '11.5']);
    for (const ring of rings) {
      expect(ring.getAttribute('stroke')).toContain('--clin-alert-ring');
      expect(ring.getAttribute('stroke')).not.toContain('--color-no');
    }
  });

  it('shows every session with no pagination (D-13)', async () => {
    const el = await makeEl({ series: series(pts(12)) });
    expect(markers(el)).toHaveLength(12);
    expect(el.shadowRoot.querySelector('.pager')).toBeNull();
  });
});

describe('trajectory-chart — tooltip', () => {
  it('shows a tooltip with total, category, subscales, and alerts on focus', async () => {
    const el = await makeEl({
      series: series(pts(1, {
        total: 12,
        category: 'בינוני',
        subscales: { washing: 2.5 },
        alerts: [{ message: 'התראה', severity: 'warning' }],
      })),
      questionnaire: { subscaleLabels: { washing: 'שטיפה' } },
    });
    markers(el)[0].dispatchEvent(new Event('focus'));
    await el.updateComplete;

    const tip = el.shadowRoot.querySelector('.tooltip');
    expect(tip).not.toBeNull();
    expect(tip.textContent).toContain('12');
    expect(tip.textContent).toContain('בינוני');
    expect(tip.textContent).toContain('שטיפה: 2.5');
    expect(tip.textContent).toContain('התראה');
  });

  it('hides the tooltip on blur', async () => {
    const el = await makeEl({ series: series(pts(1)) });
    markers(el)[0].dispatchEvent(new Event('focus'));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('.tooltip')).not.toBeNull();

    markers(el)[0].dispatchEvent(new Event('blur'));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('.tooltip')).toBeNull();
  });
});

describe('trajectory-chart — keyboard & selection', () => {
  it('markers are focusable with aria labels', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    const [first] = markers(el);
    expect(first.getAttribute('tabindex')).toBe('0');
    expect(first.getAttribute('role')).toBe('button');
    expect(first.getAttribute('aria-label')).toBeTruthy();
  });

  it('arrow keys move focus between markers', async () => {
    const el = await makeEl({ series: series(pts(3)) });
    const ms = markers(el);
    const spy = vi.spyOn(ms[1], 'focus');
    ms[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(spy).toHaveBeenCalled();
  });

  it('click and Enter dispatch point-selected with the sessionId', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    const events = [];
    el.addEventListener('point-selected', (e) => events.push(e.detail));

    markers(el)[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events).toEqual([{ sessionId: 1, sessionKey: 'phq9', questionnaireId: 'phq9' }]);

    markers(el)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(events[1]).toEqual({ sessionId: 0, sessionKey: 'phq9', questionnaireId: 'phq9' });
  });
});

describe('trajectory-chart — touch targets (AGG-10)', () => {
  it('each marker has a tap target of at least 44 px under it that selects the session', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    const hits = [...el.shadowRoot.querySelectorAll('circle.hit')];
    expect(hits).toHaveLength(2);
    // Unmeasured card → scale 1, so 22 units = 22 px radius, unless the
    // neighbours are closer than 44 units.
    const markerR = Number(markers(el)[1].getAttribute('r'));
    expect(Number(hits[1].getAttribute('r'))).toBeGreaterThan(markerR);

    // Targets are drawn before the markers, so a marker keeps its own clicks.
    const circles = [...el.shadowRoot.querySelectorAll('circle')];
    expect(circles.indexOf(hits[1])).toBeLessThan(circles.indexOf(markers(el)[0]));

    const events = [];
    el.addEventListener('point-selected', (e) => events.push(e.detail));
    hits[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events).toEqual([{ sessionId: 1, sessionKey: 'phq9', questionnaireId: 'phq9' }]);
  });

  it('a touch on a marker does not leave a hover tooltip behind', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    const hit = el.shadowRoot.querySelector('circle.hit');
    hit.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('.tooltip')).toBeNull();
    hit.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('.tooltip')).not.toBeNull();
  });
});

describe('trajectory-chart — item heatmap', () => {
  const QUESTIONNAIRE = {
    defaultOptionSetId: 'freq',
    optionSets: { freq: [{ label: 'a', value: 0 }, { label: 'b', value: 3 }] },
    items: [
      { id: 'q1', type: 'select', text: 'שאלה ראשונה' },
      { id: 'q2', type: 'select', text: 'שאלה שנייה' },
    ],
  };

  it('switches to a heatmap grid with one row per answered item', async () => {
    const el = await makeEl({
      series: series(pts(2, { answers: { q1: 3, q2: 0 } })),
      questionnaire: QUESTIONNAIRE,
    });
    expect(el.shadowRoot.querySelector('table.heatmap')).toBeNull();

    el.shadowRoot.querySelector('[data-view="heatmap"]').click();
    await el.updateComplete;

    const heatmap = el.shadowRoot.querySelector('table.heatmap');
    expect(heatmap).not.toBeNull();
    // Views are mutually exclusive (D-16): the chart SVG is gone.
    expect(el.shadowRoot.querySelector('svg')).toBeNull();
    expect(heatmap.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(heatmap.querySelectorAll('tbody td.cell')).toHaveLength(4);   // 2 items × 2 sessions
    // Hot and cold cells get different fills.
    const [hot, cold] = [...heatmap.querySelectorAll('tbody tr')].map(
      tr => tr.querySelector('td').getAttribute('style'));
    expect(hot).not.toBe(cold);
  });

  it('clicking a heatmap cell or column header dispatches point-selected for that column', async () => {
    const el = await makeEl({
      series: series(pts(2, { answers: { q1: 3, q2: 0 } })),
      questionnaire: QUESTIONNAIRE,
    });
    const events = [];
    el.addEventListener('point-selected', (e) => events.push(e.detail));

    el.shadowRoot.querySelector('[data-view="heatmap"]').click();
    await el.updateComplete;

    // Columns render reversed in the RTL table: DOM-first = newest session.
    el.shadowRoot.querySelector('table.heatmap th.col-head')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events).toEqual([{ sessionId: 1, sessionKey: 'phq9', questionnaireId: 'phq9' }]);

    const lastCell = [...el.shadowRoot.querySelectorAll('table.heatmap tbody tr:first-child td.cell')].at(-1);
    lastCell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events[1]).toEqual({ sessionId: 0, sessionKey: 'phq9', questionnaireId: 'phq9' });
  });

  it('offers no heatmap view without a config questionnaire', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    expect(el.shadowRoot.querySelector('[data-view="heatmap"]')).toBeNull();
  });

  it('renders compact color chips (no in-cell numbers, tooltips instead) past the threshold', async () => {
    const points = Array.from({ length: 20 }, (_, i) => ({
      sessionId: i,
      sessionKey: 'phq9',
      date: D(`2026-01-${String(i + 1).padStart(2, '0')}T10:00:00Z`),
      total: 1,
      subscales: {},
      alerts: [],
      answers: { q1: 3 },
    }));
    const el = await makeEl({ series: series(points), questionnaire: QUESTIONNAIRE });
    el.shadowRoot.querySelector('[data-view="heatmap"]').click();
    await el.updateComplete;

    const heatmap = el.shadowRoot.querySelector('table.heatmap');
    expect(heatmap.classList.contains('compact')).toBe(true);
    const cell = heatmap.querySelector('tbody td.cell');
    expect(cell.textContent.trim()).toBe('');
    expect(cell.getAttribute('title')).toMatch(/· 3$/);
  });
});

describe('trajectory-chart — image export (§6)', () => {
  it('offers PNG and SVG export buttons', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    expect(el.shadowRoot.querySelector('.export-png')).not.toBeNull();
    expect(el.shadowRoot.querySelector('.export-svg')).not.toBeNull();
  });

  it('offers the pid checkbox (default off) only when all points share one pid', async () => {
    const withPid = await makeEl({ series: series(pts(2, { pid: 'TRC-001' })) });
    const checkbox = withPid.shadowRoot.querySelector('.export-pid input');
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(false);

    const noPid = await makeEl({ series: series(pts(2)) });
    expect(noPid.shadowRoot.querySelector('.export-pid')).toBeNull();
  });
});

describe('trajectory-chart — copy to clipboard (§6)', () => {
  function stubClipboard() {
    const written = [];
    // Swallow the pending blob promise — happy-dom never fires Image.onload,
    // so rasterization stays pending; the copy contract under test is the
    // synchronous ClipboardItem construction + clipboard.write call.
    globalThis.ClipboardItem = class {
      constructor(items) {
        this.types = Object.keys(items);
        Object.values(items).forEach(v => Promise.resolve(v).catch(() => {}));
      }
    };
    Object.defineProperty(navigator, 'clipboard', {
      value: { write: vi.fn(async (items) => written.push(...items)) },
      configurable: true,
    });
    return written;
  }

  it('copy writes an image/png ClipboardItem and shows transient feedback', async () => {
    const written = stubClipboard();
    try {
      const el = await makeEl({ series: series(pts(2)) });
      const btn = el.shadowRoot.querySelector('.export-copy');
      expect(btn).not.toBeNull();
      expect(btn.textContent).toContain('העתקה');

      btn.click();
      await new Promise(r => setTimeout(r));
      await el.updateComplete;

      expect(written).toHaveLength(1);
      expect(written[0].types).toEqual(['image/png']);
      expect(el.shadowRoot.querySelector('.export-copy').textContent).toContain('הועתק');
    } finally {
      delete globalThis.ClipboardItem;
    }
  });

  it('hides the copy button when the Clipboard API is unavailable', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    expect(el.shadowRoot.querySelector('.export-copy')).toBeNull();
  });
});

describe('trajectory-chart — view as table', () => {
  it('switches to a table of the full series with subscale columns and back', async () => {
    const el = await makeEl({
      series: series(pts(7, { subscales: { washing: 2 }, category: 'קל' })),
      questionnaire: { subscaleLabels: { washing: 'שטיפה' } },
    });
    expect(el.shadowRoot.querySelector('table')).toBeNull();

    el.shadowRoot.querySelector('[data-view="table"]').click();
    await el.updateComplete;

    const table = el.shadowRoot.querySelector('table');
    expect(table).not.toBeNull();
    // Views are mutually exclusive (D-16): the chart SVG is gone.
    expect(el.shadowRoot.querySelector('svg')).toBeNull();
    // Full series, not just the 5-session window.
    expect(table.querySelectorAll('tbody tr')).toHaveLength(7);
    const headers = [...table.querySelectorAll('th')].map(t => t.textContent);
    expect(headers).toContain('שטיפה');

    el.shadowRoot.querySelector('[data-view="chart"]').click();
    await el.updateComplete;
    expect(el.shadowRoot.querySelector('table')).toBeNull();
    expect(el.shadowRoot.querySelector('svg')).not.toBeNull();
  });

  it('click or Enter on a table row dispatches point-selected for that session', async () => {
    const el = await makeEl({ series: series(pts(2)) });
    const events = [];
    el.addEventListener('point-selected', (e) => events.push(e.detail));

    el.shadowRoot.querySelector('[data-view="table"]').click();
    await el.updateComplete;

    const rows = [...el.shadowRoot.querySelectorAll('tr.session-row')];
    rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events).toEqual([{ sessionId: 1, sessionKey: 'phq9', questionnaireId: 'phq9' }]);

    rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(events[1]).toEqual({ sessionId: 0, sessionKey: 'phq9', questionnaireId: 'phq9' });
  });
});

describe('trajectory-chart — subscale small multiples (§5.1)', () => {
  const ius = {
    id: 'ius12',
    defaultOptionSetId: 's',
    optionSets: { s: [1, 2, 3, 4, 5].map(v => ({ label: String(v), value: v })) },
    items: ['1', '2', '3', '4'].map(id => ({ id, type: 'select', text: id })),
    scoring: { method: 'subscales', subscales: { pro: ['1', '2', '3'], inh: ['4'] } },
    subscaleLabels: { pro: 'מקדימה', inh: 'מעכבת' },
  };
  const withSubs = () => pts(3).map((p, i) => ({ ...p, total: 10 - i, subscales: { pro: 8 - i, inh: 2 } }));

  it('offers a closed toggle when the points carry subscales, and none otherwise', async () => {
    const el = await makeEl({ series: series(withSubs()), questionnaire: ius });
    const toggle = el.shadowRoot.querySelector('.subs-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('(2)');
    expect(el.shadowRoot.querySelector('.subs')).toBeNull();

    const plain = await makeEl({ series: series(pts(3)) });
    expect(plain.shadowRoot.querySelector('.subs-toggle')).toBeNull();
  });

  it('opens one tile per subscale, in config order, each labelled with its range', async () => {
    const el = await makeEl({ series: series(withSubs()), questionnaire: ius });
    el.shadowRoot.querySelector('.subs-toggle').click();
    await el.updateComplete;
    const tiles = [...el.shadowRoot.querySelectorAll('.tile')];
    expect(tiles).toHaveLength(2);
    expect(tiles[0].querySelector('.tile-head').textContent).toContain('מקדימה');
    expect(tiles[0].querySelector('.range').textContent).toBe('3–15');
    expect(tiles[1].querySelector('.range').textContent).toBe('1–5');
    // Sparse axis: floor and ceiling only; one square marker per session.
    const labels = [...tiles[0].querySelectorAll('svg text')].map(n => n.textContent);
    expect(labels).toContain('3');
    expect(labels).toContain('15');
    expect(tiles[0].querySelectorAll('rect')).toHaveLength(3);
  });

  it('fits the main chart y-axis to the instrument range', async () => {
    const el = await makeEl({ series: series(withSubs()), questionnaire: ius });
    const yLabels = [...el.shadowRoot.querySelectorAll('svg')[0].querySelectorAll('text')].map(n => n.textContent);
    expect(yLabels).toContain('4');
    expect(yLabels).toContain('20');
    expect(yLabels).not.toContain('0');
  });
});
