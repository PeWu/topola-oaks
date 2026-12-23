// @vitest-environment jsdom
import { createMockPluginHost } from '@oaksjs/devtools/test-harness';
import { createPlugin, type SimpleData } from '@oaksjs/plugin';
import type { ChartConfig, LayoutResult } from 'topola/core';
import type { TextBoxTheme } from 'topola/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let capped = false;
const mockChartInstances: Array<{
  config: ChartConfig<TextBoxTheme>;
  update: ReturnType<typeof vi.fn>;
  setConfig: ReturnType<typeof vi.fn>;
  patchConfig: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}> = [];

vi.mock('topola/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('topola/core')>();
  return {
    ...actual,
    createChart: vi.fn((opts: { svg: SVGSVGElement; config: ChartConfig<TextBoxTheme> }) => {
      let currentConfig = opts.config;
      const emitLayout = (animated: boolean) => {
        const layout: LayoutResult = {
          size: [600, 400],
          origin: [300, 200],
          nodes: [
            {
              id: 'N1',
              indiId: 'I1',
              generation: 0,
              isRoot: true,
              x: 0,
              y: 0,
              bounds: { x: 0, y: 0, width: 100, height: 60 },
              regions: [],
            },
            {
              id: 'N2',
              indiId: 'I2',
              generation: -1,
              isRoot: false,
              x: 0,
              y: -120,
              bounds: { x: 0, y: 0, width: 100, height: 60 },
              regions: [],
            },
          ],
          links: [],
          problems: capped ? [{ code: 'NODE_LIMIT_REACHED' }] : [],
        } as unknown as LayoutResult;
        currentConfig.onLayout?.(layout, { animated });
      };
      const instance = {
        get config() {
          return currentConfig;
        },
        update: vi.fn((_state: unknown, updateOpts?: { animate?: boolean }) => {
          emitLayout(Boolean(updateOpts?.animate));
          return { finished: Promise.resolve() };
        }),
        setConfig: vi.fn(
          (
            nextConfig: ChartConfig<TextBoxTheme>,
            _state: unknown,
            updateOpts?: { animate?: boolean },
          ) => {
            currentConfig = nextConfig;
            emitLayout(Boolean(updateOpts?.animate));
          },
        ),
        patchConfig: vi.fn((patch: Partial<ChartConfig<TextBoxTheme>>) => {
          currentConfig = { ...currentConfig, ...patch };
        }),
        dispose: vi.fn(),
      };
      mockChartInstances.push(instance);
      return instance;
    }),
  };
});

import { createTopolaPluginCallbacks } from './index.js';

const SAMPLE_DATA: SimpleData = {
  individuals: [
    {
      id: 'I1',
      name: { full: 'Jan Kowalski', given: 'Jan', surname: 'Kowalski' },
      sex: 'M',
      famc: ['F1'],
      fams: [],
      mediaIds: [],
    },
    {
      id: 'I2',
      name: { full: 'Anna Kowalska', given: 'Anna', surname: 'Kowalska' },
      sex: 'F',
      famc: [],
      fams: ['F1'],
      mediaIds: [],
    },
  ],
  families: [{ id: 'F1', wife: 'I2', children: ['I1'] }],
};

describe('topola-oaks protocol & lifecycle', () => {
  beforeEach(() => {
    capped = false;
    mockChartInstances.length = 0;
    document.body.innerHTML = '<div id="app"></div>';
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('handles onInit, mounts viewport, and returns schema & supportedExports', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    const ready = await host.init({
      rootPersonId: 'I1',
      selectedPersonId: null,
      locale: 'en',
      theme: 'light',
    });
    await host.flush();

    expect(ready.supportedExports).toEqual(['svg', 'png', 'pdf', 'print-html']);
    expect(ready.settingsSchema.sections.length).toBe(2);
    expect(document.getElementById('topola-chart')?.getAttribute('role')).toBe('region');
    expect(mockChartInstances).toHaveLength(1);
    expect(mockChartInstances[0]!.update).toHaveBeenCalledWith(
      expect.objectContaining({ startIndi: 'I1' }),
      { animate: false },
    );

    plugin.destroy();
    host.close();
  });

  it('handles onRootPersonChange and onSelectedPersonChange', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1', selectedPersonId: null });
    await host.flush();

    await host.setSelectedPerson('I2');
    const pill = document.querySelector('.oaks-selection-pill') as HTMLElement | null;
    expect(pill).not.toBeNull();
    expect(pill?.hidden).toBe(false);
    expect(pill?.textContent).toContain('Anna Kowalska');

    await host.setRootPerson('I2');
    expect(mockChartInstances[0]!.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ startIndi: 'I2' }),
      { animate: true },
    );

    plugin.destroy();
    host.close();
  });

  it('resets omitted keys to DEFAULT_SETTINGS on onSettingsChange', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({
      rootPersonId: 'I1',
      settings: { chartType: 'ancestors', direction: 'right', ancestorGenerations: 6 },
    });
    await host.flush();
    expect(mockChartInstances[0]!.config.direction).toBe('right');
    expect(mockChartInstances[0]!.config.maxAncestorGenerations).toBe(6);

    // Send empty settings object -> must restore DEFAULT_SETTINGS (direction: 'down', ancestorGenerations: 4)
    await host.setSettings({});
    expect(mockChartInstances[0]!.setConfig).toHaveBeenCalled();
    expect(mockChartInstances[0]!.config.direction).toBe('down');
    expect(mockChartInstances[0]!.config.maxAncestorGenerations).toBe(4);
    expect(mockChartInstances[0]!.config.maxDescendantGenerations).toBe(4);

    plugin.destroy();
    host.close();
  });

  it('pushes localized settings schema on onLocaleChange and applies theme on onThemeChange', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1', locale: 'en', theme: 'light' });
    await host.flush();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await host.setTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    await host.setLocale('pl');
    await vi.waitFor(() => expect(host.settingsSchemas.length).toBeGreaterThanOrEqual(1));
    const lastSchema = host.settingsSchemas[host.settingsSchemas.length - 1]!;
    expect(lastSchema.sections[0]?.title).toBe('Układ wykresu');
    expect(mockChartInstances[0]!.setConfig).toHaveBeenCalled();

    plugin.destroy();
    host.close();
  });

  it('swallows OaksProtocolError(CANCELLED) without reporting a fatal error', async () => {
    let callCount = 0;
    const host = createMockPluginHost({
      sourceInfo: { isEager: false },
      onGetAncestors: async () => {
        callCount += 1;
        if (callCount > 1) {
          throw {
            code: 'CANCELLED',
            message: 'Request cancelled',
            retryable: true,
          };
        }
        return { format: 'simple', data: SAMPLE_DATA, complete: false };
      },
      onGetDescendants: async () => ({
        format: 'simple',
        data: { individuals: [], families: [] },
        complete: false,
      }),
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1' });
    await host.flush();
    await host.setRootPerson('I2');
    await host.flush();

    expect(host.fatalErrors).toEqual([]);

    plugin.destroy();
    host.close();
  });

  it('renders empty state when dataset is empty or rootPersonId is null and disposes cleanly on onDestroy', async () => {
    const host = createMockPluginHost({
      defaultData: { individuals: [], families: [] },
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: null, selectedPersonId: null });
    await host.flush();

    expect(mockChartInstances).toHaveLength(0);
    const emptyEl = document.querySelector('.oaks-empty') as HTMLElement | null;
    expect(emptyEl).not.toBeNull();
    expect(emptyEl?.hidden).toBe(false);
    expect(emptyEl?.textContent).toContain('No people to display.');

    plugin.destroy();
    expect(document.getElementById('app')?.childNodes.length).toBe(0);
    host.close();
  });

  it('disposes active chart instance on onDestroy', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1' });
    await host.flush();
    expect(mockChartInstances).toHaveLength(1);

    plugin.destroy();
    expect(mockChartInstances[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(document.getElementById('app')?.childNodes.length).toBe(0);
    host.close();
  });

  it('recovers from non-CANCELLED query errors in onInit and subsequent updates without fatal errors', async () => {
    const initHost = createMockPluginHost({
      sourceInfo: { isEager: true },
      onGetAll: async () => {
        throw new Error('Network offline');
      },
    });
    const initPlugin = createPlugin(createTopolaPluginCallbacks(), { port: initHost.port });

    const ready = await initHost.init({ rootPersonId: 'I1', locale: 'en' });
    await initHost.flush();
    expect(ready.supportedExports).toEqual(['svg', 'png', 'pdf', 'print-html']);
    expect(initHost.fatalErrors).toEqual([]);
    const emptyEl = document.querySelector('.oaks-empty') as HTMLElement | null;
    expect(emptyEl?.hidden).toBe(false);
    expect(emptyEl?.textContent).toContain('Could not load genealogy data');

    initPlugin.destroy();
    initHost.close();

    // Subsequent query failure keeps the existing chart mounted and shows a dismissible notice
    document.body.innerHTML = '<div id="app"></div>';
    let ancCalls = 0;
    const updateHost = createMockPluginHost({
      sourceInfo: { isEager: false },
      onGetAncestors: async () => {
        ancCalls += 1;
        if (ancCalls === 2 || ancCalls === 3) {
          throw new Error('Upstream timeout');
        }
        return { format: 'simple', data: SAMPLE_DATA, complete: false };
      },
      onGetDescendants: async () => ({
        format: 'simple',
        data: { individuals: [], families: [] },
        complete: false,
      }),
    });
    const updatePlugin = createPlugin(createTopolaPluginCallbacks(), { port: updateHost.port });

    await updateHost.init({ rootPersonId: 'I1', locale: 'en' });
    await updateHost.flush();
    expect(mockChartInstances).toHaveLength(1);

    await updateHost.setRootPerson('I2');
    await updateHost.flush();

    expect(updateHost.fatalErrors).toEqual([]);
    expect(mockChartInstances[0]!.dispose).not.toHaveBeenCalled();
    const notice = document.querySelector('.oaks-notice') as HTMLElement | null;
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toContain('Could not load genealogy data');

    await updateHost.setSettings({});
    expect(notice?.textContent).toContain('Could not load genealogy data');
    await updateHost.setSettings({});
    await vi.waitFor(() => expect(ancCalls).toBe(4));
    await vi.waitFor(() => expect(mockChartInstances[0]!.setConfig).toHaveBeenCalled());
    expect(
      updateHost.queries.filter((q) => q.method === 'getAncestors').map((q) => q.params),
    ).toMatchObject(['I1', 'I2', 'I2', 'I2'].map((personId) => ({ personId })));
    expect(mockChartInstances[0]!.setConfig).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ startIndi: 'I2' }),
      expect.anything(),
    );
    updatePlugin.destroy();
    updateHost.close();
  });

  it('selects on single-click and re-roots on double-click in onPersonClick', async () => {
    const host = createMockPluginHost({
      sourceInfo: { isEager: true },
      defaultData: SAMPLE_DATA,
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1', selectedPersonId: null, locale: 'pl' });
    await host.flush();
    const chart = mockChartInstances[0]!;

    // Verify localized labels & maxNodes cap
    expect(chart.config.maxNodes).toBe(20_000);
    expect(
      chart.config.expanderLabel?.({
        nodeId: 'N1',
        slot: 'indiParents',
        state: 'plus',
        node: {} as never,
      }),
    ).toBe('Rodzice');
    expect(
      chart.config.expanderLabel?.({
        nodeId: 'N1',
        slot: 'children',
        state: 'minus',
        node: {} as never,
      }),
    ).toBe('Dzieci');
    expect(chart.config.personLabel?.({ personId: 'I2', node: {} as never })).toBe('Anna Kowalska');

    // Single click selects only (does not re-root) and updates schemes via patchConfig
    const updateCallsBefore = chart.update.mock.calls.length;
    chart.config.onPersonClick?.({
      id: 'I2',
      nodeId: 'N2',
      generation: -1,
      modifiers: { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false },
      event: new MouseEvent('click', { detail: 1 }),
      trigger: 'click',
    });
    await host.flush();
    expect(host.selectedPeople).toContain('I2');
    expect(host.rootRequests).toEqual([]);
    expect(chart.update).toHaveBeenCalledTimes(updateCallsBefore);
    expect(chart.patchConfig).toHaveBeenCalledTimes(1);

    // Double click selects and re-roots
    chart.config.onPersonClick?.({
      id: 'I2',
      nodeId: 'N2',
      generation: -1,
      modifiers: { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false },
      event: new MouseEvent('click', { detail: 2 }),
      trigger: 'dblclick',
    });
    await host.flush();
    expect(host.rootRequests).toContain('I2');
    expect(chart.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ startIndi: 'I2', baseGeneration: -1 }),
      { animate: true },
    );

    plugin.destroy();
    host.close();
  });

  it('applies dark theme presets, card maxWidth, light-paper export, and localized off-graph pill', async () => {
    const host = createMockPluginHost({
      sourceInfo: { isEager: true },
      defaultData: SAMPLE_DATA,
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1', selectedPersonId: null, locale: 'en', theme: 'dark' });
    await host.flush();
    const chart = mockChartInstances[0]!;
    expect(chart.config.theme?.boxFill).toBe('#1e293b');
    expect(chart.config.theme?.maxWidth).toBe(260);

    // Off-graph selection shows localized fallback instead of raw internal ID
    await host.setSelectedPerson('I_OFF_GRAPH');
    const pill = document.querySelector('.oaks-selection-pill') as HTMLElement | null;
    expect(pill?.hidden).toBe(false);
    expect(pill?.textContent).toContain('Selected person');
    expect(pill?.textContent).not.toContain('I_OFF_GRAPH');

    // External onRootPersonChange preserves tracked baseGeneration from layout
    await host.setRootPerson('I2');
    expect(chart.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ startIndi: 'I2', baseGeneration: -1 }),
      { animate: true },
    );

    // Dark-mode export renders a temporary light-paper chart and disposes it
    const svgRes = await host.exportChart('svg');
    expect(svgRes.mimeType).toBe('image/svg+xml');
    expect(mockChartInstances).toHaveLength(2);
    expect(mockChartInstances[1]!.config.theme?.boxFill).toBeUndefined();
    expect(mockChartInstances[1]!.dispose).toHaveBeenCalledTimes(1);

    plugin.destroy();
    host.close();
  });

  it('re-localizes active error states on onLocaleChange instead of showing empty state', async () => {
    const host = createMockPluginHost({
      sourceInfo: { isEager: true },
      onGetAll: async () => {
        throw new Error('Offline');
      },
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });

    await host.init({ rootPersonId: 'I1', locale: 'en' });
    await host.flush();
    const emptyEl = document.querySelector('.oaks-empty') as HTMLElement | null;
    expect(emptyEl?.textContent).toContain('Could not load genealogy data');

    await host.setLocale('PL-pl');
    expect(emptyEl?.textContent).toContain('Nie udało się wczytać danych genealogicznych');

    plugin.destroy();
    host.close();
  });

  it('returns ready before a delayed query, blocks empty export, and supersedes the first root', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = createMockPluginHost({
      sourceInfo: { isEager: false },
      defaultData: SAMPLE_DATA,
      onGetDescendants: async ({ personId }) => {
        if (personId === 'I1') await gate;
        return { format: 'simple', data: SAMPLE_DATA, complete: true };
      },
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });
    try {
      await host.init({ rootPersonId: 'I1' });
      expect(document.querySelector('.oaks-empty')?.textContent).toContain('Loading');
      await expect(host.exportChart('svg')).rejects.toThrow('No chart');
      await host.setLocale('pl');
      expect(document.querySelector('.oaks-empty')?.textContent).toContain('Wczytywanie');
      await host.setRootPerson('I2');
      release();
      await host.flush();
      expect(host.cancelledRequestIds.length).toBeGreaterThan(0);
      expect((await host.exportChart('svg')).mimeType).toBe('image/svg+xml');
      await host.setRootPerson(null);
      expect(document.querySelector('.person-region')).toBeNull();
      expect(document.querySelector('.oaks-empty')?.textContent).toContain('Brak osób');
      await host.setRootPerson('I1');
      expect(
        host.queries.filter((q) => q.method === 'getDescendants').map((q) => q.params),
      ).toMatchObject(['I1', 'I2', 'I1'].map((personId) => ({ personId })));
      expect(host.queries.some((q) => q.method === 'getAll')).toBe(false);
      expect(host.fatalErrors).toEqual([]);
    } finally {
      release();
      plugin.destroy();
      host.close();
    }
  });
  it('warns on capped layouts and exports a fresh static light chart', async () => {
    const host = createMockPluginHost({ defaultData: SAMPLE_DATA });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });
    try {
      capped = true;
      await host.init({ rootPersonId: 'I1' });
      await host.flush();
      const notice = document.querySelector<HTMLElement>('.oaks-notice')!;
      expect(notice.textContent).toContain('chart limit');
      await host.setLocale('pl');
      expect(notice.textContent).toContain('limitu wykresu');
      const result = await host.exportChart('svg');
      expect(result.data).toContain('limitu wykresu');
      expect(mockChartInstances[1]!.update).toHaveBeenCalledWith(
        expect.objectContaining({ startIndi: 'I1' }),
        { animate: false },
      );
      expect(mockChartInstances[1]!.dispose).toHaveBeenCalledOnce();
      capped = false;
      await host.setRootPerson('I2');
      expect(notice.hidden).toBe(true);
    } finally {
      plugin.destroy();
      host.close();
    }
  });

  it('patches schemes in place on colorScheme-only changes without resetting zoom or re-fetching', async () => {
    const host = createMockPluginHost({
      sourceInfo: { isEager: false },
      defaultData: SAMPLE_DATA,
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });
    try {
      await host.init({ rootPersonId: 'I1', selectedPersonId: 'I2', locale: 'en' });
      await host.flush();
      const chart = mockChartInstances[0]!;
      const svg = document.getElementById('topola-chart') as unknown as SVGSVGElement;
      const initialTransform = svg.style.transform;

      // Zoom in manually and record the resulting transform
      const zoomInBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
      expect(zoomInBtn).not.toBeNull();
      zoomInBtn!.click();
      const zoomedTransform = svg.style.transform;
      expect(zoomedTransform).not.toBe(initialTransform);

      const queriesBefore = host.queries.length;
      const setConfigBefore = chart.setConfig.mock.calls.length;
      const updateBefore = chart.update.mock.calls.length;

      await host.setSettings({ colorScheme: 'sex' });
      await host.flush();

      expect(chart.patchConfig).toHaveBeenCalledTimes(1);
      expect(chart.config.schemes?.map((s) => s.id)).toEqual(['sex', 'oaks-selection']);
      expect(chart.setConfig).toHaveBeenCalledTimes(setConfigBefore);
      expect(chart.update).toHaveBeenCalledTimes(updateBefore);
      expect(host.queries.length).toBe(queriesBefore);
      expect(svg.style.transform).toBe(zoomedTransform);

      await host.setSettings({ colorScheme: 'none' });
      await host.flush();

      expect(chart.patchConfig).toHaveBeenCalledTimes(2);
      expect(chart.config.schemes?.map((s) => s.id)).toEqual(['oaks-selection']);
      expect(chart.setConfig).toHaveBeenCalledTimes(setConfigBefore);
      expect(host.queries.length).toBe(queriesBefore);
      expect(svg.style.transform).toBe(zoomedTransform);

      // Exports reflect the updated color scheme
      await host.exportChart('svg');
      expect(mockChartInstances[1]!.config.schemes).toEqual([]);
    } finally {
      plugin.destroy();
      host.close();
    }
  });

  it('rebuilds config without resetting zoom or re-fetching on card appearance option changes', async () => {
    const dataWithMedia: SimpleData = {
      ...SAMPLE_DATA,
      individuals: SAMPLE_DATA.individuals.map((ind) =>
        ind.id === 'I1' ? { ...ind, mediaIds: ['M1'], primaryMediaId: 'M1' } : ind,
      ),
    };
    const host = createMockPluginHost({
      sourceInfo: { isEager: false },
      defaultData: dataWithMedia,
    });
    const plugin = createPlugin(createTopolaPluginCallbacks(), { port: host.port });
    try {
      await host.init({
        rootPersonId: 'I1',
        locale: 'en',
        theme: 'dark',
        settings: { look: 'simple' },
      });
      await host.flush();
      const chart = mockChartInstances[0]!;
      const svg = document.getElementById('topola-chart') as unknown as SVGSVGElement;
      const zoomInBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
      zoomInBtn.click();
      const zoomedTransform = svg.style.transform;

      const dataQueriesCount = () =>
        host.queries.filter(
          (q) =>
            q.method === 'getAncestors' || q.method === 'getDescendants' || q.method === 'getAll',
        ).length;
      const queriesBefore = dataQueriesCount();

      // Switch look: simple -> detailed (must rebuild with detailed theme and preserve zoom)
      await host.setSettings({ look: 'detailed' });
      await host.flush();
      expect(chart.setConfig).toHaveBeenCalledTimes(1);
      expect(chart.config.theme?.boxFill).toBe('#1e293b');
      expect(dataQueriesCount()).toBe(queriesBefore);
      expect(svg.style.transform).toBe(zoomedTransform);

      // Toggle showIds, showSex, showOccupations without resetting zoom or re-fetching
      await host.setSettings({
        look: 'detailed',
        showIds: true,
        showSex: false,
        showOccupations: true,
        colorScheme: 'sex',
      });
      await host.flush();
      expect(chart.setConfig).toHaveBeenCalledTimes(2);
      expect(chart.config.schemes?.map((s) => s.id)).toEqual(['sex', 'oaks-selection']);
      expect(dataQueriesCount()).toBe(queriesBefore);
      expect(svg.style.transform).toBe(zoomedTransform);

      // Structural option (direction) still triggers a full load/refit
      await host.setSettings({ direction: 'right' });
      await host.flush();
      expect(dataQueriesCount()).toBeGreaterThan(queriesBefore);
      expect(svg.style.transform).not.toBe(zoomedTransform);
    } finally {
      plugin.destroy();
      host.close();
    }
  });
});
