/**
 * Entry point for the `topola-oaks` OAKS v1 visualization plugin.
 *
 * Wires the OAKS plugin lifecycle to Topola's interactive SVG chart engine,
 * delegating localization/settings, viewport pan/zoom, data/media loading,
 * and standalone exports to focused modules.
 */

import {
  createPlugin,
  type ExportFormat,
  type InitPayload,
  type OaksPluginContext,
  type SettingsValues,
} from '@oaksjs/plugin';
import {
  createChart,
  expanderKey,
  type Chart,
  type ChartConfig,
  type ClickInfo,
  type Direction,
  type ExpanderKey,
  type LayoutResult,
  type StyleScheme,
} from 'topola/core';
import type { ModelGraph } from 'topola/model';
import {
  createDetailedNodePlugin,
  createSimpleNodePlugin,
  generationScheme,
  sexScheme,
} from 'topola/presets';
import { createDataStore } from './data.js';
import { exportChart } from './export.js';
import { buildSettingsSchema, DEFAULT_SETTINGS } from './i18n.js';
import { createViewport } from './viewport.js';

// ---------------------------------------------------------------------------
// Plugin Runtime State
// ---------------------------------------------------------------------------

const viewport = createViewport();
const dataStore = createDataStore();

let ctxRef: OaksPluginContext<'simple'> | null = null;
let locale = 'en';
let rootPersonId: string | null = null;
let selectedPersonId: string | null = null;
let settings: SettingsValues = { ...DEFAULT_SETTINGS };

/** Collapsed branch expander keys, persisted across reloads via OAKS `pluginState`. */
let collapsed = new Set<ExpanderKey>();
/** Keeps generation-based color bands stable when re-rooting to a relative in another generation. */
let baseGeneration = 0;

let chartInstance: Chart<any> | null = null;
/** Signals `onLayout` whether to recenter/fit the camera after the next Topola layout pass. */
let shouldResetPositionOnLayout = true;
/** Monotonic counter incremented on root/settings navigations so stale async fetches/media do not clobber newer views. */
let navigationSeq = 0;
/** Maps person IDs to safe CSS class tokens (`oaks-p-<n>`) for O(1) DOM selection highlighting without re-layout. */
const personClassMap = new Map<string, string>();

function getPersonClass(personId: string): string {
  let cls = personClassMap.get(personId);
  if (!cls) {
    cls = `oaks-p-${personClassMap.size}`;
    personClassMap.set(personId, cls);
  }
  return cls;
}

/** Updates `.oaks-selected` directly on rendered person regions without triggering a full Topola re-layout. */
function syncSelectionHighlight() {
  const svgEl = viewport.getSvg();
  if (!svgEl) return;
  for (const el of svgEl.querySelectorAll('.person-region.oaks-selected')) {
    el.classList.remove('oaks-selected');
  }
  if (selectedPersonId) {
    const cls = personClassMap.get(selectedPersonId);
    if (cls) {
      for (const el of svgEl.querySelectorAll(`.person-region.${cls}`)) {
        el.classList.add('oaks-selected');
      }
    }
  }
}

/** Computes the exact SVG center of the root person's card, falling back to `layout.origin`. */
function getFocusPoint(layout: LayoutResult, personId: string | null): [number, number] {
  const rootNode = layout.nodes.find((n) => n.isRoot);
  if (rootNode) {
    const region =
      (personId
        ? rootNode.regions.find((r) => r.kind === 'person' && r.id === personId)
        : undefined) ?? rootNode.regions.find((r) => r.kind === 'person');
    if (region) {
      return [
        layout.origin[0] + rootNode.x + region.x + region.width / 2,
        layout.origin[1] + rootNode.y + region.y + region.height / 2,
      ];
    }
    return [
      layout.origin[0] + rootNode.x + rootNode.bounds.x + rootNode.bounds.width / 2,
      layout.origin[1] + rootNode.y + rootNode.bounds.y + rootNode.bounds.height / 2,
    ];
  }
  return layout.origin;
}

// ---------------------------------------------------------------------------
// Topola Chart Configuration & Rendering
// ---------------------------------------------------------------------------

/** Updates the floating toolbar and bottom-left selection pill. */
function syncToolbar() {
  const showResetRoot = Boolean(
    selectedPersonId && selectedPersonId !== rootPersonId && dataStore.hasPerson(selectedPersonId),
  );
  const selectedIndi = selectedPersonId
    ? dataStore.getData().individuals.find((p) => p.id === selectedPersonId)
    : undefined;
  const selectedName = selectedIndi?.name.full?.trim() || selectedPersonId || null;
  viewport.renderChrome({
    locale,
    selectedName,
    showResetRoot,
    onResetRoot: () => {
      if (selectedPersonId) ctxRef?.setRootPerson(selectedPersonId);
    },
  });
}

/** Builds a Topola `ChartConfig` from the active settings, color scheme, and interaction callbacks. */
function buildChartConfig(graph: ModelGraph): ChartConfig<any> {
  const chartType = String(settings.chartType ?? 'hourglass');
  const look = String(settings.look ?? 'detailed');
  const direction = String(settings.direction ?? 'down') as Direction;
  const colorSchemeName = String(settings.colorScheme ?? 'generation');
  const showIds = Boolean(settings.showIds);
  const showSex = Boolean(settings.showSex ?? true);
  const showOccupations = Boolean(settings.showOccupations);
  const ancGens = Number(settings.ancestorGenerations ?? 4);
  const descGens = Number(settings.descendantGenerations ?? 4);

  const personIdScheme: StyleScheme = {
    id: 'oaks-person-id',
    classifyPerson: ({ personId }) => getPersonClass(personId),
  };

  const selectionScheme: StyleScheme = {
    id: 'oaks-selection',
    classifyPerson: ({ personId }) => (personId === selectedPersonId ? 'oaks-selected' : undefined),
  };

  const schemes: StyleScheme[] = [
    ...(colorSchemeName === 'sex'
      ? [sexScheme(graph)]
      : colorSchemeName === 'none'
        ? []
        : [generationScheme()]),
    personIdScheme,
    selectionScheme,
  ];

  /** Handles person card clicks: single click selects; double-click or Enter re-roots/recenters on that person. */
  const onPersonClick = (info: ClickInfo) => {
    const prevSelected = selectedPersonId;
    const isActivate = info.event.detail >= 2 || info.event.detail === 0;
    selectedPersonId = info.id;
    ctxRef?.selectPerson(info.id);
    if (isActivate && info.id !== rootPersonId) {
      // Double-click (or keyboard Enter) smoothly glides/re-roots on the clicked person
      rootPersonId = info.id;
      baseGeneration = info.generation;
      const seq = ++navigationSeq;
      ctxRef?.setRootPerson(info.id);
      if (ctxRef?.init.sourceInfo.isEager && chartInstance) {
        shouldResetPositionOnLayout = true;
        chartInstance.update(
          { startIndi: rootPersonId, baseGeneration, collapsed },
          { animate: true },
        );
        // Fetch portraits for the newly revealed neighborhood in the background, then refresh cards in place
        const activeCtx = ctxRef;
        void dataStore
          .loadNeighborhoodMedia(activeCtx, { rootPersonId, selectedPersonId, settings })
          .then((graphRebuilt) => {
            if (graphRebuilt && seq === navigationSeq) {
              drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
            }
          });
      } else if (ctxRef) {
        void dataStore
          .fetchData(ctxRef, { rootPersonId, selectedPersonId, settings })
          .then(({ graphChanged, resolvedRootId }) => {
            if (seq !== navigationSeq) return;
            rootPersonId = resolvedRootId;
            drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: true });
          });
      }
    } else if (prevSelected === info.id && info.id === rootPersonId && info.event.detail >= 2) {
      // Double-clicking the current root person smoothly recenters the viewport on them
      viewport.recenter({ animate: true });
    } else {
      syncSelectionHighlight();
    }
    syncToolbar();
  };

  /** Toggles a branch expander's collapsed state and persists it to the host shell's `pluginState`. */
  const onExpanderClick = ({ nodeId, slot }: { nodeId: string; slot: any }) => {
    const key = expanderKey(nodeId, slot);
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    ctxRef?.setPluginState({ collapsed: Array.from(collapsed) });
    if (chartInstance && rootPersonId) {
      shouldResetPositionOnLayout = false;
      chartInstance.update(
        { startIndi: rootPersonId, baseGeneration, collapsed },
        { animate: true },
      );
    }
  };

  /** Records the latest laid-out chart dimensions and recenters or anchors the viewport. */
  const onLayout = (layout: LayoutResult, info: { animated: boolean }) => {
    viewport.setChartSize(layout.size);
    const focus = getFocusPoint(layout, rootPersonId);
    if (shouldResetPositionOnLayout) {
      shouldResetPositionOnLayout = false;
      viewport.fitToViewport({
        animate: info.animated,
        origin: layout.origin,
        focus,
      });
    } else {
      viewport.compensateOriginShift(layout.origin, { animate: info.animated, focus });
    }
  };

  const nodePlugin =
    look === 'simple'
      ? createSimpleNodePlugin({ model: graph })
      : createDetailedNodePlugin({
          model: graph,
          locale,
          hideId: !showIds,
          hideSex: !showSex,
          showOccupations,
        });

  // Topola's `hourglass` layout handles Ancestors, Descendants, and Hourglass via generation caps
  return {
    graph,
    chart: chartType === 'relatives' ? 'relatives' : 'hourglass',
    direction,
    animate: true,
    expanders: true,
    keyboard: true,
    nodePlugin,
    schemes,
    ...(chartType === 'ancestors'
      ? { maxDescendantGenerations: 0, maxAncestorGenerations: ancGens }
      : {}),
    ...(chartType === 'descendants'
      ? { maxAncestorGenerations: 0, maxDescendantGenerations: descGens }
      : {}),
    ...(chartType === 'hourglass'
      ? { maxAncestorGenerations: ancGens, maxDescendantGenerations: descGens }
      : {}),
    ...(chartType === 'relatives' ? { maxAncestorGenerations: ancGens } : {}),
    onPersonClick,
    onExpanderClick,
    onLayout,
  };
}

/** Creates or updates the Topola chart instance and syncs the partial-dataset banner and toolbar. */
function drawChart(options: { animate: boolean; rebuildConfig: boolean; resetPosition: boolean }) {
  viewport.ensureMounted();
  const svgEl = viewport.getSvg();
  if (!svgEl) return;

  const showRelativesPartialNotice =
    !dataStore.isComplete() && String(settings.chartType ?? 'hourglass') === 'relatives';
  viewport.setPartialNotice(showRelativesPartialNotice, locale);

  const graph = dataStore.getGraph();
  if (!rootPersonId || dataStore.getData().individuals.length === 0 || !graph) {
    viewport.renderEmpty(locale);
    syncToolbar();
    return;
  }

  viewport.clearEmpty();
  if (options.resetPosition) {
    viewport.resetZoomFlag();
  }
  shouldResetPositionOnLayout = options.resetPosition;
  const viewState = {
    startIndi: rootPersonId,
    baseGeneration,
    collapsed,
  };

  if (!chartInstance) {
    const config = buildChartConfig(graph);
    chartInstance = createChart({ svg: svgEl, config, scopeId: 'topola-oaks' });
    chartInstance.update(viewState, { animate: options.animate });
  } else if (options.rebuildConfig) {
    const config = buildChartConfig(graph);
    chartInstance.setConfig(config, viewState, { animate: options.animate });
  } else {
    chartInstance.update(viewState, { animate: options.animate });
  }

  syncToolbar();
}

/** Fetches missing portraits in the background and refreshes cards in place without blocking initial render. */
function scheduleBackgroundMedia(ctx: OaksPluginContext<'simple'>, seq: number) {
  void dataStore
    .loadNeighborhoodMedia(ctx, { rootPersonId, selectedPersonId, settings })
    .then((graphRebuilt) => {
      if (graphRebuilt && seq === navigationSeq) {
        drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
      }
    });
}

// ---------------------------------------------------------------------------
// OAKS v1 Plugin Lifecycle Registration
// ---------------------------------------------------------------------------

createPlugin<'simple'>({
  /** Initializes plugin state from the host shell, loads initial data, and renders the first chart. */
  async onInit(init: InitPayload, ctx) {
    ctxRef = ctx;
    locale = init.locale;
    rootPersonId = init.rootPersonId;
    selectedPersonId = init.selectedPersonId;
    settings = { ...settings, ...init.settings };
    // Restore previously collapsed branch expanders from host-persisted plugin state
    if (
      init.pluginState &&
      Array.isArray((init.pluginState as { collapsed?: unknown }).collapsed)
    ) {
      collapsed = new Set((init.pluginState as { collapsed: ExpanderKey[] }).collapsed);
    }
    viewport.setTheme(init.theme);
    viewport.ensureMounted();
    const seq = ++navigationSeq;
    const { resolvedRootId } = await dataStore.fetchData(ctx, {
      rootPersonId,
      selectedPersonId,
      settings,
    });
    if (seq !== navigationSeq) {
      return {
        settingsSchema: buildSettingsSchema(locale),
        supportedExports: ['svg', 'png', 'pdf', 'print-html'] satisfies ExportFormat[],
      };
    }
    rootPersonId = resolvedRootId;
    // Initial paint jumps cleanly into view; subsequent clicks & navigation glide with animations
    drawChart({ animate: false, rebuildConfig: true, resetPosition: true });
    scheduleBackgroundMedia(ctx, seq);
    return {
      settingsSchema: buildSettingsSchema(locale),
      supportedExports: ['svg', 'png', 'pdf', 'print-html'] satisfies ExportFormat[],
    };
  },
  /** Re-roots the chart when the host shell changes the root person externally. */
  async onRootPersonChange(personId, ctx) {
    // Skip echo notifications when re-rooting was already initiated locally via `onPersonClick`
    if (personId === rootPersonId && chartInstance) {
      return;
    }
    rootPersonId = personId;
    const seq = ++navigationSeq;
    const { graphChanged, resolvedRootId } = await dataStore.fetchData(ctx, {
      rootPersonId,
      selectedPersonId,
      settings,
    });
    if (seq !== navigationSeq) return;
    rootPersonId = resolvedRootId;
    drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: true });
    scheduleBackgroundMedia(ctx, seq);
  },
  /** Syncs local selection state, card highlight, and the selection pill when the host shell selects a person. */
  onSelectedPersonChange(personId) {
    if (personId === selectedPersonId) {
      return;
    }
    selectedPersonId = personId;
    syncSelectionHighlight();
    syncToolbar();
  },
  /** Applies light/dark theme tokens when the host shell switches themes. */
  onThemeChange(theme) {
    viewport.setTheme(theme);
  },
  /** Applies updated chart settings, fetches any newly required generations, and re-renders. */
  async onSettingsChange(nextSettings, ctx) {
    settings = { ...settings, ...nextSettings };
    const seq = ++navigationSeq;
    const { resolvedRootId } = await dataStore.fetchData(ctx, {
      rootPersonId,
      selectedPersonId,
      settings,
    });
    if (seq !== navigationSeq) return;
    rootPersonId = resolvedRootId;
    drawChart({ animate: true, rebuildConfig: true, resetPosition: true });
    scheduleBackgroundMedia(ctx, seq);
  },
  /** Updates the active locale, pushes a localized settings schema to the shell, and redraws labels. */
  onLocaleChange(nextLocale, ctx) {
    locale = nextLocale;
    ctx.setSettingsSchema(buildSettingsSchema(locale));
    drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
  },
  /** Exports the current chart view as standalone SVG, PNG, PDF, or printable HTML. */
  async onExport(format) {
    return exportChart(format, viewport.getSvg(), viewport.getChartSize(), locale);
  },
  onDestroy() {
    viewport.destroy();
  },
});
