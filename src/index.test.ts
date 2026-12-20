// @vitest-environment jsdom
import { createMockPluginHost } from '@oaksjs/devtools/test-harness';
import { createPlugin, type SimpleData } from '@oaksjs/plugin';
import type { ChartConfig, LayoutResult } from 'topola/core';
import type { TextBoxTheme } from 'topola/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockChartInstances: Array<{
  config: ChartConfig<TextBoxTheme>;
  update: ReturnType<typeof vi.fn>;
  setConfig: ReturnType<typeof vi.fn>;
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
          nodes: [],
          links: [],
        } as unknown as LayoutResult;
        currentConfig.onLayout?.(layout, { animated });
      };
      const instance = {
        get config() {
          return currentConfig;
        },
        update: vi.fn((_state: unknown, updateOpts?: { animate?: boolean }) => {
          emitLayout(Boolean(updateOpts?.animate));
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
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await host.setTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    await host.setLocale('pl');
    expect(host.settingsSchemas.length).toBeGreaterThanOrEqual(1);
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
    expect(mockChartInstances).toHaveLength(1);

    plugin.destroy();
    expect(mockChartInstances[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(document.getElementById('app')?.childNodes.length).toBe(0);
    host.close();
  });
});
