/**
 * Manages the plugin's viewport DOM, SVG element, pointer-drag panning,
 * cursor-anchored wheel zoom, partial-dataset banner, and floating toolbar.
 */

import { ANIMATION_FADE_MS, ANIMATION_MOVE_MS } from 'topola/core';
import { tr } from './i18n.js';

export interface ToolbarState {
  locale: string;
  showResetRoot: boolean;
  onResetRoot: () => void;
}

export interface ChartViewport {
  /** Ensures the DOM shell (`viewport`, `svg`, `toolbar`, `notice`) is mounted into `#app`. */
  ensureMounted(): void;
  /** Returns the chart `<svg>` element once mounted. */
  getSvg(): SVGSVGElement | null;
  /** Updates the cached chart dimensions reported by Topola's `onLayout`. */
  setChartSize(size: [number, number]): void;
  /** Returns the latest chart dimensions `[width, height]`. */
  getChartSize(): [number, number];
  /**
   * Positions the chart inside the viewport.
   * When `origin` is provided, centers on the root person at a comfortable zoom;
   * otherwise fits the full chart bounding box within the viewport.
   */
  fitToViewport(options?: { animate?: boolean; origin?: [number, number] }): void;
  /** Shows or hides the partial-neighborhood notice banner for bounded remote sources. */
  setPartialNotice(visible: boolean, locale: string): void;
  /** Renders the empty-state message inside the SVG. */
  renderEmpty(locale: string): void;
  /** Re-renders the bottom-right zoom/fit toolbar and contextual "Center on Selected" button. */
  renderToolbar(state: ToolbarState): void;
}

/** Creates the viewport controller managing pan/zoom transforms and overlay controls. */
export function createViewport(): ChartViewport {
  let svgEl: SVGSVGElement | null = null;
  let viewportEl: HTMLDivElement | null = null;
  let toolbarEl: HTMLDivElement | null = null;
  let noticeEl: HTMLDivElement | null = null;
  let noticeDismissed = false;

  let zoom = 1;
  let panX = 24;
  let panY = 24;
  let chartSize: [number, number] = [800, 600];

  /** Applies the current pan/zoom CSS transform, optionally synced to Topola's animation timing. */
  function applyTransform(options?: { animate?: boolean }) {
    if (!svgEl) return;
    if (options?.animate) {
      svgEl.style.transition = `transform ${ANIMATION_MOVE_MS}ms ease-in-out ${ANIMATION_FADE_MS}ms`;
    } else {
      svgEl.style.transition = 'none';
    }
    svgEl.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  }

  /** Lazily mounts the viewport DOM shell, SVG container, and pan/zoom pointer/wheel listeners into `#app`. */
  function ensureMounted() {
    const app = document.getElementById('app');
    if (!app || viewportEl) return;

    app.innerHTML = '';
    app.style.cssText =
      'position:relative;width:100%;height:100%;overflow:hidden;background:#f8fafc;user-select:none;';

    noticeEl = document.createElement('div');
    noticeEl.style.cssText =
      'display:none;position:absolute;top:10px;left:12px;z-index:10;align-items:center;gap:8px;max-width:min(520px,calc(100% - 24px));background:#fef3c7;border:1px solid #f59e0b;color:#78350f;padding:6px 10px 6px 12px;border-radius:8px;font-size:12px;line-height:1.35;box-shadow:0 1px 3px rgba(0,0,0,0.08);';
    app.appendChild(noticeEl);

    toolbarEl = document.createElement('div');
    toolbarEl.style.cssText =
      'position:absolute;bottom:14px;right:14px;z-index:10;display:flex;gap:6px;align-items:center;background:rgba(255,255,255,0.95);border:1px solid #e2e8f0;padding:6px;border-radius:10px;box-shadow:0 4px 12px rgba(15,23,42,0.08);';
    app.appendChild(toolbarEl);

    viewportEl = document.createElement('div');
    viewportEl.style.cssText =
      'width:100%;height:100%;cursor:grab;overflow:hidden;position:relative;';
    app.appendChild(viewportEl);

    svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.id = 'topola-chart';
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', tr('en').chartAriaLabel);
    svgEl.style.cssText = 'transform-origin:0 0;display:block;overflow:visible;';
    viewportEl.appendChild(svgEl);

    // Panning via pointer drag (ignore clicks on interactive controls/cards/expanders)
    let dragging = false;
    let startX = 0;
    let startY = 0;
    viewportEl.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('button,.person-region,.expander')) return;
      dragging = true;
      startX = e.clientX - panX;
      startY = e.clientY - panY;
      viewportEl!.style.cursor = 'grabbing';
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      panX = e.clientX - startX;
      panY = e.clientY - startY;
      applyTransform();
    });
    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      if (viewportEl) viewportEl.style.cursor = 'grab';
    });

    // Cursor-anchored wheel zoom: keep the chart point under the mouse pointer fixed
    viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        const nextZoom = Math.min(3, Math.max(0.15, zoom * factor));
        const rect = viewportEl!.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        panX = mx - ((mx - panX) / zoom) * nextZoom;
        panY = my - ((my - panY) / zoom) * nextZoom;
        zoom = nextZoom;
        applyTransform();
      },
      { passive: false },
    );
  }

  /** Centers on `origin` at a comfortable zoom, or fits the full chart bounding box inside the viewport. */
  function fitToViewport(options?: { animate?: boolean; origin?: [number, number] }) {
    if (!viewportEl) return;
    const vw = viewportEl.clientWidth || 800;
    const vh = viewportEl.clientHeight || 600;
    const [cw, ch] = chartSize;
    if (cw <= 0 || ch <= 0) return;

    if (options?.origin) {
      // Center on layout.origin (root person) while keeping current comfortable zoom (like topola-viewer)
      const [ox, oy] = options.origin;
      const minFit = Math.min(1, Math.min((vw - 48) / cw, (vh - 48) / ch));
      zoom = Math.max(minFit, Math.min(zoom, 1.5));
      if (cw * zoom <= vw - 32) {
        panX = (vw - cw * zoom) / 2;
      } else {
        panX = vw / 2 - ox * zoom;
      }
      if (ch * zoom <= vh - 32) {
        panY = (vh - ch * zoom) / 2;
      } else {
        panY = vh / 2 - oy * zoom;
      }
    } else {
      const scale = Math.min(1, Math.min((vw - 48) / cw, (vh - 48) / ch));
      zoom = Math.max(0.2, scale);
      panX = Math.max(24, (vw - cw * zoom) / 2);
      panY = Math.max(24, (vh - ch * zoom) / 2);
    }
    applyTransform({ animate: options?.animate });
  }

  /** Shows or hides the top-left partial-dataset banner for bounded remote data sources (with dismiss button). */
  function setPartialNotice(visible: boolean, locale: string) {
    if (!noticeEl) return;
    if (!visible || noticeDismissed) {
      noticeEl.style.display = 'none';
      return;
    }
    const s = tr(locale);
    noticeEl.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = s.partialNotice;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = s.dismissNotice;
    closeBtn.setAttribute('aria-label', s.dismissNotice);
    closeBtn.style.cssText =
      'border:0;background:transparent;color:#92400e;font-size:16px;line-height:1;padding:0 2px;cursor:pointer;flex-shrink:0;border-radius:4px;';
    closeBtn.onclick = () => {
      noticeDismissed = true;
      if (noticeEl) noticeEl.style.display = 'none';
    };
    noticeEl.appendChild(textSpan);
    noticeEl.appendChild(closeBtn);
    noticeEl.style.display = 'flex';
  }

  /** Renders a localized empty-state placeholder inside the SVG when there are no individuals to display. */
  function renderEmpty(locale: string) {
    if (!svgEl) return;
    svgEl.innerHTML = `<text x="24" y="40" fill="#64748b" font-size="14">${tr(locale).empty}</text>`;
  }

  /** Re-renders the bottom-right zoom/fit buttons and optional re-root control, and syncs localized ARIA labels. */
  function renderToolbar({ locale, showResetRoot, onResetRoot }: ToolbarState) {
    if (!toolbarEl) return;
    const s = tr(locale);
    svgEl?.setAttribute('aria-label', s.chartAriaLabel);
    toolbarEl.innerHTML = '';

    const btnStyle =
      'border:1px solid #cbd5e1;background:#fff;color:#0f172a;padding:4px 9px;border-radius:6px;font-size:12px;cursor:pointer;font-weight:500;';

    if (showResetRoot) {
      const rootBtn = document.createElement('button');
      rootBtn.textContent = s.resetRoot;
      rootBtn.style.cssText = btnStyle + 'background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;';
      rootBtn.onclick = onResetRoot;
      toolbarEl.appendChild(rootBtn);
    }

    const minusBtn = document.createElement('button');
    minusBtn.textContent = '−';
    minusBtn.title = s.zoomOut;
    minusBtn.setAttribute('aria-label', s.zoomOut);
    minusBtn.style.cssText = btnStyle;
    minusBtn.onclick = () => {
      zoom = Math.max(0.15, zoom * 0.85);
      applyTransform();
    };
    toolbarEl.appendChild(minusBtn);

    const fitBtn = document.createElement('button');
    fitBtn.textContent = s.fitView;
    fitBtn.style.cssText = btnStyle;
    fitBtn.onclick = () => fitToViewport({ animate: true });
    toolbarEl.appendChild(fitBtn);

    const plusBtn = document.createElement('button');
    plusBtn.textContent = '+';
    plusBtn.title = s.zoomIn;
    plusBtn.setAttribute('aria-label', s.zoomIn);
    plusBtn.style.cssText = btnStyle;
    plusBtn.onclick = () => {
      zoom = Math.min(3, zoom * 1.18);
      applyTransform();
    };
    toolbarEl.appendChild(plusBtn);
  }

  return {
    ensureMounted,
    getSvg: () => svgEl,
    setChartSize: (size) => {
      chartSize = size;
    },
    getChartSize: () => chartSize,
    fitToViewport,
    setPartialNotice,
    renderEmpty,
    renderToolbar,
  };
}
