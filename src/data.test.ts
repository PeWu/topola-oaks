import type { OaksPluginContext, SimpleData, SimpleIndividual } from '@oaksjs/plugin';
import { describe, expect, it, vi } from 'vitest';
import { createDataStore } from './data.js';
import { DEFAULT_SETTINGS } from './i18n.js';

function makePerson(id: string, overrides: Partial<SimpleIndividual> = {}): SimpleIndividual {
  return {
    id,
    name: { full: `Person ${id}`, given: 'Person', surname: id },
    sex: 'U',
    famc: [],
    fams: [],
    mediaIds: [],
    ...overrides,
  };
}

function makeMockCtx(options: {
  isEager: boolean;
  getAll?: OaksPluginContext<'simple'>['getAll'];
  getAncestors?: OaksPluginContext<'simple'>['getAncestors'];
  getDescendants?: OaksPluginContext<'simple'>['getDescendants'];
  getMediaObjectUrl?: OaksPluginContext<'simple'>['getMediaObjectUrl'];
  revokeMediaObjectUrl?: OaksPluginContext<'simple'>['revokeMediaObjectUrl'];
}): OaksPluginContext<'simple'> {
  return {
    init: {
      protocolVersion: '1',
      format: 'simple',
      rootPersonId: 'I1',
      selectedPersonId: null,
      theme: 'light',
      locale: 'en',
      settings: {},
      sourceInfo: {
        isEager: options.isEager,
        title: 'Test',
      },
    },
    getPeople: vi.fn(),
    getAll:
      options.getAll ??
      vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [], families: [] },
        complete: true,
      })),
    getAncestors:
      options.getAncestors ??
      vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [], families: [] },
        complete: false,
      })),
    getDescendants:
      options.getDescendants ??
      vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [], families: [] },
        complete: false,
      })),
    getMedia: vi.fn(),
    getMediaObjectUrl: options.getMediaObjectUrl ?? vi.fn(async (id: string) => `blob:media-${id}`),
    revokeMediaObjectUrl: options.revokeMediaObjectUrl ?? vi.fn(),
    openPersonLink: vi.fn(),
    selectPerson: vi.fn(),
    setRootPerson: vi.fn(),
    setPluginState: vi.fn(),
    setSettingsSchema: vi.fn(),
    reportFatalError: vi.fn(),
  } as unknown as OaksPluginContext<'simple'>;
}

describe('createDataStore', () => {
  it('reports hasPerson false when rootPersonId is missing from returned data', async () => {
    const store = createDataStore();
    const ctx = makeMockCtx({
      isEager: false,
      getAncestors: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [makePerson('I2')], families: [] },
        complete: false,
      })),
      getDescendants: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [], families: [] },
        complete: false,
      })),
    });

    const res = await store.fetchData(ctx, {
      rootPersonId: 'I_MISSING',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'hourglass' },
    });

    expect(res.resolvedRootId).toBe('I_MISSING');
    expect(store.hasPerson('I_MISSING')).toBe(false);
    expect(store.hasPerson('I2')).toBe(true);
  });

  it('merges lazy queries, detects metadata enrichment, and derives datasetComplete', async () => {
    const store = createDataStore();
    let call = 0;

    const getAncestors = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        const data: SimpleData = {
          individuals: [
            makePerson('I1', { name: { full: '' }, sex: 'U', famc: ['F1'] }),
            makePerson('I2', { fams: ['F1'] }),
          ],
          families: [{ id: 'F1', husb: 'I2', children: ['I1'] }],
        };
        return { format: 'simple' as const, data, complete: false };
      }
      // Second call enriches I1 metadata without adding new IDs or family links
      const data: SimpleData = {
        individuals: [
          makePerson('I1', {
            name: { full: 'Anna Nowak', given: 'Anna', surname: 'Nowak' },
            sex: 'F',
            birth: { date: { year: 1980 }, place: 'Gdansk' },
            primaryMediaId: 'M1',
            mediaIds: ['M1'],
            famc: ['F1'],
          }),
        ],
        families: [{ id: 'F1', husb: 'I2', children: ['I1'] }],
      };
      return { format: 'simple' as const, data, complete: true };
    });

    const getDescendants = vi.fn(async () => ({
      format: 'simple' as const,
      data: {
        individuals: [makePerson('I1', { name: { full: '' } })],
        families: [],
      },
      complete: true,
    }));

    const ctx = makeMockCtx({ isEager: false, getAncestors, getDescendants });

    const first = await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'hourglass' },
    });
    expect(first.graphChanged).toBe(true);
    // One query returned complete: false -> datasetComplete must be false
    expect(store.isComplete()).toBe(false);

    const second = await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'hourglass' },
    });
    expect(second.graphChanged).toBe(true);
    // Both queries returned complete: true -> datasetComplete must be true
    expect(store.isComplete()).toBe(true);
    expect(store.getPerson('I1')).toMatchObject({
      name: { full: 'Anna Nowak', given: 'Anna', surname: 'Nowak' },
      sex: 'F',
      primaryMediaId: 'M1',
      birth: { date: { year: 1980 }, place: 'Gdansk' },
    });

    // Identical third call produces no changes
    const third = await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'hourglass' },
    });
    expect(third.graphChanged).toBe(false);
  });

  it('forwards AbortSignal and revokes cached media URLs on destroy()', async () => {
    const store = createDataStore();
    const ac = new AbortController();
    const getAll = vi.fn(async () => ({
      format: 'simple' as const,
      data: {
        individuals: [makePerson('I1', { primaryMediaId: 'M1', mediaIds: ['M1'] })],
        families: [],
      },
      complete: true,
    }));
    const getMediaObjectUrl = vi.fn(async () => 'blob:portrait-m1');
    const revokeMediaObjectUrl = vi.fn();

    const ctx = makeMockCtx({
      isEager: true,
      getAll,
      getMediaObjectUrl,
      revokeMediaObjectUrl,
    });

    await store.fetchData(
      ctx,
      { rootPersonId: 'I1', selectedPersonId: null, settings: DEFAULT_SETTINGS },
      ac.signal,
    );
    expect(getAll).toHaveBeenCalledWith({ signal: ac.signal });

    const loaded = await store.loadNeighborhoodMedia(
      ctx,
      { rootPersonId: 'I1', selectedPersonId: null, settings: DEFAULT_SETTINGS },
      ac.signal,
    );
    expect(loaded).toBe(true);
    expect(getMediaObjectUrl).toHaveBeenCalledWith('M1', {
      maxWidth: 160,
      maxHeight: 160,
      signal: expect.any(AbortSignal),
    });

    store.destroy();
    expect(revokeMediaObjectUrl).toHaveBeenCalledWith('blob:portrait-m1');
  });

  it('merges All relatives data into cumulative store on lazy sources without discarding rootPersonId', async () => {
    const store = createDataStore();
    const ctx = makeMockCtx({
      isEager: false,
      getAncestors: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [makePerson('I_ROOT')], families: [] },
        complete: false,
      })),
      getDescendants: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [], families: [] },
        complete: false,
      })),
      getAll: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [makePerson('I_OTHER')], families: [] },
        complete: false,
      })),
    });

    await store.fetchData(ctx, {
      rootPersonId: 'I_ROOT',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'hourglass' },
    });
    expect(store.hasPerson('I_ROOT')).toBe(true);

    const res = await store.fetchData(ctx, {
      rootPersonId: 'I_ROOT',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'relatives' },
    });

    expect(res.graphChanged).toBe(true);
    expect(res.resolvedRootId).toBe('I_ROOT');
    expect(store.hasPerson('I_ROOT')).toBe(true);
    expect(store.hasPerson('I_OTHER')).toBe(true);
    expect(store.getPerson('I_ROOT')?.id).toBe('I_ROOT');
    expect(store.isComplete()).toBe(false);
  });

  it('rebuilds the ModelGraph when rebuildGraph(locale) is called', async () => {
    const store = createDataStore();
    const ctx = makeMockCtx({
      isEager: true,
      getAll: vi.fn(async () => ({
        format: 'simple' as const,
        data: { individuals: [makePerson('I1')], families: [] },
        complete: true,
      })),
    });

    await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: DEFAULT_SETTINGS,
      locale: 'en',
    });
    const firstGraph = store.getGraph();
    expect(firstGraph).not.toBeNull();

    store.rebuildGraph('pl');
    const secondGraph = store.getGraph();
    expect(secondGraph).not.toBeNull();
    expect(secondGraph).not.toBe(firstGraph);
  });

  it('merges occupations, titles, notes, and alternateNames and detects enrichment', async () => {
    const store = createDataStore();
    let call = 0;
    const getAncestors = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          format: 'simple' as const,
          data: {
            individuals: [
              makePerson('I1', {
                occupations: ['Farmer'],
                titles: ['Mr'],
                notes: ['First note'],
                alternateNames: [{ full: 'Jan Nowak', surname: 'Nowak' }],
              }),
            ],
            families: [],
          },
          complete: false,
        };
      }
      return {
        format: 'simple' as const,
        data: {
          individuals: [
            makePerson('I1', {
              occupations: ['Farmer', 'Blacksmith'],
              titles: ['Dr'],
              notes: ['Second note'],
              alternateNames: [
                { full: 'Jan Nowak', surname: 'Nowak' },
                { full: 'Jan Kowal', surname: 'Kowal' },
              ],
            }),
          ],
          families: [],
        },
        complete: false,
      };
    });

    const ctx = makeMockCtx({ isEager: false, getAncestors });

    await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'ancestors' },
    });

    const enriched = await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: { ...DEFAULT_SETTINGS, chartType: 'ancestors' },
    });

    expect(enriched.graphChanged).toBe(true);
    expect(store.getPerson('I1')).toMatchObject({
      occupations: ['Farmer', 'Blacksmith'],
      titles: ['Mr', 'Dr'],
      notes: ['First note', 'Second note'],
      alternateNames: [
        { full: 'Jan Nowak', surname: 'Nowak' },
        { full: 'Jan Kowal', surname: 'Kowal' },
      ],
    });
  });

  it('does not call getAll on lazy sources when rootPersonId is null', async () => {
    const store = createDataStore();
    const getAll = vi.fn();
    const getAncestors = vi.fn();
    const getDescendants = vi.fn();
    const ctx = makeMockCtx({ isEager: false, getAll, getAncestors, getDescendants });

    const res = await store.fetchData(ctx, {
      rootPersonId: null,
      selectedPersonId: null,
      settings: DEFAULT_SETTINGS,
    });

    expect(res.resolvedRootId).toBeNull();
    expect(getAll).not.toHaveBeenCalled();
    expect(getAncestors).not.toHaveBeenCalled();
    expect(getDescendants).not.toHaveBeenCalled();
  });

  it('falls back to mediaIds[0] when primaryMediaId is absent', async () => {
    const store = createDataStore();
    const getAll = vi.fn(async () => ({
      format: 'simple' as const,
      data: {
        individuals: [makePerson('I1', { mediaIds: ['M_FALLBACK'] })],
        families: [],
      },
      complete: true,
    }));
    const getMediaObjectUrl = vi.fn(async () => 'blob:fallback-m');
    const ctx = makeMockCtx({ isEager: true, getAll, getMediaObjectUrl });

    await store.fetchData(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: DEFAULT_SETTINGS,
    });
    const loaded = await store.loadNeighborhoodMedia(ctx, {
      rootPersonId: 'I1',
      selectedPersonId: null,
      settings: DEFAULT_SETTINGS,
    });

    expect(loaded).toBe(true);
    expect(getMediaObjectUrl).toHaveBeenCalledWith('M_FALLBACK', expect.any(Object));
  });
  it.each(['A', 'C'])(
    'loads portraits through selected B from %s, except on simple cards',
    async (rootPersonId) => {
      const store = createDataStore();
      const ctx = makeMockCtx({
        isEager: true,
        getAll: async () => ({
          format: 'simple',
          complete: true,
          data: {
            individuals: [
              makePerson('A', { fams: ['AB'], mediaIds: ['MA'] }),
              makePerson('B', { famc: ['AB'], fams: ['BC'], mediaIds: ['MB'] }),
              makePerson('C', { famc: ['BC'], mediaIds: ['MC'] }),
            ],
            families: [
              { id: 'AB', husb: 'A', children: ['B'] },
              { id: 'BC', husb: 'B', children: ['C'] },
            ],
          },
        }),
      });
      const params = { rootPersonId, selectedPersonId: 'B', settings: DEFAULT_SETTINGS };
      await store.fetchData(ctx, params);
      await store.loadNeighborhoodMedia(ctx, {
        ...params,
        settings: { ...DEFAULT_SETTINGS, look: 'simple' },
      });
      expect(ctx.getMediaObjectUrl).not.toHaveBeenCalled();
      await store.loadNeighborhoodMedia(ctx, params);
      expect(vi.mocked(ctx.getMediaObjectUrl).mock.calls.map(([id]) => id)).toEqual([
        'M' + rootPersonId,
        'MB',
        rootPersonId === 'A' ? 'MC' : 'MA',
      ]);
      store.destroy();
    },
  );
});
