/**
 * Manages the plugin's viewport DOM, SVG element, pointer-drag panning,
 * cursor-anchored wheel zoom, ResizeObserver auto-fit, partial-dataset banner,
 * bottom-left selection pill, and bottom-right floating toolbar.
 */

import type { ThemeMode } from '@oaksjs/plugin';
import {
  applyOaksTheme,
  createCanvasToolbar,
  createEmptyState,
  createNoticeBanner,
  createSelectionPill,
  injectStyle,
  type CanvasToolbarHandle,
  type EmptyStateHandle,
  type NoticeBannerHandle,
  type SelectionPillHandle,
} from '@oaksjs/plugin/helpers';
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

const DRAG_THRESHOLD_PX = 3;

const VIEWPORT_CSS = `#app {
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
[data-theme="dark"] .oaks-pill-btn:hover {
  color: #0f172a;
}
@media (max-width: 420px) {
  .oaks-selection-pill {
    bottom: 60px;
    max-width: calc(100% - 28px);
    overflow: hidden;
  }
}
`;

/** Creates the viewport controller managing pan/zoom transforms and overlay controls. */
export function createViewport(): ChartViewport {
  let svgEl: SVGSVGElement | null = null;
  let viewportEl: HTMLDivElement | null = null;
  let toolbar: CanvasToolbarHandle | null = null;
  let pill: SelectionPillHandle | null = null;
  let notice: NoticeBannerHandle | null = null;
  let emptyState: EmptyStateHandle | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let currentTheme: ThemeMode = 'light';

  let zoom = 1;
  let panX = 24;
  let panY = 24;
  let chartSize: [number, number] = [800, 600];
  let hasChart = false;
  let hasUserZoomed = false;
  let lastOrigin: [number, number] | undefined;
  let lastFocusPoint: [number, number] | undefined;

  let dragging = false;
  let hasDraggedPastThreshold = false;
  let downClientX = 0;
  let downClientY = 0;
  let startX = 0;
  let startY = 0;

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    if (!hasDraggedPastThreshold) {
      if (Math.hypot(e.clientX - downClientX, e.clientY - downClientY) < DRAG_THRESHOLD_PX) {
        return;
      }
      hasDraggedPastThreshold = true;
      hasUserZoomed = true;
      viewportEl?.classList.add('is-dragging');
    }
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    applyTransform();
  };

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    hasDraggedPastThreshold = false;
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
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    applyOaksTheme(currentTheme);
  }

  /** Lazily mounts the viewport DOM shell, SVG container, and pan/zoom pointer/wheel listeners into `#app`. */
  function ensureMounted() {
    const app = document.getElementById('app');
    if (!app || viewportEl) return;

    // Ensure standard OAKS theme CSS is injected first so plugin overrides take precedence
    applyOaksTheme(currentTheme);
    injectStyle(VIEWPORT_CSS, 'topola-oaks-styles');

    app.replaceChildren();

    const defaultStrings = tr('en');
    notice = createNoticeBanner();
    emptyState = createEmptyState();
    pill = createSelectionPill();
    toolbar = createCanvasToolbar({
      labels: {
        zoomOut: defaultStrings.zoomOut,
        zoomFit: defaultStrings.fitView,
        zoomIn: defaultStrings.zoomIn,
      },
      onZoomOut: () => zoomCenter(0.85),
      onFit: () => {
        hasUserZoomed = false;
        fitToViewport({ animate: true });
      },
      onZoomIn: () => zoomCenter(1.18),
    });

    viewportEl = document.createElement('div');
    viewportEl.className = 'topola-viewport';

    svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.id = 'topola-chart';
    svgEl.setAttribute('role', 'img');
    svgEl.setAttribute('aria-label', defaultStrings.chartAriaLabel);
    viewportEl.appendChild(svgEl);

    app.append(viewportEl, emptyState.element, notice.element, pill.element, toolbar.element);

    // Panning via primary-button pointer drag (ignore clicks on interactive controls/cards/expanders)
    viewportEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement)?.closest('button,.person-region,.expander')) return;
      dragging = true;
      hasDraggedPastThreshold = false;
      downClientX = e.clientX;
      downClientY = e.clientY;
      startX = e.clientX - panX;
      startY = e.clientY - panY;
    });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);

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
    if (!notice) return;
    if (!visible || notice.isDismissed()) {
      notice.hide();
      return;
    }
    const s = tr(locale);
    notice.show(s.partialNotice, s.dismissNotice);
  }

  /** Shows the centered empty-state overlay and clears SVG contents. */
  function renderEmpty(locale: string) {
    hasChart = false;
    svgEl?.replaceChildren();
    emptyState?.show(tr(locale).empty);
  }

  function clearEmpty() {
    hasChart = true;
    emptyState?.hide();
  }

  /** Updates bottom-right zoom/fit labels and bottom-left selection pill. */
  function renderChrome({ locale, selectedName, showResetRoot, onResetRoot }: SelectionPillState) {
    const s = tr(locale);
    svgEl?.setAttribute('aria-label', s.chartAriaLabel);

    toolbar?.setLabels({
      zoomOut: s.zoomOut,
      zoomFit: s.fitView,
      zoomIn: s.zoomIn,
    });

    if (!pill) return;
    if (!showResetRoot || !selectedName) {
      pill.update(null);
      return;
    }
    pill.update({
      label: selectedName,
      actionLabel: s.resetRoot,
      onAction: onResetRoot,
    });
  }

  function destroy() {
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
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
