/**
 * Manages the plugin's viewport DOM, SVG element, pointer-drag panning,
 * cursor-anchored wheel zoom, ResizeObserver auto-fit, partial-dataset banner,
 * bottom-left selection pill, and bottom-right floating toolbar.
 */

import type { ThemeMode } from '@oaksjs/plugin';
import { createSvgViewport } from '@oaksjs/plugin/helpers';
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
  setPartialNotice(visible: boolean, locale: string, limited: boolean): void;
  /** Shows a dismissible in-pane query error notice while keeping the existing chart interactive. */
  setErrorNotice(locale: string): void;
  /** Resets the user-dismissed state of the notice banner so new errors or dataset notices display. */
  resetNoticeDismissed(): void;
  /** Shows or hides the centered empty-state overlay. */
  renderEmpty(locale: string, message?: string): void;
  /** Shows the centered empty-state overlay with a localized query error message. */
  renderError(locale: string): void;
  /** Hides the empty-state overlay when a chart is rendered. */
  clearEmpty(): void;
  /** Updates the bottom-right zoom/fit toolbar labels and bottom-left selection pill. */
  renderChrome(state: SelectionPillState): void;
  /** Cleans up observers and global listeners on plugin teardown. */
  destroy(): void;
}

const TOPOLA_EXTRA_CSS = `#topola-chart .person-region.oaks-selected .frame {
  stroke: var(--oaks-selection, #0f172a) !important;
  stroke-width: 3.5px !important;
  filter: var(--oaks-selection-shadow, drop-shadow(0 0 4px rgba(15, 23, 42, 0.48)));
}
[data-theme="dark"] #topola-chart .person-region.oaks-selected .frame {
  stroke: var(--oaks-selection, #f8fafc) !important;
  filter: var(--oaks-selection-shadow, drop-shadow(0 0 5px rgba(248, 250, 252, 0.55)));
}
#topola-chart .person-region:focus:not(:focus-visible),
#topola-chart .expander:focus:not(:focus-visible) {
  outline: none;
}
#topola-chart .person-region:focus-visible,
#topola-chart .expander:focus-visible {
  outline: 2px solid var(--oaks-accent);
  outline-offset: 2px;
}
`;

/** Creates the viewport controller managing pan/zoom transforms and overlay controls. */
export function createViewport(): ChartViewport {
  const defaultStrings = tr('en');
  const inner = createSvgViewport({
    svgId: 'topola-chart',
    svgRole: 'region',
    ariaLabel: defaultStrings.chartAriaLabel,
    viewportClass: 'topola-viewport',
    styleId: 'topola-oaks-styles',
    extraCss: TOPOLA_EXTRA_CSS,
    defaultToolbarLabels: {
      zoomOut: defaultStrings.zoomOut,
      zoomFit: defaultStrings.fitView,
      zoomIn: defaultStrings.zoomIn,
    },
    withNoticeBanner: true,
    fitMode: 'clamped',
    animationTransition: `transform ${ANIMATION_MOVE_MS}ms ease-in-out ${ANIMATION_FADE_MS}ms`,
    dragIgnoreSelector: 'button,.expander',
    dragThresholdPx: 3,
  });

  function setPartialNotice(visible: boolean, locale: string, limited: boolean) {
    if (!visible && !limited) {
      inner.setNotice(null);
      return;
    }
    const s = tr(locale);
    inner.setNotice(
      [limited && s.chartLimit, visible && s.partialNotice].filter(Boolean).join(' '),
      s.dismissNotice,
      { tone: limited ? 'warn' : 'info' },
    );
  }

  function setErrorNotice(locale: string) {
    const s = tr(locale);
    inner.setNotice(s.loadError, s.dismissNotice, { tone: 'error' });
  }

  function renderEmpty(locale: string, message?: string) {
    inner.showEmpty(message ?? tr(locale).empty);
  }

  function renderError(locale: string) {
    inner.showEmpty(tr(locale).loadError);
  }

  function clearEmpty() {
    inner.hideEmpty();
  }

  function renderChrome({ locale, selectedName, showResetRoot, onResetRoot }: SelectionPillState) {
    const s = tr(locale);
    inner.setAriaLabel(s.chartAriaLabel);
    inner.setToolbarLabels({
      zoomOut: s.zoomOut,
      zoomFit: s.fitView,
      zoomIn: s.zoomIn,
    });
    if (!showResetRoot || !selectedName) {
      inner.setSelectionPill(null);
      return;
    }
    inner.setSelectionPill({
      label: selectedName,
      actionLabel: s.resetRoot,
      onAction: onResetRoot,
    });
  }

  return {
    ensureMounted: inner.ensureMounted,
    setTheme: inner.setTheme,
    getSvg: inner.getSvg,
    setChartSize: inner.setChartSize,
    getChartSize: inner.getChartSize,
    resetZoomFlag: inner.resetZoomFlag,
    fitToViewport: inner.fitToViewport,
    compensateOriginShift: inner.compensateOriginShift,
    recenter: inner.recenter,
    setPartialNotice,
    setErrorNotice,
    resetNoticeDismissed: inner.resetNoticeDismissed,
    renderEmpty,
    renderError,
    clearEmpty,
    renderChrome,
    destroy: inner.destroy,
  };
}
