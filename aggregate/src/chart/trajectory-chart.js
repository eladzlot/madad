// <trajectory-chart> — renders one instrument's trajectory as SVG.
//
// Dumb by design (D-10): all geometry comes precomputed from
// buildChartModel(); this component maps the render model to SVG elements
// and manages only UI state — window offset, tooltip, table toggle.
//
// Interaction (AGGREGATE_SPEC §5.6):
//   hover/focus a point → tooltip (date, total, subscales, alerts); mouse
//                         only — on touch a tap goes straight to the detail
//   click/Enter a point → 'point-selected' event (opens the detail panel)
//   layout              → measured from the card's width (chartDims), so a
//                         phone gets legible text and ≥ 44 px tap targets
//   arrow keys          → move focus across points within the chart
//   subscales           → under the chart, a toggle opens one small chart per
//                         subscale (two to a row), each on its own range and
//                         the shared time axis; closed by default (§5.1)
//   view switcher       → segmented control in the card header (D-16):
//                         גרף | מפת פריטים | טבלה — one view at a time;
//                         the table remains the primary screen-reader
//                         experience
//   export cluster      → העתקה button (primary, spec §6) + ייצוא menu
//                         holding PNG / SVG / the pid opt-in
//
// The SVG uses an explicit LTR coordinate system (time flows left-to-right)
// inside the RTL page; dir="ltr" isolates it from the page direction.

import { LitElement, html, svg, css, unsafeCSS } from 'lit';
import { clinicianCss } from '../../../clinician/styles/clinician-styles.js';
import { t, currentLang } from '../../../clinician/i18n/index.js';
import { LANGS } from '../../../shared/i18n/core.js';
import {
  buildChartModel, chartDims, subChartDims, totalRangeOptions, subscaleSeries,
  axisDateFormat, fullDateFormat,
} from './chart-model.js';
import { buildHeatmapModel } from './heatmap-model.js';
import { buildExportSvg, exportFilename, uniquePid } from './export-svg.js';
import { svgBlob, svgToPngBlob, triggerDownload, canCopyImage, copyPngToClipboard } from './export-image.js';

export class TrajectoryChart extends LitElement {
  static properties = {
    series:        { type: Object },   // { questionnaireId, title, points } from store.series()
    questionnaire: { type: Object },   // config questionnaire (interpretations, subscaleLabels) or undefined
    domain:        { type: Array },    // shared [start, end] x-domain across all charts (optional)
    _tooltip:      { state: true },    // { marker, x, y } in host px, or null
    _view:         { state: true },    // 'chart' | 'heatmap' | 'table' — one at a time (D-16)
    _exportPid:    { state: true },    // include pid on exported images (§6: opt-in, default off)
    _copied:       { state: true },    // transient "copied ✓" feedback on the copy button
    _width:        { state: true },    // content-box width in CSS px, 0 until measured
    _subsOpen:     { state: true },    // subscale small multiples shown (§5.1: closed by default)
  };

  static styles = [unsafeCSS(clinicianCss), css`
    :host {
      display: block;
      position: relative;
      font-family: var(--font-family, system-ui, sans-serif);
      background: var(--clin-card-bg, #fff);
      border: 1px solid var(--color-border, #e7e5e4);
      border-radius: var(--radius-md, 12px);
      box-shadow: var(--shadow-sm, none);
      padding: var(--space-md, 1rem);
    }

    /* ── Card header: title + view switcher + export cluster (D-16) ──────── */

    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-sm, .5rem);
      flex-wrap: wrap;
      margin-block-end: var(--space-sm, .5rem);
    }

    h3 {
      margin: 0;
      font-size: var(--font-size-md, 1rem);
      color: var(--color-text, #1c1917);
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-sm, .5rem);
    }

    .export-cluster {
      display: flex;
      align-items: center;
      gap: var(--space-xs, .25rem);
    }

    /* The ייצוא dropdown — a native <details> so it needs no JS to open,
       stays keyboard-accessible, and closes itself via _closeExportMenu(). */
    details.export-menu { position: relative; }

    details.export-menu summary { list-style: none; }
    details.export-menu summary::-webkit-details-marker { display: none; }

    details.export-menu .menu {
      position: absolute;
      inset-inline-end: 0;
      top: calc(100% + 4px);
      background: var(--clin-card-bg, #fff);
      border: 1px solid var(--color-border, #D5DAE2);
      border-radius: var(--radius-sm, 6px);
      box-shadow: var(--shadow-sm, 0 1px 3px rgba(0,0,0,0.07));
      padding: var(--space-xs, 4px);
      display: flex;
      flex-direction: column;
      min-inline-size: 150px;
      z-index: 3;
    }

    .menu button,
    .menu label.export-pid {
      display: flex;
      align-items: center;
      gap: .35rem;
      text-align: start;
      padding: .4rem .6rem;
      border: none;
      background: none;
      font-family: inherit;
      font-size: var(--font-size-sm, .875rem);
      color: var(--color-text, #162232);
      cursor: pointer;
      border-radius: 4px;
      white-space: nowrap;
    }

    .menu button:hover,
    .menu label.export-pid:hover { background: var(--color-selected-bg, #E4F6F8); }

    .menu label.export-pid {
      border-block-start: 1px solid var(--color-border, #D5DAE2);
      border-radius: 0 0 4px 4px;
      margin-block-start: 2px;
      color: var(--color-text-muted, #5E7080);
    }

    /* Bands sit behind the data at BAND_OPACITY (chart-model.js; the export
       uses the same value). Pastel severity fills glare on a dark surface —
       keep the hue as a hint rather than a floodlight. */
    .band { opacity: 0.45; }
    @media (prefers-color-scheme: dark) {
      .band { opacity: 0.16; }
    }

    /* ── Subscale small multiples (§5.1) ─────────────────────────────────── */

    .subs-toggle { margin-block-start: var(--space-sm, .5rem); }

    .subs {
      margin-block-start: var(--space-sm, .5rem);
      background: var(--clin-subs-bg, #F8F9FB);
      border-radius: 8px;
      padding: var(--space-sm, .5rem);
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-sm, .5rem);
    }
    .subs.one-col { grid-template-columns: minmax(0, 1fr); }

    .tile {
      background: var(--clin-card-bg, #fff);
      border: 1px solid var(--clin-tile-border, #E3E7ED);
      border-radius: var(--radius-sm, 6px);
      padding: 6px 10px 4px;
      min-inline-size: 0;
    }

    .tile-head {
      display: flex;
      align-items: baseline;
      gap: .5rem;
      flex-wrap: wrap;
      font-size: var(--font-size-sm, .875rem);
      color: var(--color-text, #162232);
    }
    .tile-head .range {
      font-size: .75rem;
      color: var(--color-text-muted, #546675);
      font-variant-numeric: tabular-nums;
    }

    svg {
      display: block;
      inline-size: 100%;
      block-size: auto;
    }

    .marker {
      cursor: pointer;
      outline: none;
    }

    .marker:focus {
      stroke: var(--clin-focus-stroke, #115e59);
      stroke-width: 3;
    }

    /* Invisible tap target over each marker — at least 44 CSS px across
       (less only where neighbouring points are closer than that). */
    .hit {
      fill: transparent;
      cursor: pointer;
    }

    .tooltip {
      position: absolute;
      transform: translate(-50%, calc(-100% - 10px));
      background: #1c1917;
      color: #fafaf9;
      border-radius: 6px;
      padding: .45rem .65rem;
      font-size: var(--font-size-sm, .8rem);
      line-height: 1.45;
      pointer-events: none;
      white-space: nowrap;
      z-index: 2;
      text-align: start;
    }

    .tooltip .tip-total { font-weight: 700; }
    .tooltip .tip-alert { color: #fca5a5; }
    .tooltip .tip-sub   { color: #d6d3d1; }

    .heatmap-scroll {
      overflow-x: auto;
      margin-block-start: var(--space-sm, .5rem);
    }

    table.heatmap {
      border-collapse: collapse;
      font-size: var(--font-size-sm, .8rem);
      inline-size: 100%;
      /* Equal-width session columns regardless of header content — auto
         layout would widen labelled columns over thinned (empty) ones. */
      table-layout: fixed;
    }

    /* The row-header column is the only fixed-width one (set on the thead
       corner cell, which fixed layout uses); session columns split the
       remainder equally. */
    table.heatmap thead th:first-child {
      inline-size: 280px;
    }

    table.heatmap th[scope='col'] {
      font-weight: var(--font-weight-medium, 500);
      color: var(--color-text-muted, #78716c);
      padding: .2rem 0;
      text-align: center;
      font-variant-numeric: tabular-nums;
      /* A date label may be wider than a compact column; it overflows
         symmetrically into its label-less neighbours, axis-style. */
      white-space: nowrap;
      overflow: visible;
    }

    table.heatmap th[scope='row'] {
      font-weight: var(--font-weight-normal, 400);
      color: var(--color-text-muted, #78716c);
      text-align: start;
      padding: .2rem .4rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    table.heatmap td.cell {
      text-align: center;
      padding: .25rem .5rem;
      min-inline-size: 34px;
      border: 2px solid var(--clin-card-bg, #fff);
      border-radius: 4px;
      font-variant-numeric: tabular-nums;
      /* Fixed dark ink: cell fills are light pastels in both color schemes. */
      color: var(--clin-heatmap-ink, #162232);
    }

    table.heatmap td.cell.empty {
      color: var(--color-text-muted, #78716c);
      background: none;
    }

    /* Compact mode: color chips instead of numbered cells. */
    table.heatmap.compact td.cell {
      min-inline-size: 10px;
      padding: 0;
      block-size: 22px;
      border-width: 1px;
    }

    table.heatmap.compact th[scope='col'] {
      font-size: .7rem;
      padding-inline: .1rem;
    }

    /* Narrow card (a phone): the item column gives up its fixed 280px and
       the cells their padding, so the session columns get the room. */
    table.heatmap.narrow thead th:first-child { inline-size: 42%; }
    /* In LTR the newest column sits at the card's edge; its label hangs
       inward instead of overflowing past it (an overflowing label ignores
       text-align, so it is pinned to the edge). */
    table.heatmap.narrow th.col-head.edge { position: relative; }
    table.heatmap.narrow th.col-head.edge > span { position: absolute; right: 0; top: .2rem; }
    table.heatmap.narrow th[scope='row'] { padding-inline: .2rem .3rem; }
    table.heatmap.narrow td.cell {
      padding: .25rem 0;
      min-inline-size: 0;
    }

    table {
      inline-size: 100%;
      border-collapse: collapse;
      margin-block-start: var(--space-sm, .5rem);
      font-size: var(--font-size-sm, .875rem);
    }

    th, td {
      text-align: start;
      padding: .35rem .5rem;
      border-block-end: 1px solid var(--color-border, #e7e5e4);
    }

    th {
      color: var(--color-text-muted, #78716c);
      font-weight: 600;
    }

    td.num { font-variant-numeric: tabular-nums; }

    /* Table rows and heatmap columns open the same session-detail panel as
       chart markers. The table row is the keyboard path (the heatmap is a
       visual scanning view — its sessions stay reachable via markers/table). */
    tr.session-row { cursor: pointer; }

    tr.session-row:hover td,
    tr.session-row:focus-visible td { background: var(--color-selected-bg, #E4F6F8); }

    tr.session-row:focus-visible {
      outline: 2px solid var(--color-border-focus, #2BB3C0);
      outline-offset: -2px;
    }

    table.heatmap th.col-head,
    table.heatmap td.cell { cursor: pointer; }

    table.heatmap th.col-head:hover { color: var(--color-text, #162232); }

    table.heatmap td.cell:hover {
      outline: 2px solid var(--color-accent, #2BB3C0);
      outline-offset: -2px;
    }
  `];

  constructor() {
    super();
    this.series = null;
    this.questionnaire = undefined;
    this.domain = undefined;
    this._tooltip = null;
    this._view = 'chart';
    this._exportPid = false;
    this._copied = false;
    this._width = 0;
    this._subsOpen = false;
    this._resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(([entry]) => {
        const w = Math.round(entry.contentRect.width);
        if (w !== this._width) this._width = w;
      })
      : null;
  }

  connectedCallback() {
    super.connectedCallback();
    this._resizeObserver?.observe(this);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._resizeObserver?.disconnect();
  }

  willUpdate(changed) {
    if (changed.has('series')) this._tooltip = null;
  }

  // ── Tooltip ────────────────────────────────────────────────────────────────

  _showTip(e, marker) {
    const r = e.currentTarget.getBoundingClientRect();
    const host = this.getBoundingClientRect();
    // From the target's centre, so the marker and its larger tap target
    // place the tooltip at the same spot.
    this._tooltip = {
      marker,
      x: r.x + r.width / 2 - host.x,
      y: r.y + r.height / 2 - host.y - 6,
    };
  }

  _hideTip() {
    this._tooltip = null;
  }

  // ── Keyboard ──────────────────────────────────────────────────────────────

  _onMarkerKeydown(e, index) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const markers = [...this.shadowRoot.querySelectorAll('.marker')];
      const next = markers[index + (e.key === 'ArrowRight' ? 1 : -1)];
      next?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this._select(e.currentTarget.__marker);
    }
  }

  _select(marker) {
    if (marker?.sessionId == null) return;
    this.dispatchEvent(new CustomEvent('point-selected', {
      detail: {
        sessionId: marker.sessionId,
        sessionKey: marker.sessionKey,
        questionnaireId: this.series.questionnaireId,
      },
      bubbles: true,
      composed: true,
    }));
  }

  // ── Export (AGGREGATE_SPEC §6) ─────────────────────────────────────────────

  // Copy to clipboard (primary), PNG or SVG download — all rendered
  // entirely in the browser. The export uses the same shared x-domain as
  // the on-screen chart, so the image shows exactly what the clinician saw.
  _buildExport(now) {
    return buildExportSvg({
      series: this.series,
      questionnaire: this.questionnaire,
      domain: this.domain,
      pid: this._exportPid ? uniquePid(this.series.points) : null,
      now,
    });
  }

  async _export(format) {
    this._closeExportMenu();
    const now = new Date();
    const { svg: doc, width, height } = this._buildExport(now);
    try {
      const blob = format === 'svg'
        ? svgBlob(doc)
        : await svgToPngBlob(doc, { width, height, scale: 2 });
      triggerDownload(blob, exportFilename(this.series.questionnaireId, now, format));
    } catch (err) {
      console.error('[aggregate] image export failed:', err);
    }
  }

  _closeExportMenu() {
    const menu = this.shadowRoot.querySelector('details.export-menu');
    if (menu) menu.open = false;
  }

  async _copy() {
    const { svg: doc, width, height } = this._buildExport(new Date());
    try {
      await copyPngToClipboard(doc, { width, height, scale: 2 });
      this._copied = true;
      clearTimeout(this._copiedTimer);
      this._copiedTimer = setTimeout(() => { this._copied = false; }, 1500);
    } catch (err) {
      console.error('[aggregate] clipboard copy failed:', err);
    }
  }

  _markerAria(k) {
    const parts = [`${k.label}: ${k.total}`];
    if (k.category) parts.push(k.category);
    if (k.baseline) parts.push(t('chart.baseline'));
    if (k.alerts.length) parts.push(t('chart.alerts', { n: k.alerts.length }));
    return parts.join(', ');
  }

  // ── Formatting ─────────────────────────────────────────────────────────────

  _subscaleLabel(id) {
    return this.questionnaire?.subscaleLabels?.[id] ?? id;
  }

  _formatValue(v) {
    if (v == null) return '—';
    return Number.isInteger(v) ? String(v) : Number(v).toFixed(1);
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  // The heatmap needs the config questionnaire; if it vanished (e.g. config
  // reload failed) fall back to the chart rather than an empty card.
  get _effectiveView() {
    if (this._view === 'heatmap' && !this.questionnaire) return 'chart';
    return this._view;
  }

  _renderViewSwitcher() {
    const views = [
      { id: 'chart', label: t('chart.chart') },
      ...(this.questionnaire ? [{ id: 'heatmap', label: t('chart.heatmap') }] : []),
      { id: 'table', label: t('chart.table') },
    ];
    return html`
      <div class="c-seg" role="group" aria-label=${t('chart.view')}>
        ${views.map(v => html`
          <button
            data-view=${v.id}
            aria-pressed=${this._effectiveView === v.id ? 'true' : 'false'}
            @click=${() => { this._view = v.id; this._closeExportMenu(); }}
          >${v.label}</button>
        `)}
      </div>
    `;
  }

  _renderExportCluster() {
    return html`
      <div class="export-cluster">
        ${canCopyImage() ? html`
          <button
            class="c-btn c-btn--sm ${this._copied ? 'c-btn--copied' : 'c-btn--secondary'} export-copy"
            @click=${() => this._copy()}
          >${this._copied ? t('chart.copied') : t('chart.copy')}</button>
        ` : ''}
        <details
          class="export-menu"
          @keydown=${(e) => { if (e.key === 'Escape') this._closeExportMenu(); }}
          @focusout=${(e) => {
            // Close when focus leaves the menu entirely (tab-out or click elsewhere).
            if (!e.currentTarget.contains(e.relatedTarget)) this._closeExportMenu();
          }}
        >
          <summary class="c-btn c-btn--sm c-btn--secondary">${t('chart.export')}</summary>
          <div class="menu">
            <button class="export-png" @click=${() => this._export('png')}>${t('chart.png')}</button>
            <button class="export-svg" @click=${() => this._export('svg')}>${t('chart.svg')}</button>
            ${uniquePid(this.series.points) != null ? html`
              <label class="export-pid">
                <input
                  type="checkbox"
                  .checked=${this._exportPid}
                  @change=${(e) => { this._exportPid = e.target.checked; }}
                >
                ${t('chart.includePid')}
              </label>
            ` : ''}
          </div>
        </details>
      </div>
    `;
  }

  render() {
    if (!this.series) return html``;
    const view = this._effectiveView;

    return html`
      <div class="head">
        <h3>${this.series.title}</h3>
        <div class="controls">
          ${this._renderViewSwitcher()}
          ${this._renderExportCluster()}
        </div>
      </div>

      ${view === 'chart' ? this._renderChart() : ''}
      ${view === 'heatmap' ? this._renderHeatmap() : ''}
      ${view === 'table' ? this._renderTable() : ''}
    `;
  }

  _renderChart() {
    const { scale, ...dims } = chartDims(this._width);
    const m = buildChartModel({
      points: this.series.points,
      interpretations: this.questionnaire?.interpretations,
      domain: this.domain,
      dims,
      dir: LANGS[currentLang()].dir,
      formatDate: axisDateFormat(currentLang(), LANGS[currentLang()].locale),
      ...totalRangeOptions(this.questionnaire),
    });
    const hitR = this._hitRadius(m.markers, scale);

    return html`
      <svg
        dir="ltr"
        viewBox="0 0 ${m.width} ${m.height}"
        role="img"
        aria-label=${t('chart.aria', { title: this.series.title })}
      >
        ${m.bands.map(b => svg`
          <rect class="band" x=${m.plot.x} y=${b.y} width=${m.plot.w} height=${b.h} fill=${b.fill}></rect>
          <text x=${b.labelX} y=${b.y + 11} text-anchor=${b.labelAnchor}
                direction=${m.dir} font-size="9" fill="var(--color-text-muted, #78716c)">${b.label}</text>
        `)}

        ${m.yTicks.map(t => svg`
          <line x1=${m.plot.x} y1=${t.y} x2=${m.plot.x + m.plot.w} y2=${t.y}
                stroke="var(--clin-grid, #00000014)" stroke-width="1"></line>
          <text x=${m.plot.x - 16} y=${t.y + 3} text-anchor="end"
                font-size="10" fill="var(--color-text-muted, #78716c)">${t.label}</text>
        `)}

        ${m.cutoffs.map(c => svg`
          <line x1=${m.plot.x} y1=${c.y} x2=${m.plot.x + m.plot.w} y2=${c.y}
                stroke="var(--clin-cutoff, #b45309)" stroke-width="1.5"></line>
          ${c.label ? svg`
            <text x=${c.labelX} y=${c.y - 4} text-anchor=${c.labelAnchor}
                  direction=${m.dir} font-size="9" fill="var(--clin-cutoff, #b45309)">${c.label}</text>
          ` : ''}
        `)}

        ${m.linePath ? svg`
          <path d=${m.linePath} fill="none" stroke="var(--color-primary, #1A9FAD)" stroke-width="2"
                stroke-linejoin="round" stroke-linecap="round"></path>
        ` : ''}

        <!-- Tap targets sit under the visible markers, so a marker still takes
             its own clicks and focus; the ring of space around it lands here. -->
        ${m.markers.map(k => svg`
          <circle class="hit" cx=${k.x} cy=${k.y} r=${hitR} aria-hidden="true"
                  @pointerenter=${(e) => { if (e.pointerType === 'mouse') this._showTip(e, k); }}
                  @pointerleave=${this._hideTip}
                  @click=${() => this._select(k)}></circle>
        `)}

        ${m.markers.map((k, i) => svg`
          ${k.alerts.length ? svg`
            <!-- Achromatic on purpose. The series line and the threshold already
                 spend the blue-yellow axis that survives protanopia and
                 deuteranopia (see --clin-alert-ring), so a red ring had nowhere
                 to sit — #b91c1c measured ΔE 6.1 from the threshold under
                 deuteranopia. The ring separates by LIGHTNESS instead, and is
                 doubled so it still reads as an alert rather than as the focus
                 state. Red is kept in the tooltip's alert text, which is never a
                 side-by-side discrimination. -->
            <circle cx=${k.x} cy=${k.y} r="8.5" fill="none"
                    stroke="var(--clin-alert-ring, #162232)" stroke-width="2.4" pointer-events="none"></circle>
            <circle cx=${k.x} cy=${k.y} r="11.5" fill="none"
                    stroke="var(--clin-alert-ring, #162232)" stroke-width="1" pointer-events="none"></circle>
          ` : ''}
          <circle class="marker" cx=${k.x} cy=${k.y} r=${k.baseline ? 6 : 4.5}
                  fill=${k.baseline ? 'var(--clin-card-bg, #ffffff)' : 'var(--color-primary, #1A9FAD)'}
                  stroke="var(--color-primary, #1A9FAD)" stroke-width=${k.baseline ? 2.5 : 0}
                  tabindex="0" role="button"
                  aria-label=${this._markerAria(k)}
                  .__marker=${k}
                  @pointerenter=${(e) => { if (e.pointerType === 'mouse') this._showTip(e, k); }}
                  @pointerleave=${this._hideTip}
                  @focus=${(e) => this._showTip(e, k)}
                  @blur=${this._hideTip}
                  @click=${() => this._select(k)}
                  @keydown=${(e) => this._onMarkerKeydown(e, i)}></circle>
        `)}


        ${m.xTicks.map(t => svg`
          <text x=${t.x} y=${m.plot.y + m.plot.h + 16} text-anchor="middle"
                font-size="10" fill="#78716c">${t.label}</text>
        `)}
      </svg>

      ${this._tooltip ? this._renderTooltip() : ''}
      ${this._renderSubscales()}
    `;
  }

  // Subscale small multiples: a toggle under the chart, then one tile per
  // subscale, two to a row (one on a narrow card). Each tile is its own
  // range and labels only its floor and ceiling; dotted guides mark the
  // sessions. Markers are not interactive — the table view and the detail
  // panel hold the numbers, and the tooltip on the total lists them too.
  _renderSubscales() {
    const subs = subscaleSeries(this.series.points, this.questionnaire);
    if (subs.length === 0) return '';
    const oneCol = this._width > 0 && this._width < 480;
    return html`
      <button
        class="c-btn c-btn--sm c-btn--secondary subs-toggle"
        aria-expanded=${this._subsOpen ? 'true' : 'false'}
        aria-controls="subs"
        @click=${() => { this._subsOpen = !this._subsOpen; }}
      >${this._subsOpen ? '▾' : '▸'} ${t('chart.subscales', { n: subs.length })}</button>
      ${this._subsOpen ? html`
        <div id="subs" class="subs ${oneCol ? 'one-col' : ''}">
          ${subs.map(sub => this._renderSubscaleTile(sub, oneCol))}
        </div>
      ` : ''}
    `;
  }

  _renderSubscaleTile(sub, oneCol) {
    // Tile content width: the card's, less the panel padding, the gap and
    // the tile's own padding and border.
    const tilePx = this._width > 0
      ? (oneCol ? this._width - 16 : (this._width - 16 - 8) / 2) - 22
      : 0;
    const dims = subChartDims(tilePx);
    const m = buildChartModel({
      points: sub.points,
      domain: this.domain,
      dims,
      dir: LANGS[currentLang()].dir,
      formatDate: axisDateFormat(currentLang(), LANGS[currentLang()].locale),
      range: sub.range,
      ceiling: sub.ceiling,
      sparseTicks: true,
    });
    const label = this._subscaleLabel(sub.id);
    const values = sub.points.map(p => this._formatValue(p.total)).join(', ');
    const s = 5;   // square marker side, viewBox units
    return html`
      <div class="tile">
        <div class="tile-head">
          <span>${label}</span>
          <span class="range"><bdi dir="ltr">${sub.range[0]}–${sub.range[1]}</bdi></span>
        </div>
        <svg dir="ltr" viewBox="0 0 ${m.width} ${m.height}" role="img"
             aria-label=${t('chart.subAria', { label, values })}>
          ${m.yTicks.map(tk => svg`
            <line x1=${m.plot.x} y1=${tk.y} x2=${m.plot.x + m.plot.w} y2=${tk.y}
                  stroke="var(--clin-grid, #00000014)" stroke-width="1"></line>
            <text x=${m.plot.x - 6} y=${tk.y + 3} text-anchor="end"
                  font-size="10" fill="var(--color-text-muted, #78716c)">${tk.label}</text>
          `)}
          ${m.markers.map(k => svg`
            <line x1=${k.x} y1=${m.plot.y} x2=${k.x} y2=${m.plot.y + m.plot.h}
                  stroke="var(--clin-guide, #0000001c)" stroke-width="1" stroke-dasharray="1 3"></line>
          `)}
          ${m.linePath ? svg`
            <path d=${m.linePath} fill="none" stroke="var(--clin-sub-ink, #44556A)" stroke-width="1.5"
                  stroke-linejoin="round" stroke-linecap="round"></path>
          ` : ''}
          ${m.markers.map(k => svg`
            <rect x=${k.x - s / 2} y=${k.y - s / 2} width=${s} height=${s}
                  fill=${k.baseline ? 'var(--clin-card-bg, #ffffff)' : 'var(--clin-sub-ink, #44556A)'}
                  stroke="var(--clin-sub-ink, #44556A)" stroke-width=${k.baseline ? 1.5 : 0}></rect>
          `)}
          ${m.xTicks.map(tk => svg`
            <text x=${tk.x} y=${m.plot.y + m.plot.h + 15} text-anchor="middle"
                  font-size="10" fill="var(--color-text-muted, #78716c)">${tk.label}</text>
          `)}
        </svg>
      </div>
    `;
  }

  // Tap-target radius in viewBox units: 22 CSS px (a 44 px target), shrunk
  // to half the closest gap between neighbours so targets never overlap,
  // but never below the visible marker.
  _hitRadius(markers, scale) {
    const want = 22 / scale;
    let gap = Infinity;
    for (let i = 1; i < markers.length; i++) {
      gap = Math.min(gap, Math.hypot(markers[i].x - markers[i - 1].x, markers[i].y - markers[i - 1].y));
    }
    return Math.max(6, Math.min(want, gap / 2));
  }

  // The per-item heatmap: which symptoms are moving. Rows = scored items in
  // questionnaire order, columns = all sessions, cell fill = answer as a
  // fraction of the item's max on the same warm ramp the bands use.
  // Past COMPACT_THRESHOLD sessions the cells drop their numbers and shrink
  // to color chips (values in tooltips) so a year of weekly sessions still
  // fits in the card without horizontal scrolling.
  _renderHeatmap() {
    const narrow = this._width > 0 && this._width < 600;
    let fit = {};
    if (narrow) {
      // Session columns share what the 42% item column leaves: numbers need
      // ~20px a column (single digits), a date label ~34px ("27.7"), or
      // ~64px with a month name ("14 Sept", room for the edge label to hang inward).
      const colsPx = this._width * 0.58;
      const count = this.series.points.length;
      fit = { compact: colsPx / Math.max(1, count) < 20, labelTarget: Math.max(2, Math.floor(colsPx / (currentLang() === 'he' ? 34 : 64))) };
    }
    const m = buildHeatmapModel({
      points: this.series.points,
      questionnaire: this.questionnaire,
      formatDate: axisDateFormat(currentLang(), LANGS[currentLang()].locale),
      ...fit,
    });
    if (!m.rows.length) return html``;
    // The table follows the page's direction (item texts read naturally,
    // labels on the start side), but time must flow left-to-right to match
    // the chart above (D-10). In RTL, DOM order renders right-to-left — so
    // there the columns render reversed: newest first in the DOM = rightmost
    // on screen. In LTR, DOM order already is time order.
    const rtl = LANGS[currentLang()].dir === 'rtl';
    const columns = rtl ? [...m.columns].reverse() : m.columns;
    const cells = (r) => (rtl ? [...r.cells].reverse() : r.cells);
    return html`
      <div class="heatmap-scroll">
        <table class="heatmap ${m.compact ? 'compact' : ''} ${narrow ? 'narrow' : ''}">
          <thead>
            <tr>
              <th scope="col"></th>
              ${columns.map((c, i) => html`
                <th scope="col" class="col-head ${!rtl && i === columns.length - 1 ? 'edge' : ''}" title=${c.label} @click=${() => this._select(c)}><span>${c.displayLabel}</span></th>
              `)}
            </tr>
          </thead>
          <tbody>
            ${m.rows.map(r => html`
              <tr>
                <th scope="row" title=${r.text}>${r.text}</th>
                ${cells(r).map((c, i) => c
                  ? html`<td class="cell" style="background:${c.fill}"
                         title="${columns[i].label} · ${c.value}"
                         @click=${() => this._select(columns[i])}>${m.compact ? '' : c.value}</td>`
                  : html`<td class="cell empty" title="${columns[i].label} · —"
                         @click=${() => this._select(columns[i])}>${m.compact ? '' : '—'}</td>`)}
              </tr>
            `)}
          </tbody>
        </table>
      </div>
    `;
  }

  _renderTooltip() {
    const { marker: k, x, y } = this._tooltip;
    return html`
      <div class="tooltip" style="left:${x}px; top:${y}px" role="status">
        <div>${k.label}${k.baseline ? ` · ${t('chart.baseline')}` : ''}</div>
        <div class="tip-total">${this._formatValue(k.total)}${k.category ? ` · ${k.category}` : ''}</div>
        ${Object.entries(k.subscales).map(([id, v]) => html`
          <div class="tip-sub">${this._subscaleLabel(id)}: ${this._formatValue(v)}</div>
        `)}
        ${k.alerts.map(a => html`<div class="tip-alert">⚠ ${a.message}</div>`)}
      </div>
    `;
  }

  // The table renders the *full* series (not just the visible window) —
  // it doubles as the numeric reference and the screen-reader experience.
  _renderTable() {
    const points = this.series.points;
    const subscaleIds = [...new Set(points.flatMap(p => Object.keys(p.subscales ?? {})))];
    const fmt = fullDateFormat(currentLang(), LANGS[currentLang()].locale);

    return html`
      <table>
        <thead>
          <tr>
            <th scope="col">${t('chart.date')}</th>
            <th scope="col">${t('chart.score')}</th>
            <th scope="col">${t('chart.category')}</th>
            ${subscaleIds.map(id => html`<th scope="col">${this._subscaleLabel(id)}</th>`)}
            <th scope="col">${t('chart.alertsCol')}</th>
          </tr>
        </thead>
        <tbody>
          ${points.map(p => html`
            <tr
              class="session-row"
              tabindex="0"
              aria-label=${t('chart.openSession', { date: fmt.format(p.date) })}
              @click=${() => this._select(p)}
              @keydown=${(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this._select(p); }
              }}
            >
              <td>${fmt.format(p.date)}</td>
              <td class="num">${this._formatValue(p.total)}</td>
              <td>${p.category ?? '—'}</td>
              ${subscaleIds.map(id => html`<td class="num">${this._formatValue(p.subscales?.[id])}</td>`)}
              <td>${p.alerts?.length ? p.alerts.map(a => a.message).join('; ') : '—'}</td>
            </tr>
          `)}
        </tbody>
      </table>
    `;
  }
}

customElements.define('trajectory-chart', TrajectoryChart);
