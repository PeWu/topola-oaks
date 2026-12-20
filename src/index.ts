/**
 * Entry point for the `topola-oaks` OAKS v1 visualization plugin.
 *
 * Wires the OAKS plugin lifecycle to Topola's interactive SVG chart engine,
 * delegating localization/settings, viewport pan/zoom, data/media loading,
 * and standalone exports to focused modules.
 */

import type {
  ExportFormat,
  InitPayload,
  OaksPluginCallbacks,
  OaksPluginContext,
  SettingsValues,
  ThemeMode,
} from '@oaksjs/plugin';
import {
  autoMountPlugin,
  createRenderController,
  formatPersonDisplayName,
  isCancelledError,
  mergeSettings,
  type RenderToken,
} from '@oaksjs/plugin/helpers';
import {
  createChart,
  expanderKey,
  type Chart,
  type ChartConfig,
  type ClickInfo,
  type Direction,
  type ExpanderClickInfo,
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
import type { TextBoxTheme } from 'topola/toolkit';
import { createDataStore } from './data.js';
import { exportChart } from './export.js';
import { buildSettingsSchema, DEFAULT_SETTINGS, tr } from './i18n.js';
import { createViewport } from './viewport.js';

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

/** Creates an isolated set of OAKS v1 lifecycle callbacks for the Topola chart plugin. */
export function createTopolaPluginCallbacks(): OaksPluginCallbacks<'simple'> {
  const viewport = createViewport();
  const dataStore = createDataStore();
  const renderController = createRenderController();

  let ctxRef: OaksPluginContext<'simple'> | null = null;
  let locale = 'en';
  let theme: ThemeMode = 'light';
  let rootPersonId: string | null = null;
  let selectedPersonId: string | null = null;
  let settings: SettingsValues = { ...DEFAULT_SETTINGS };

  /** Collapsed branch expander keys, persisted across reloads via OAKS `pluginState`. */
  let collapsed = new Set<ExpanderKey>();
  /** Keeps generation-based color bands stable when re-rooting to a relative in another generation. */
  let baseGeneration = 0;

  let chartInstance: Chart<TextBoxTheme> | null = null;
  /** Signals `onLayout` whether to recenter/fit the camera after the next Topola layout pass. */
  let shouldResetPositionOnLayout = true;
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

  /** Disposes any active Topola chart instance so detached SVG nodes are never reused. */
  function disposeChart() {
    chartInstance?.dispose();
    chartInstance = null;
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

  /** Updates the floating toolbar and bottom-left selection pill. */
  function syncToolbar() {
    const showResetRoot = Boolean(selectedPersonId && selectedPersonId !== rootPersonId);
    const selectedIndi = dataStore.getPerson(selectedPersonId);
    const selectedName = selectedIndi
      ? formatPersonDisplayName(selectedIndi, tr(locale).unnamed)
      : selectedPersonId;
    viewport.renderChrome({
      locale,
      selectedName,
      showResetRoot,
      onResetRoot: () => {
        if (selectedPersonId) ctxRef?.setRootPerson(selectedPersonId);
      },
    });
  }

  /** Shows a recoverable in-pane error notice/empty state while keeping any existing chart interactive. */
  function handleQueryError(err: unknown) {
    if (isCancelledError(err)) return;
    if (chartInstance) {
      viewport.setErrorNotice(locale);
    } else {
      viewport.renderError(locale);
      syncToolbar();
    }
  }

  /** Returns dark-mode Topola theme overrides (links and expanders) when dark theme is active. */
  function getChartTheme(): Partial<TextBoxTheme> | undefined {
    if (theme === 'dark') {
      return {
        linkColor: '#64748b',
        expanderFill: '#1e293b',
        expanderStroke: '#cbd5e1',
      };
    }
    return undefined;
  }

  /** Fetches missing portraits in the background and refreshes cards in place without blocking initial render. */
  function scheduleBackgroundMedia(ctx: OaksPluginContext<'simple'>, token: RenderToken) {
    void dataStore
      .loadNeighborhoodMedia(
        ctx,
        { rootPersonId, selectedPersonId, settings, locale },
        token.signal,
      )
      .then((graphRebuilt) => {
        if (graphRebuilt && token.isCurrent()) {
          drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
        }
      })
      .catch((err) => {
        if (!isCancelledError(err)) {
          // Non-fatal background portrait fetch error; ignore so chart remains usable
        }
      });
  }

  /** Builds a Topola `ChartConfig` from the active settings, color scheme, and interaction callbacks. */
  function buildChartConfig(graph: ModelGraph): ChartConfig<TextBoxTheme> {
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
      classifyPerson: ({ personId }) =>
        personId === selectedPersonId ? 'oaks-selected' : undefined,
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
        const prevRootId = rootPersonId;
        const prevBaseGeneration = baseGeneration;
        rootPersonId = info.id;
        baseGeneration = info.generation;
        ctxRef?.setRootPerson(info.id);
        if (ctxRef?.init.sourceInfo.isEager && chartInstance) {
          const token = renderController.begin();
          viewport.resetZoomFlag();
          shouldResetPositionOnLayout = true;
          chartInstance.update(
            { startIndi: rootPersonId, baseGeneration, collapsed },
            { animate: true },
          );
          // Fetch portraits for the newly revealed neighborhood in the background, then refresh cards in place
          scheduleBackgroundMedia(ctxRef, token);
        } else if (ctxRef) {
          const activeCtx = ctxRef;
          void renderController
            .run(async (token) => {
              const { graphChanged, resolvedRootId } = await dataStore.fetchData(
                activeCtx,
                { rootPersonId, selectedPersonId, settings, locale },
                token.signal,
              );
              if (!token.isCurrent()) return;
              rootPersonId = resolvedRootId;
              drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: true });
              scheduleBackgroundMedia(activeCtx, token);
            })
            .catch((err) => {
              if (chartInstance) {
                rootPersonId = prevRootId;
                baseGeneration = prevBaseGeneration;
              }
              handleQueryError(err);
            });
        }
      } else if (prevSelected === info.id && info.id === rootPersonId && isActivate) {
        // Double-clicking or pressing Enter on the current root person smoothly recenters the viewport on them
        viewport.recenter({ animate: true });
      } else {
        syncSelectionHighlight();
      }
      syncToolbar();
    };

    /** Toggles a branch expander's collapsed state and persists it to the host shell's `pluginState`. */
    const onExpanderClick = ({ nodeId, slot }: ExpanderClickInfo) => {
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

    const chartTheme = getChartTheme();
    const strings = tr(locale);

    // Topola's `hourglass` layout handles Ancestors, Descendants, and Hourglass via generation caps
    return {
      graph,
      chart: chartType === 'relatives' ? 'relatives' : 'hourglass',
      direction,
      maxNodes: 20_000,
      animate: true,
      expanders: true,
      keyboard: true,
      expanderLabel: ({ slot }) =>
        slot === 'children' ? strings.expanderChildren : strings.expanderParents,
      personLabel: ({ personId }) =>
        formatPersonDisplayName(dataStore.getPerson(personId), strings.unnamed),
      nodePlugin,
      schemes,
      ...(chartTheme ? { theme: chartTheme } : {}),
      ...(chartType === 'ancestors'
        ? { maxDescendantGenerations: 0, maxAncestorGenerations: ancGens }
        : {}),
      ...(chartType === 'descendants'
        ? { maxAncestorGenerations: 0, maxDescendantGenerations: descGens }
        : {}),
      ...(chartType === 'hourglass' || chartType === 'relatives'
        ? { maxAncestorGenerations: ancGens, maxDescendantGenerations: descGens }
        : {}),
      onPersonClick,
      onExpanderClick,
      onLayout,
    };
  }

  /** Creates or updates the Topola chart instance and syncs the partial-dataset banner and toolbar. */
  function drawChart(options: {
    animate: boolean;
    rebuildConfig: boolean;
    resetPosition: boolean;
  }) {
    viewport.ensureMounted();
    const svgEl = viewport.getSvg();
    if (!svgEl) return;

    const showRelativesPartialNotice =
      !dataStore.isComplete() && String(settings.chartType ?? 'hourglass') === 'relatives';
    viewport.setPartialNotice(showRelativesPartialNotice, locale);

    const graph = dataStore.getGraph();
    if (
      !rootPersonId ||
      dataStore.getData().individuals.length === 0 ||
      !dataStore.hasPerson(rootPersonId) ||
      !graph
    ) {
      disposeChart();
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

  return {
    /** Initializes plugin state from the host shell, loads initial data, and renders the first chart. */
    async onInit(init: InitPayload, ctx) {
      ctxRef = ctx;
      locale = init.locale;
      rootPersonId = init.rootPersonId;
      selectedPersonId = init.selectedPersonId;
      settings = mergeSettings(DEFAULT_SETTINGS, init.settings);
      // Restore previously collapsed branch expanders from host-persisted plugin state
      const savedCollapsed = (init.pluginState as { collapsed?: unknown } | undefined)?.collapsed;
      if (Array.isArray(savedCollapsed)) {
        collapsed = new Set(
          savedCollapsed.filter((item): item is ExpanderKey => typeof item === 'string'),
        );
      }
      theme = init.theme;
      viewport.setTheme(init.theme);
      viewport.ensureMounted();
      try {
        await renderController.run(async (token) => {
          const { resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return;
          rootPersonId = resolvedRootId;
          // Initial paint jumps cleanly into view; subsequent clicks & navigation glide with animations
          drawChart({ animate: false, rebuildConfig: true, resetPosition: true });
          scheduleBackgroundMedia(ctx, token);
        });
      } catch (err) {
        handleQueryError(err);
      }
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
      const prevRootId = rootPersonId;
      rootPersonId = personId;
      try {
        await renderController.run(async (token) => {
          const { graphChanged, resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return;
          rootPersonId = resolvedRootId;
          drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: true });
          scheduleBackgroundMedia(ctx, token);
        });
      } catch (err) {
        if (chartInstance) {
          rootPersonId = prevRootId;
        }
        handleQueryError(err);
      }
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
    onThemeChange(nextTheme) {
      theme = nextTheme;
      viewport.setTheme(nextTheme);
      if (chartInstance && rootPersonId) {
        drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
      }
    },
    /** Applies updated chart settings, fetches any newly required generations, and re-renders. */
    async onSettingsChange(nextSettings, ctx) {
      settings = mergeSettings(DEFAULT_SETTINGS, nextSettings);
      try {
        await renderController.run(async (token) => {
          const { resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return;
          rootPersonId = resolvedRootId;
          drawChart({ animate: true, rebuildConfig: true, resetPosition: true });
          scheduleBackgroundMedia(ctx, token);
        });
      } catch (err) {
        handleQueryError(err);
      }
    },
    /** Updates the active locale, pushes a localized settings schema to the shell, and redraws labels. */
    onLocaleChange(nextLocale, ctx) {
      locale = nextLocale;
      ctx.setSettingsSchema(buildSettingsSchema(locale));
      dataStore.rebuildGraph(locale);
      drawChart({ animate: false, rebuildConfig: true, resetPosition: false });
    },
    /** Exports the current chart view as standalone SVG, PNG, PDF, or printable HTML. */
    async onExport(format, options) {
      return exportChart(format, viewport.getSvg(), viewport.getChartSize(), locale, options);
    },
    onDestroy() {
      renderController.cancel();
      disposeChart();
      dataStore.destroy();
      viewport.destroy();
    },
  };
}

autoMountPlugin<'simple'>(createTopolaPluginCallbacks);
