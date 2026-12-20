/**
 * Manages the plugin's viewport DOM, SVG element, pointer-drag panning,
 * cursor-anchored wheel zoom, ResizeObserver auto-fit, partial-dataset banner,
 * bottom-left selection pill, and bottom-right floating toolbar.
 */

import type { ThemeMode } from '@oaksjs/plugin';
import { ANIMATION_FADE_MS, ANIMATION_MOVE_MS } from 'topola/core';
import { tr } from './i18n.js';

export interface SelectionPillState {
  locale: string;
  selectedName: string | null;
  showResetRoot: boolean;
  onResetRoot: () => void;
}

export interface ChartViewport {
  /** Ensures the DOM shell (`viewport`, `svg`, `toolbar`, `pill`, `notice`, `empty`) is mounted into `#app`. */
  ensureMounted(): void;
  /** Applies the active light/dark theme tokens to the document. */
  setTheme(theme: ThemeMode): void;
  /** Returns the chart `<svg>` element once mounted. */
  getSvg(): SVGSVGElement | null;
  /** Updates the cached chart dimensions reported by Topola's `onLayout`. */
  setChartSize(size: [number, number]): void;
  /** Returns the latest chart dimensions `[width, height]`. */
  getChartSize(): [number, number];
  /** Resets the user-zoomed flag so the next resize or layout auto-fits the viewport. */
  resetZoomFlag(): void;
  /**
   * Positions the chart inside the viewport.
   * When `focus` or `origin` is provided, centers on that point at a comfortable zoom;
   * otherwise fits the full chart bounding box within the viewport.
   */
  fitToViewport(options?: {
    animate?: boolean;
    origin?: [number, number];
    focus?: [number, number];
  }): void;
  /**
   * Adjusts pan offsets when a non-reset layout shifts `layout.origin` (e.g. background
   * portrait loading or expander toggles) so the visible region stays anchored in place.
   */
  compensateOriginShift(
    nextOrigin: [number, number],
    options?: { animate?: boolean; focus?: [number, number] },
  ): void;
  /** Smoothly recenters the viewport on the last root focus point. */
  recenter(options?: { animate?: boolean }): void;
  /** Shows or hides the partial-neighborhood notice banner for bounded remote sources. */
  setPartialNotice(visible: boolean, locale: string): void;
  /** Shows or hides the centered empty-state overlay. */
  renderEmpty(locale: string): void;
  /** Hides the empty-state overlay when a chart is rendered. */
  clearEmpty(): void;
  /** Updates the bottom-right zoom/fit toolbar labels and bottom-left selection pill. */
  renderChrome(state: SelectionPillState): void;
  /** Cleans up observers and global listeners on plugin teardown. */
  destroy(): void;
}

const VIEWPORT_CSS = `:root {
  color-scheme: light;
  --oaks-bg: #ffffff;
  --oaks-canvas: #f8fafc;
  --oaks-surface: rgba(255, 255, 255, 0.94);
  --oaks-surface-hover: #f1f5f9;
  --oaks-text: #0f172a;
  --oaks-text-muted: #64748b;
  --oaks-border: #e2e8f0;
  --oaks-border-strong: #cbd5e1;
  --oaks-accent: #2563eb;
  --oaks-accent-soft: rgba(37, 99, 235, 0.14);
  --oaks-accent-text: #1d4ed8;
  --oaks-shadow: 0 2px 12px rgba(15, 23, 42, 0.1);
  --oaks-info-bg: #eff6ff;
  --oaks-info-border: #bfdbfe;
  --oaks-info-text: #1e40af;
  --oaks-radius: 8px;
}
[data-theme="dark"] {
  color-scheme: dark;
  --oaks-bg: #0f172a;
  --oaks-canvas: #0f172a;
  --oaks-surface: rgba(30, 41, 59, 0.94);
  --oaks-surface-hover: #334155;
  --oaks-text: #f1f5f9;
  --oaks-text-muted: #94a3b8;
  --oaks-border: #334155;
  --oaks-border-strong: #475569;
  --oaks-accent: #60a5fa;
  --oaks-accent-soft: rgba(96, 165, 250, 0.2);
  --oaks-accent-text: #93c5fd;
  --oaks-shadow: 0 2px 14px rgba(0, 0, 0, 0.45);
  --oaks-info-bg: #172554;
  --oaks-info-border: #1d4ed8;
  --oaks-info-text: #bfdbfe;
}
#app {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--oaks-canvas);
  color: var(--oaks-text);
  user-select: none;
}
.topola-viewport {
  width: 100%;
  height: 100%;
  cursor: grab;
  overflow: hidden;
  position: relative;
}
.topola-viewport.is-dragging {
  cursor: grabbing;
}
#topola-chart {
  transform-origin: 0 0;
  display: block;
  overflow: visible;
}
[data-theme="dark"] #topola-chart .link {
  stroke: #64748b;
}
#topola-chart .person-region.oaks-selected > rect,
#topola-chart .person-region.oaks-selected .border {
  stroke: var(--oaks-accent) !important;
  stroke-width: 3px !important;
}
.oaks-empty {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  font-size: 14px;
  color: var(--oaks-text-muted);
  pointer-events: none;
}
.oaks-empty[hidden],
.oaks-notice[hidden],
.oaks-selection-pill[hidden] {
  display: none !important;
}
.oaks-notice {
  position: absolute;
  top: 12px;
  left: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(520px, calc(100% - 28px));
  padding: 6px 10px 6px 12px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-info-bg);
  border: 1px solid var(--oaks-info-border);
  color: var(--oaks-info-text);
  font-size: 12px;
  line-height: 1.35;
  box-shadow: var(--oaks-shadow);
}
.oaks-notice-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 16px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  cursor: pointer;
  flex-shrink: 0;
}
.oaks-notice-close:hover {
  background: rgba(128, 128, 128, 0.18);
}
.oaks-selection-pill {
  position: absolute;
  left: 14px;
  bottom: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(380px, calc(100% - 150px));
  padding: 6px 10px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-surface);
  border: 1px solid var(--oaks-border-strong);
  box-shadow: var(--oaks-shadow);
  color: var(--oaks-text);
  font-size: 12.5px;
}
.oaks-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.oaks-pill-btn {
  flex: 0 0 auto;
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid var(--oaks-accent);
  background: var(--oaks-accent-soft);
  color: var(--oaks-accent-text);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.oaks-pill-btn:hover {
  background: var(--oaks-accent);
  color: #ffffff;
}
.oaks-toolbar {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: var(--oaks-radius);
  background: var(--oaks-surface);
  border: 1px solid var(--oaks-border-strong);
  box-shadow: var(--oaks-shadow);
}
.oaks-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--oaks-text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.oaks-toolbar-btn:hover {
  background: var(--oaks-surface-hover);
}
.oaks-toolbar-btn:focus-visible,
.oaks-pill-btn:focus-visible,
.oaks-notice-close:focus-visible {
  outline: 2px solid var(--oaks-accent);
  outline-offset: 1px;
}
`;

/** Creates the viewport controller managing pan/zoom transforms and overlay controls. */
export function createViewport(): ChartViewport {
  let svgEl: SVGSVGElement | null = null;
  let viewportEl: HTMLDivElement | null = null;
  let toolbarEl: HTMLDivElement | null = null;
  let pillEl: HTMLDivElement | null = null;
  let noticeEl: HTMLDivElement | null = null;
  let emptyEl: HTMLDivElement | null = null;
  let outBtn: HTMLButtonElement | null = null;
  let fitBtn: HTMLButtonElement | null = null;
  let inBtn: HTMLButtonElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let noticeDismissed = false;

  let zoom = 1;
  let panX = 24;
  let panY = 24;
  let chartSize: [number, number] = [800, 600];
  let hasChart = false;
  let hasUserZoomed = false;
  let lastOrigin: [number, number] | undefined;
  let lastFocusPoint: [number, number] | undefined;

  let dragging = false;
  let startX = 0;
  let startY = 0;

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    hasUserZoomed = true;
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    applyTransform();
  };

  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    viewportEl?.classList.remove('is-dragging');
  };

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

  /** Zooms around a specific viewport point `(cx, cy)`. */
  function zoomAt(factor: number, cx: number, cy: number) {
    const nextZoom = Math.min(3, Math.max(0.15, zoom * factor));
    panX = cx - ((cx - panX) / zoom) * nextZoom;
    panY = cy - ((cy - panY) / zoom) * nextZoom;
    zoom = nextZoom;
    hasUserZoomed = true;
    applyTransform();
  }

  /** Zooms around the center of the viewport. */
  function zoomCenter(factor: number) {
    const vw = viewportEl?.clientWidth || 800;
    const vh = viewportEl?.clientHeight || 600;
    zoomAt(factor, vw / 2, vh / 2);
  }

  function setTheme(theme: ThemeMode) {
    const mode: ThemeMode = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
  }

  /** Lazily mounts the viewport DOM shell, SVG container, and pan/zoom pointer/wheel listeners into `#app`. */
  function ensureMounted() {
    const app = document.getElementById('app');
    if (!app || viewportEl) return;

    if (!document.getElementById('topola-oaks-styles')) {
      const style = document.createElement('style');
      style.id = 'topola-oaks-styles';
      style.textContent = VIEWPORT_CSS;
      document.head.appendChild(style);
    }

    app.replaceChildren();

    noticeEl = document.createElement('div');
    noticeEl.className = 'oaks-notice';
    noticeEl.setAttribute('role', 'status');
    noticeEl.hidden = true;

    emptyEl = document.createElement('div');
    emptyEl.className = 'oaks-empty';
    emptyEl.hidden = true;

    pillEl = document.createElement('div');
    pillEl.className = 'oaks-selection-pill';
    pillEl.hidden = true;

    toolbarEl = document.createElement('div');
    toolbarEl.className = 'oaks-toolbar';

    outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'oaks-toolbar-btn';
    outBtn.textContent = '−';
    outBtn.onclick = () => zoomCenter(0.85);

    fitBtn = document.createElement('button');
    fitBtn.type = 'button';
    fitBtn.className = 'oaks-toolbar-btn';
    fitBtn.textContent = '⤢';
    fitBtn.onclick = () => {
      hasUserZoomed = false;
      fitToViewport({ animate: true });
    };

    inBtn = document.createElement('button');
    inBtn.type = 'button';
    inBtn.className = 'oaks-toolbar-btn';
    inBtn.textContent = '+';
    inBtn.onclick = () => zoomCenter(1.18);

    toolbarEl.append(outBtn, fitBtn, inBtn);

    viewportEl = document.createElement('div');
    viewportEl.className = 'topola-viewport';

    svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.id = 'topola-chart';
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', tr('en').chartAriaLabel);
    viewportEl.appendChild(svgEl);

    app.append(viewportEl, emptyEl, noticeEl, pillEl, toolbarEl);

    // Panning via pointer drag (ignore clicks on interactive controls/cards/expanders)
    viewportEl.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('button,.person-region,.expander')) return;
      dragging = true;
      startX = e.clientX - panX;
      startY = e.clientY - panY;
      viewportEl!.classList.add('is-dragging');
    });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    // Cursor-anchored wheel zoom
    viewportEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        const rect = viewportEl!.getBoundingClientRect();
        zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!hasUserZoomed && hasChart) {
          fitToViewport({ animate: false, origin: lastOrigin, focus: lastFocusPoint });
        }
      });
      resizeObserver.observe(viewportEl);
    }
  }

  /** Centers on `focus`/`origin` at a comfortable zoom, or fits the full chart bounding box inside the viewport. */
  function fitToViewport(options?: {
    animate?: boolean;
    origin?: [number, number];
    focus?: [number, number];
  }) {
    if (!viewportEl) return;
    const vw = viewportEl.clientWidth || 800;
    const vh = viewportEl.clientHeight || 600;
    const [cw, ch] = chartSize;
    if (cw <= 0 || ch <= 0) return;

    if (options?.origin) {
      lastOrigin = options.origin;
    }
    const target = options?.focus ?? options?.origin;
    if (target) {
      lastFocusPoint = target;
      const [fx, fy] = target;
      const minFit = Math.min(1, Math.min((vw - 48) / cw, (vh - 48) / ch));
      zoom = Math.max(minFit, Math.min(zoom, 1.5));
      panX = cw * zoom <= vw - 32 ? (vw - cw * zoom) / 2 : vw / 2 - fx * zoom;
      panY = ch * zoom <= vh - 32 ? (vh - ch * zoom) / 2 : vh / 2 - fy * zoom;
    } else {
      lastFocusPoint = undefined;
      const scale = Math.min(1, Math.min((vw - 48) / cw, (vh - 48) / ch));
      zoom = Math.max(0.2, scale);
      panX = Math.max(24, (vw - cw * zoom) / 2);
      panY = Math.max(24, (vh - ch * zoom) / 2);
    }
    applyTransform({ animate: options?.animate });
  }

  /** Shifts pan offsets to cancel a `layout.origin` delta on non-reset layouts. */
  function compensateOriginShift(
    nextOrigin: [number, number],
    options?: { animate?: boolean; focus?: [number, number] },
  ) {
    if (!lastOrigin) {
      lastOrigin = nextOrigin;
      if (options?.focus) lastFocusPoint = options.focus;
      return;
    }
    const dx = lastOrigin[0] - nextOrigin[0];
    const dy = lastOrigin[1] - nextOrigin[1];
    lastOrigin = nextOrigin;
    if (options?.focus) {
      lastFocusPoint = options.focus;
    } else if (lastFocusPoint && (dx !== 0 || dy !== 0)) {
      lastFocusPoint = [lastFocusPoint[0] - dx, lastFocusPoint[1] - dy];
    }
    if (dx === 0 && dy === 0) return;
    panX += dx * zoom;
    panY += dy * zoom;
    applyTransform({ animate: options?.animate });
  }

  /** Recenters on the last root focus point if known. */
  function recenter(options?: { animate?: boolean }) {
    const target = lastFocusPoint ?? lastOrigin;
    if (!target) return;
    fitToViewport({ animate: options?.animate, origin: lastOrigin, focus: target });
  }

  /** Shows or hides the top-left partial-dataset banner for bounded remote data sources (with dismiss button). */
  function setPartialNotice(visible: boolean, locale: string) {
    if (!noticeEl) return;
    if (!visible || noticeDismissed) {
      noticeEl.hidden = true;
      return;
    }
    const s = tr(locale);
    noticeEl.replaceChildren();
    const textSpan = document.createElement('span');
    textSpan.textContent = s.partialNotice;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'oaks-notice-close';
    closeBtn.textContent = '×';
    closeBtn.title = s.dismissNotice;
    closeBtn.setAttribute('aria-label', s.dismissNotice);
    closeBtn.onclick = () => {
      noticeDismissed = true;
      if (noticeEl) noticeEl.hidden = true;
    };
    noticeEl.append(textSpan, closeBtn);
    noticeEl.hidden = false;
  }

  /** Shows the centered empty-state overlay and clears SVG contents. */
  function renderEmpty(locale: string) {
    hasChart = false;
    svgEl?.replaceChildren();
    if (emptyEl) {
      emptyEl.textContent = tr(locale).empty;
      emptyEl.hidden = false;
    }
  }

  function clearEmpty() {
    hasChart = true;
    if (emptyEl) emptyEl.hidden = true;
  }

  /** Updates bottom-right zoom/fit labels and bottom-left selection pill. */
  function renderChrome({ locale, selectedName, showResetRoot, onResetRoot }: SelectionPillState) {
    const s = tr(locale);
    svgEl?.setAttribute('aria-label', s.chartAriaLabel);

    if (outBtn) {
      outBtn.title = s.zoomOut;
      outBtn.setAttribute('aria-label', s.zoomOut);
    }
    if (fitBtn) {
      fitBtn.title = s.fitView;
      fitBtn.setAttribute('aria-label', s.fitView);
    }
    if (inBtn) {
      inBtn.title = s.zoomIn;
      inBtn.setAttribute('aria-label', s.zoomIn);
    }

    if (!pillEl) return;
    if (!showResetRoot || !selectedName) {
      pillEl.hidden = true;
      pillEl.replaceChildren();
      return;
    }

    pillEl.replaceChildren();
    const labelEl = document.createElement('span');
    labelEl.className = 'oaks-pill-label';
    labelEl.textContent = selectedName;
    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.className = 'oaks-pill-btn';
    rootBtn.textContent = s.resetRoot;
    rootBtn.onclick = onResetRoot;
    pillEl.append(labelEl, rootBtn);
    pillEl.hidden = false;
  }

  function destroy() {
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
  }

  return {
    ensureMounted,
    setTheme,
    getSvg: () => svgEl,
    setChartSize: (size) => {
      chartSize = size;
    },
    getChartSize: () => chartSize,
    resetZoomFlag: () => {
      hasUserZoomed = false;
    },
    fitToViewport,
    compensateOriginShift,
    recenter,
    setPartialNotice,
    renderEmpty,
    clearEmpty,
    renderChrome,
    destroy,
  };
}
