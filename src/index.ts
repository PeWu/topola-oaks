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
  DARK_CORE_THEME,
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
  DARK_DETAILED_FAMILY_BOX_THEME,
  DARK_DETAILED_PERSON_BOX_THEME,
  DARK_GENERATION_PALETTE,
  DARK_SEX_PALETTE,
  DARK_SIMPLE_BOX_THEME,
  createDetailedNodePlugin,
  createSimpleNodePlugin,
  generationScheme,
  sexScheme,
} from 'topola/presets';
import type { TextBoxTheme } from 'topola/toolkit';
import { createDataStore } from './data.js';
import { exportChart } from './export.js';
import { buildSettingsSchema, clampGenerations, DEFAULT_SETTINGS, tr } from './i18n.js';
import { createViewport } from './viewport.js';

const CARD_MAX_WIDTH = 260;
const SVG_NS = 'http://www.w3.org/2000/svg';

type LayoutResetMode = 'fit' | 'focus' | 'compensate';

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
  /** Root person currently rendered in the chart (only updated once data is loaded). */
  let renderedRootId: string | null = null;
  /** Root person currently being fetched asynchronously, or `null` when idle. */
  let pendingRootId: string | null = null;
  let selectedPersonId: string | null = null;
  let settings: SettingsValues = { ...DEFAULT_SETTINGS };

  /** Collapsed branch expander keys, persisted across reloads via OAKS `pluginState`. */
  let collapsed = new Set<ExpanderKey>();
  /** Keeps generation-based color bands stable when re-rooting to a relative in another generation. */
  let baseGeneration = 0;
  /** Maps person IDs from the latest layout to their rendered generation for consistent re-rooting. */
  let nodeGenerations = new Map<string, number>();
  /** Tracks whether a recoverable query error is currently displayed. */
  let hasLoadError = false;

  let chartInstance: Chart<TextBoxTheme> | null = null;
  /** Signals `onLayout` how to position the camera after the next Topola layout pass. */
  let layoutResetMode: LayoutResetMode = 'fit';
  /** Whether the user has re-rooted or toggled expanders (enabling origin-shift compensation). */
  let hasFocusedRoot = false;
  let lastLayoutOrigin: [number, number] | undefined;
  let lastRootFocus: [number, number] | undefined;

  /** Disposes any active Topola chart instance so detached SVG nodes are never reused. */
  function disposeChart() {
    chartInstance?.dispose();
    chartInstance = null;
  }

  /** Updates the floating toolbar and bottom-left selection pill. */
  function syncToolbar() {
    const activeRootId = pendingRootId ?? renderedRootId;
    const showResetRoot = Boolean(selectedPersonId && selectedPersonId !== activeRootId);
    const selectedIndi = dataStore.getPerson(selectedPersonId);
    const selectedName = selectedIndi
      ? formatPersonDisplayName(selectedIndi, tr(locale).unnamed)
      : selectedPersonId
        ? tr(locale).selectedPerson
        : null;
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
    hasLoadError = true;
    viewport.resetNoticeDismissed();
    if (chartInstance) {
      viewport.setErrorNotice(locale);
    } else {
      viewport.renderError(locale);
      syncToolbar();
    }
  }

  /** Clears any active recoverable query error state. */
  function clearLoadError() {
    hasLoadError = false;
  }

  /** Returns Topola theme overrides for the active look, theme mode, and card width cap. */
  function getChartTheme(look: string, activeTheme: ThemeMode): Partial<TextBoxTheme> {
    if (activeTheme === 'dark') {
      if (look === 'simple') {
        return {
          ...DARK_CORE_THEME,
          ...DARK_SIMPLE_BOX_THEME,
          maxWidth: CARD_MAX_WIDTH,
        };
      }
      return {
        ...DARK_CORE_THEME,
        boxFill: DARK_DETAILED_PERSON_BOX_THEME.boxFill,
        boxStroke: DARK_DETAILED_PERSON_BOX_THEME.boxStroke,
        underlayFill: DARK_DETAILED_FAMILY_BOX_THEME.underlayFill,
        textColor: DARK_DETAILED_PERSON_BOX_THEME.textColor,
        maxWidth: CARD_MAX_WIDTH,
      };
    }
    return { maxWidth: CARD_MAX_WIDTH };
  }

  /** Builds the active color and selection `StyleScheme` array for Topola. */
  function buildSchemes(
    graph: ModelGraph,
    activeTheme: ThemeMode = theme,
    includeSelection = true,
  ): StyleScheme[] {
    const colorSchemeName = String(settings.colorScheme ?? 'generation');
    const isDark = activeTheme === 'dark';

    const colorSchemes: StyleScheme[] =
      colorSchemeName === 'sex'
        ? [sexScheme(graph, isDark ? DARK_SEX_PALETTE : undefined)]
        : colorSchemeName === 'none'
          ? []
          : [generationScheme(isDark ? DARK_GENERATION_PALETTE : undefined)];

    if (!includeSelection) {
      return colorSchemes;
    }

    const selectionScheme: StyleScheme = {
      id: 'oaks-selection',
      classifyPerson: ({ personId }) =>
        personId === selectedPersonId ? 'oaks-selected' : undefined,
    };

    return [...colorSchemes, selectionScheme];
  }

  /** Fetches missing portraits in the background and refreshes cards in place without blocking initial render. */
  function scheduleBackgroundMedia(ctx: OaksPluginContext<'simple'>, token: RenderToken) {
    void dataStore
      .loadNeighborhoodMedia(
        ctx,
        { rootPersonId: renderedRootId, selectedPersonId, settings, locale },
        token.signal,
      )
      .then((graphRebuilt) => {
        if (graphRebuilt && token.isCurrent()) {
          drawChart({ animate: false, rebuildConfig: true, resetPosition: 'compensate' });
        }
      })
      .catch((err) => {
        if (!isCancelledError(err)) {
          // Non-fatal background portrait fetch error; ignore so chart remains usable
        }
      });
  }

  /** Builds a Topola `ChartConfig` from the active settings, color scheme, theme, and interaction callbacks. */
  function buildChartConfig(
    graph: ModelGraph,
    options?: {
      themeOverride?: ThemeMode;
      interactive?: boolean;
      onLayoutOverride?: (layout: LayoutResult, info: { animated: boolean }) => void;
    },
  ): ChartConfig<TextBoxTheme> {
    const activeTheme = options?.themeOverride ?? theme;
    const interactive = options?.interactive ?? true;
    const chartType = String(settings.chartType ?? 'hourglass');
    const look = String(settings.look ?? 'detailed');
    const direction = String(settings.direction ?? 'down') as Direction;
    const showIds = Boolean(settings.showIds);
    const showSex = Boolean(settings.showSex ?? true);
    const showOccupations = Boolean(settings.showOccupations);
    const ancGens = clampGenerations(settings.ancestorGenerations);
    const descGens = clampGenerations(settings.descendantGenerations);

    const schemes = buildSchemes(graph, activeTheme, interactive);

    /** Handles person card clicks: single click selects; double-click or Enter re-roots/recenters on that person. */
    const onPersonClick = (info: ClickInfo) => {
      const isActivate = info.trigger
        ? info.trigger === 'dblclick' || info.trigger === 'keyboard'
        : info.event.detail >= 2 || info.event.detail === 0;
      const currentRootId = pendingRootId ?? renderedRootId;
      selectedPersonId = info.id;
      ctxRef?.selectPerson(info.id);
      if (isActivate && info.id !== currentRootId) {
        // Double-click (or keyboard Enter/Space) smoothly glides/re-roots on the clicked person
        const targetRootId = info.id;
        const targetBaseGen = info.generation;
        if (ctxRef?.init.sourceInfo.isEager && chartInstance) {
          renderedRootId = targetRootId;
          pendingRootId = null;
          baseGeneration = targetBaseGen;
          clearLoadError();
          ctxRef.setRootPerson(targetRootId);
          const token = renderController.begin();
          viewport.resetZoomFlag();
          hasFocusedRoot = true;
          layoutResetMode = 'focus';
          chartInstance.update(
            { startIndi: renderedRootId, baseGeneration, collapsed },
            { animate: true },
          );
          // Fetch portraits for the newly revealed neighborhood in the background, then refresh cards in place
          scheduleBackgroundMedia(ctxRef, token);
        } else if (ctxRef) {
          const activeCtx = ctxRef;
          pendingRootId = targetRootId;
          activeCtx.setRootPerson(targetRootId);
          void renderController
            .run(async (token) => {
              const { graphChanged, resolvedRootId } = await dataStore.fetchData(
                activeCtx,
                { rootPersonId: targetRootId, selectedPersonId, settings, locale },
                token.signal,
              );
              if (!token.isCurrent()) return false;
              renderedRootId = resolvedRootId;
              pendingRootId = null;
              baseGeneration = targetBaseGen;
              clearLoadError();
              drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: 'focus' });
              scheduleBackgroundMedia(activeCtx, token);
              return true;
            })
            .then((completed) => {
              if (!completed && pendingRootId === targetRootId) {
                pendingRootId = null;
              }
            })
            .catch((err) => {
              if (pendingRootId === targetRootId) {
                pendingRootId = null;
              }
              handleQueryError(err);
            });
        }
      } else if (isActivate && info.id === currentRootId) {
        // Double-clicking or pressing Enter on the current root person smoothly recenters the viewport on them
        if (chartInstance && renderedRootId) {
          const activeGraph = dataStore.getGraph();
          if (activeGraph) {
            chartInstance.patchConfig({ schemes: buildSchemes(activeGraph) });
          }
        }
        hasFocusedRoot = true;
        if (lastRootFocus || lastLayoutOrigin) {
          viewport.fitToViewport({
            animate: true,
            origin: lastLayoutOrigin,
            focus: lastRootFocus,
          });
        } else {
          viewport.recenter({ animate: true });
        }
      } else if (chartInstance && renderedRootId) {
        const activeGraph = dataStore.getGraph();
        if (activeGraph) {
          chartInstance.patchConfig({ schemes: buildSchemes(activeGraph) });
        }
      }
      syncToolbar();
    };

    /** Toggles a branch expander's collapsed state and persists it to the host shell's `pluginState`. */
    const onExpanderClick = ({ nodeId, slot }: ExpanderClickInfo) => {
      const key = expanderKey(nodeId, slot);
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      ctxRef?.setPluginState({ collapsed: Array.from(collapsed) });
      if (chartInstance && renderedRootId) {
        hasFocusedRoot = true;
        layoutResetMode = 'compensate';
        chartInstance.update(
          { startIndi: renderedRootId, baseGeneration, collapsed },
          { animate: true },
        );
      }
    };

    /** Records the latest laid-out chart dimensions and fits, focuses, or anchors the viewport. */
    const onLayout = (layout: LayoutResult, info: { animated: boolean }) => {
      nodeGenerations = new Map();
      for (const node of layout.nodes) {
        if (node.indiId) nodeGenerations.set(node.indiId, node.generation);
        if (node.spouseId) nodeGenerations.set(node.spouseId, node.generation);
      }
      viewport.setChartSize(layout.size);
      const focus = getFocusPoint(layout, renderedRootId);
      lastLayoutOrigin = layout.origin;
      lastRootFocus = focus;
      if (layoutResetMode === 'fit') {
        layoutResetMode = 'compensate';
        viewport.fitToViewport({ animate: info.animated });
      } else if (layoutResetMode === 'focus') {
        layoutResetMode = 'compensate';
        viewport.fitToViewport({
          animate: info.animated,
          origin: layout.origin,
          focus,
        });
      } else if (hasFocusedRoot) {
        viewport.compensateOriginShift(layout.origin, { animate: info.animated, focus });
      }
    };

    const nodePlugin =
      look === 'simple'
        ? createSimpleNodePlugin({ model: graph, unnamedLabel: tr(locale).unnamed })
        : createDetailedNodePlugin({
            model: graph,
            locale,
            hideId: !showIds,
            hideSex: !showSex,
            showOccupations,
            unnamedLabel: tr(locale).unnamed,
          });

    const chartTheme = getChartTheme(look, activeTheme);
    const strings = tr(locale);

    // Topola's `hourglass` layout handles Ancestors, Descendants, and Hourglass via generation caps
    return {
      graph,
      chart: chartType === 'relatives' ? 'relatives' : 'hourglass',
      direction,
      maxNodes: 20_000,
      animate: interactive,
      expanders: interactive,
      keyboard: interactive,
      expanderLabel: ({ slot }) =>
        slot === 'children' ? strings.expanderChildren : strings.expanderParents,
      personLabel: ({ personId }) =>
        formatPersonDisplayName(dataStore.getPerson(personId), strings.unnamed),
      nodePlugin,
      schemes,
      theme: chartTheme,
      ...(chartType === 'ancestors'
        ? { maxDescendantGenerations: 0, maxAncestorGenerations: ancGens }
        : {}),
      ...(chartType === 'descendants'
        ? { maxAncestorGenerations: 0, maxDescendantGenerations: descGens }
        : {}),
      ...(chartType === 'hourglass' || chartType === 'relatives'
        ? { maxAncestorGenerations: ancGens, maxDescendantGenerations: descGens }
        : {}),
      ...(interactive ? { onPersonClick, onExpanderClick } : {}),
      onLayout: options?.onLayoutOverride ?? onLayout,
    };
  }

  /** Creates or updates the Topola chart instance and syncs the partial-dataset banner and toolbar. */
  function drawChart(options: {
    animate: boolean;
    rebuildConfig: boolean;
    resetPosition: LayoutResetMode;
  }) {
    viewport.ensureMounted();
    const svgEl = viewport.getSvg();
    if (!svgEl) return;

    if (!hasLoadError) {
      viewport.setPartialNotice(!dataStore.isComplete(), locale);
    }

    const graph = dataStore.getGraph();
    if (
      !renderedRootId ||
      dataStore.getData().individuals.length === 0 ||
      !dataStore.hasPerson(renderedRootId) ||
      !graph
    ) {
      disposeChart();
      nodeGenerations = new Map();
      viewport.renderEmpty(locale);
      syncToolbar();
      return;
    }

    viewport.clearEmpty();
    if (options.resetPosition === 'fit') {
      viewport.resetZoomFlag();
      hasFocusedRoot = false;
    } else if (options.resetPosition === 'focus') {
      viewport.resetZoomFlag();
      hasFocusedRoot = true;
    }
    layoutResetMode = options.resetPosition;
    const viewState = {
      startIndi: renderedRootId,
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

  /** Renders a light-paper SVG off-screen when exporting from dark mode so printed/exported charts stay legible. */
  async function exportWithPaperTheme(
    format: ExportFormat,
    options?: Parameters<NonNullable<OaksPluginCallbacks<'simple'>['onExport']>>[1],
  ) {
    const graph = dataStore.getGraph();
    if (theme === 'dark' && chartInstance && renderedRootId && graph) {
      const exportSvg = document.createElementNS(SVG_NS, 'svg');
      let exportSize: [number, number] = viewport.getChartSize();
      const lightConfig = buildChartConfig(graph, {
        themeOverride: 'light',
        interactive: false,
        onLayoutOverride: (layout) => {
          exportSize = layout.size;
        },
      });
      const exportChartInstance = createChart({
        svg: exportSvg,
        config: lightConfig,
        scopeId: 'topola-oaks-export',
      });
      try {
        exportChartInstance.update(
          { startIndi: renderedRootId, baseGeneration, collapsed },
          { animate: false },
        );
        return await exportChart(format, exportSvg, exportSize, locale, options);
      } finally {
        exportChartInstance.dispose();
      }
    }
    return exportChart(format, viewport.getSvg(), viewport.getChartSize(), locale, options);
  }

  return {
    /** Initializes plugin state from the host shell, loads initial data, and renders the first chart. */
    async onInit(init: InitPayload, ctx) {
      ctxRef = ctx;
      locale = init.locale;
      renderedRootId = null;
      pendingRootId = init.rootPersonId;
      selectedPersonId = init.selectedPersonId;
      baseGeneration = 0;
      nodeGenerations = new Map();
      hasLoadError = false;
      hasFocusedRoot = false;
      lastLayoutOrigin = undefined;
      lastRootFocus = undefined;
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
      viewport.resetNoticeDismissed();
      try {
        const completed = await renderController.run(async (token) => {
          const { resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId: init.rootPersonId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return false;
          renderedRootId = resolvedRootId;
          pendingRootId = null;
          clearLoadError();
          // Initial paint fits cleanly into view; subsequent clicks & navigation glide with animations
          drawChart({ animate: false, rebuildConfig: true, resetPosition: 'fit' });
          scheduleBackgroundMedia(ctx, token);
          return true;
        });
        if (!completed && pendingRootId === init.rootPersonId) {
          pendingRootId = null;
        }
      } catch (err) {
        if (pendingRootId === init.rootPersonId) {
          pendingRootId = null;
        }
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
      if (personId === pendingRootId) return;
      if (personId === renderedRootId && pendingRootId === null && chartInstance) return;
      const targetBaseGen = personId ? (nodeGenerations.get(personId) ?? 0) : 0;
      pendingRootId = personId;
      try {
        const completed = await renderController.run(async (token) => {
          const { graphChanged, resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId: personId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return false;
          renderedRootId = resolvedRootId;
          pendingRootId = null;
          baseGeneration = targetBaseGen;
          clearLoadError();
          drawChart({ animate: true, rebuildConfig: graphChanged, resetPosition: 'focus' });
          scheduleBackgroundMedia(ctx, token);
          return true;
        });
        if (!completed && pendingRootId === personId) {
          pendingRootId = null;
        }
      } catch (err) {
        if (pendingRootId === personId) {
          pendingRootId = null;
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
      if (chartInstance && renderedRootId && dataStore.hasPerson(renderedRootId)) {
        const graph = dataStore.getGraph();
        if (graph) {
          chartInstance.patchConfig({ schemes: buildSchemes(graph) });
        }
      }
      syncToolbar();
    },
    /** Applies light/dark theme tokens when the host shell switches themes. */
    onThemeChange(nextTheme) {
      theme = nextTheme;
      viewport.setTheme(nextTheme);
      if (chartInstance && renderedRootId) {
        drawChart({ animate: false, rebuildConfig: true, resetPosition: 'compensate' });
      }
    },
    /** Applies updated chart settings, fetches any newly required generations, and re-renders. */
    async onSettingsChange(nextSettings, ctx) {
      settings = mergeSettings(DEFAULT_SETTINGS, nextSettings);
      const targetRootId = pendingRootId ?? renderedRootId;
      pendingRootId = targetRootId;
      try {
        const completed = await renderController.run(async (token) => {
          const { resolvedRootId } = await dataStore.fetchData(
            ctx,
            { rootPersonId: targetRootId, selectedPersonId, settings, locale },
            token.signal,
          );
          if (!token.isCurrent()) return false;
          renderedRootId = resolvedRootId;
          pendingRootId = null;
          clearLoadError();
          drawChart({ animate: true, rebuildConfig: true, resetPosition: 'fit' });
          scheduleBackgroundMedia(ctx, token);
          return true;
        });
        if (!completed && pendingRootId === targetRootId) {
          pendingRootId = null;
        }
      } catch (err) {
        if (pendingRootId === targetRootId) {
          pendingRootId = null;
        }
        handleQueryError(err);
      }
    },
    /** Updates the active locale, pushes a localized settings schema to the shell, and redraws labels. */
    onLocaleChange(nextLocale, ctx) {
      locale = nextLocale;
      ctx.setSettingsSchema(buildSettingsSchema(locale));
      dataStore.rebuildGraph(locale);
      if (hasLoadError && !chartInstance) {
        viewport.renderError(locale);
        syncToolbar();
        return;
      }
      drawChart({ animate: false, rebuildConfig: true, resetPosition: 'compensate' });
      if (hasLoadError && chartInstance) {
        viewport.setErrorNotice(locale);
      }
    },
    /** Exports the current chart view as standalone SVG, PNG, PDF, or printable HTML. */
    async onExport(format, options) {
      return exportWithPaperTheme(format, options);
    },
    onDestroy() {
      renderController.cancel();
      disposeChart();
      dataStore.destroy();
      viewport.destroy();
      ctxRef = null;
      renderedRootId = null;
      pendingRootId = null;
      selectedPersonId = null;
      nodeGenerations = new Map();
      hasLoadError = false;
      hasFocusedRoot = false;
      lastLayoutOrigin = undefined;
      lastRootFocus = undefined;
    },
  };
}

autoMountPlugin<'simple'>(createTopolaPluginCallbacks);
