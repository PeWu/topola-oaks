/**
 * Manages OAKS `SimpleData` loading (eager full fetch vs. lazy neighborhood merging),
 * priority-ordered portrait thumbnail preloading, and Topola `ModelGraph` caching.
 */

import type {
  OaksPluginContext,
  SettingsValues,
  SimpleData,
  SimpleEvent,
  SimpleFamily,
  SimpleIndividual,
  SimpleName,
  SubgraphResponse,
} from '@oaksjs/plugin';
import { createMediaCache, isPartialSubgraph, type MediaCache } from '@oaksjs/plugin/helpers';
import { createModelGraph, type ModelGraph } from 'topola/model';
import { clampGenerations, tr } from './i18n.js';
import { simpleDataToTopolaModel } from './topola-adapter.js';

export interface QueryParams {
  rootPersonId: string | null;
  selectedPersonId: string | null;
  settings: SettingsValues;
  locale?: string;
}

export interface DataStore {
  getData(): SimpleData;
  getGraph(): ModelGraph | null;
  isComplete(): boolean;
  hasPerson(id: string | null): boolean;
  getPerson(id: string | null): SimpleIndividual | undefined;
  /** Rebuilds the cached Topola `ModelGraph` for the given locale (e.g. on locale switch). */
  rebuildGraph(locale?: string): void;
  /**
   * Loads or expands genealogy data from the OAKS shell
   * and rebuilds the cached Topola `ModelGraph` when data changed.
   */
  fetchData(
    ctx: OaksPluginContext<'simple'>,
    params: QueryParams,
    signal?: AbortSignal,
  ): Promise<{ graphChanged: boolean; resolvedRootId: string | null }>;
  /**
   * Lazily fetches portrait thumbnails for the currently visible neighborhood.
   * Rebuilds the cached `ModelGraph` and returns `true` if any new portrait loaded.
   */
  loadNeighborhoodMedia(
    ctx: OaksPluginContext<'simple'>,
    params: QueryParams,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** Revokes cached portrait `blob:` URLs and releases media cache state. */
  destroy(): void;
}

/**
 * Traverses the visible neighborhood around `rootPersonId` (up to `maxAnc` ancestor and `maxDesc`
 * descendant generations, plus spouses and root's siblings) in priority order so nearby portraits
 * are fetched first on large datasets.
 */
function collectVisibleIndividuals(
  data: SimpleData,
  rootPersonId: string | null,
  selectedPersonId: string | null,
  maxAnc: number,
  maxDesc: number,
): SimpleIndividual[] {
  if (data.individuals.length === 0) return [];
  const indById = new Map<string, SimpleIndividual>(data.individuals.map((i) => [i.id, i]));
  const famById = new Map<string, SimpleData['families'][number]>(
    data.families.map((f) => [f.id, f]),
  );

  const visited = new Set<string>();
  const ordered: SimpleIndividual[] = [];
  /** Records an individual in traversal order the first time their ID is encountered. */
  const visit = (id: string | undefined | null) => {
    if (!id || visited.has(id)) return;
    const person = indById.get(id);
    if (!person) return;
    visited.add(id);
    ordered.push(person);
  };

  if (rootPersonId) visit(rootPersonId);
  if (selectedPersonId) visit(selectedPersonId);

  // Ancestors + spouses/siblings around root
  if (rootPersonId && indById.has(rootPersonId)) {
    // Output priority (including selection) must not prune either traversal.
    const ancestors = new Set([rootPersonId]);
    let ancFrontier = [rootPersonId];
    for (let g = 0; g <= maxAnc && ancFrontier.length > 0; g++) {
      const next: string[] = [];
      for (const pid of ancFrontier) {
        const p = indById.get(pid);
        if (!p) continue;
        for (const fid of p.fams) {
          const fam = famById.get(fid);
          if (!fam) continue;
          visit(fam.husb);
          visit(fam.wife);
        }
        if (g === maxAnc) continue;
        for (const fid of p.famc) {
          const fam = famById.get(fid);
          if (!fam) continue;
          if (g === 0) {
            for (const sib of fam.children) visit(sib);
          }
          for (const parId of [fam.husb, fam.wife]) {
            if (parId && !ancestors.has(parId)) {
              ancestors.add(parId);
              visit(parId);
              next.push(parId);
            }
          }
        }
      }
      ancFrontier = next;
    }

    // Descendants + spouses around root
    const descendants = new Set([rootPersonId]);
    let descFrontier = [rootPersonId];
    for (let g = 0; g < maxDesc && descFrontier.length > 0; g++) {
      const next: string[] = [];
      for (const pid of descFrontier) {
        const p = indById.get(pid);
        if (!p) continue;
        for (const fid of p.fams) {
          const fam = famById.get(fid);
          if (!fam) continue;
          visit(fam.husb);
          visit(fam.wife);
          for (const chId of fam.children) {
            if (!descendants.has(chId)) {
              descendants.add(chId);
              visit(chId);
              next.push(chId);
            }
          }
        }
      }
      descFrontier = next;
    }
  }

  return ordered.length > 0 ? ordered : data.individuals;
}

/** Returns the order-preserving union of two string arrays. */
function mergeUnique(a: readonly string[], b: readonly string[]): string[] {
  if (b.length === 0) return [...a];
  if (a.length === 0) return [...b];
  const seen = new Set(a);
  const out = [...a];
  for (const item of b) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function eventsEqual(a: SimpleEvent | undefined, b: SimpleEvent | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.place === b.place &&
    a.description === b.description &&
    a.type === b.type &&
    a.date?.year === b.date?.year &&
    a.date?.month === b.date?.month &&
    a.date?.day === b.date?.day &&
    a.date?.qualifier === b.date?.qualifier &&
    a.date?.raw === b.date?.raw &&
    a.date?.end?.year === b.date?.end?.year &&
    a.date?.end?.month === b.date?.end?.month &&
    a.date?.end?.day === b.date?.end?.day
  );
}

function stringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

function mergeAlternateNames(
  prev: readonly SimpleName[] | undefined,
  next: readonly SimpleName[] | undefined,
): SimpleName[] | undefined {
  const a = prev ?? [];
  const b = next ?? [];
  if (a.length === 0 && b.length === 0) return undefined;
  if (b.length === 0) return [...a];
  if (a.length === 0) return [...b];
  const seen = new Set(a.map((n) => `${n.full ?? ''}\0${n.given ?? ''}\0${n.surname ?? ''}`));
  const out = [...a];
  for (const item of b) {
    const key = `${item.full ?? ''}\0${item.given ?? ''}\0${item.surname ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function alternateNamesEqual(
  a: readonly SimpleName[] | undefined,
  b: readonly SimpleName[] | undefined,
): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (
      listA[i]!.full !== listB[i]!.full ||
      listA[i]!.given !== listB[i]!.given ||
      listA[i]!.surname !== listB[i]!.surname
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Merges two `SimpleIndividual` records for the same person across separate lazy queries
 * (e.g. `getAncestors` + `getDescendants`) without discarding previously loaded links or details.
 */
function mergeIndividual(
  prev: SimpleIndividual | undefined,
  next: SimpleIndividual,
): SimpleIndividual {
  if (!prev) return next;
  const full = next.name.full?.trim() ? next.name.full : prev.name.full;
  const given = next.name.given?.trim() ? next.name.given : prev.name.given;
  const surname = next.name.surname?.trim() ? next.name.surname : prev.name.surname;
  const primaryMediaId = next.primaryMediaId ?? prev.primaryMediaId;
  const birth = next.birth ?? prev.birth;
  const death = next.death ?? prev.death;
  const occupations = mergeUnique(prev.occupations ?? [], next.occupations ?? []);
  const titles = mergeUnique(prev.titles ?? [], next.titles ?? []);
  const notes = mergeUnique(prev.notes ?? [], next.notes ?? []);
  const alternateNames = mergeAlternateNames(prev.alternateNames, next.alternateNames);
  return {
    ...prev,
    ...next,
    name: {
      full,
      ...(given ? { given } : {}),
      ...(surname ? { surname } : {}),
    },
    ...(alternateNames ? { alternateNames } : {}),
    sex: next.sex !== 'U' ? next.sex : prev.sex,
    ...(birth ? { birth } : {}),
    ...(death ? { death } : {}),
    famc: mergeUnique(prev.famc, next.famc),
    fams: mergeUnique(prev.fams, next.fams),
    mediaIds: mergeUnique(prev.mediaIds, next.mediaIds),
    ...(primaryMediaId ? { primaryMediaId } : {}),
    ...(occupations.length > 0 ? { occupations } : {}),
    ...(titles.length > 0 ? { titles } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/** Returns `true` when merging `next` into `prev` added links or enriched person metadata. */
function hasIndividualChanged(
  prev: SimpleIndividual | undefined,
  merged: SimpleIndividual,
): boolean {
  if (!prev) return true;
  return (
    merged.famc.length !== prev.famc.length ||
    merged.fams.length !== prev.fams.length ||
    merged.mediaIds.length !== prev.mediaIds.length ||
    merged.name.full !== prev.name.full ||
    merged.name.given !== prev.name.given ||
    merged.name.surname !== prev.name.surname ||
    merged.sex !== prev.sex ||
    merged.primaryMediaId !== prev.primaryMediaId ||
    !eventsEqual(prev.birth, merged.birth) ||
    !eventsEqual(prev.death, merged.death) ||
    !stringArraysEqual(prev.occupations, merged.occupations) ||
    !stringArraysEqual(prev.titles, merged.titles) ||
    !stringArraysEqual(prev.notes, merged.notes) ||
    !alternateNamesEqual(prev.alternateNames, merged.alternateNames)
  );
}

/**
 * Merges two `SimpleFamily` records for the same family ID across separate lazy queries,
 * preserving partners, children, and marriage/divorce metadata.
 */
function mergeFamily(prev: SimpleFamily | undefined, next: SimpleFamily): SimpleFamily {
  if (!prev) return next;
  return {
    ...prev,
    ...next,
    ...((next.husb ?? prev.husb) ? { husb: next.husb ?? prev.husb } : {}),
    ...((next.wife ?? prev.wife) ? { wife: next.wife ?? prev.wife } : {}),
    children: mergeUnique(prev.children, next.children),
    ...((next.marriage ?? prev.marriage) ? { marriage: next.marriage ?? prev.marriage } : {}),
    ...((next.divorce ?? prev.divorce) ? { divorce: next.divorce ?? prev.divorce } : {}),
  };
}

/** Creates the stateful data & media store backing the Topola chart. */
export function createDataStore(): DataStore {
  let currentData: SimpleData = { individuals: [], families: [] };
  let personById = new Map<string, SimpleIndividual>();
  let currentGraph: ModelGraph | null = null;
  let loadedFullEagerDataset = false;
  let datasetComplete = true;
  /** Maps OAKS `mediaId` -> resolved object URL (`blob:` or `data:`) for portrait avatars. */
  const mediaUrls = new Map<string, string>();
  /** Shared media cache that deduplicates in-flight fetches and revokes `blob:` URLs on `destroy()`. */
  let mediaCache: MediaCache | null = null;

  function setCurrentData(data: SimpleData) {
    currentData = data;
    personById = new Map<string, SimpleIndividual>(data.individuals.map((i) => [i.id, i]));
  }

  /** Merges one or more incoming `SimpleData` payloads into `currentData` without discarding existing records. */
  function mergeIntoCurrentData(datasets: readonly SimpleData[]): boolean {
    const indMap = new Map<string, SimpleIndividual>(personById);
    const famMap = new Map<string, SimpleFamily>(currentData.families.map((f) => [f.id, f]));
    let mergedChanges = false;
    for (const dataset of datasets) {
      for (const ind of dataset.individuals) {
        const prev = indMap.get(ind.id);
        const merged = mergeIndividual(prev, ind);
        if (hasIndividualChanged(prev, merged)) {
          mergedChanges = true;
        }
        indMap.set(ind.id, merged);
      }
      for (const fam of dataset.families) {
        const prev = famMap.get(fam.id);
        const merged = mergeFamily(prev, fam);
        if (
          !prev ||
          merged.children.length !== prev.children.length ||
          merged.husb !== prev.husb ||
          merged.wife !== prev.wife ||
          !eventsEqual(prev.marriage, merged.marriage) ||
          !eventsEqual(prev.divorce, merged.divorce)
        ) {
          mergedChanges = true;
        }
        famMap.set(fam.id, merged);
      }
    }
    personById = indMap;
    currentData = {
      individuals: Array.from(indMap.values()),
      families: Array.from(famMap.values()),
    };
    return mergedChanges;
  }

  function rebuildGraph(locale = 'en') {
    if (!currentGraph && currentData.individuals.length === 0) return;
    const unnamedLabel = tr(locale).unnamed;
    currentGraph = createModelGraph(simpleDataToTopolaModel(currentData, mediaUrls, unnamedLabel));
  }

  function ensureMediaCache(ctx: OaksPluginContext<'simple'>): MediaCache {
    if (!mediaCache) {
      mediaCache = createMediaCache(ctx, { maxWidth: 160, maxHeight: 160 });
    }
    return mediaCache;
  }

  /** Fetches up to 60 uncached portrait thumbnails (max 160x160) for visible individuals via the OAKS media proxy. */
  async function fetchMissingMedia(
    ctx: OaksPluginContext<'simple'>,
    { rootPersonId, selectedPersonId, settings }: QueryParams,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted || settings.look === 'simple') return false;
    const cache = ensureMediaCache(ctx);
    const chartType = String(settings.chartType ?? 'hourglass');
    const ancGens =
      chartType === 'descendants' ? 0 : clampGenerations(settings.ancestorGenerations);
    const descGens =
      chartType === 'ancestors' ? 0 : clampGenerations(settings.descendantGenerations);
    const visible = collectVisibleIndividuals(
      currentData,
      rootPersonId,
      selectedPersonId,
      ancGens,
      descGens,
    );

    const pendingMediaIds: string[] = [];
    const seen = new Set<string>();
    for (const ind of visible) {
      const mid = ind.primaryMediaId ?? ind.mediaIds[0];
      if (!mid || mediaUrls.has(mid) || cache.peek(mid) === null || seen.has(mid)) continue;
      seen.add(mid);
      pendingMediaIds.push(mid);
      if (pendingMediaIds.length >= 60) break;
    }

    if (pendingMediaIds.length === 0) return false;

    let loadedAnyMedia = false;
    await Promise.all(
      pendingMediaIds.map(async (mid) => {
        if (signal?.aborted) return;
        const url = await cache.get(mid, { signal });
        if (url && !signal?.aborted && mediaUrls.get(mid) !== url) {
          mediaUrls.set(mid, url);
          loadedAnyMedia = true;
        }
      }),
    );
    return loadedAnyMedia;
  }

  /** Fetches missing neighborhood portraits and rebuilds `currentGraph` if any new portrait loaded. */
  async function loadNeighborhoodMedia(
    ctx: OaksPluginContext<'simple'>,
    params: QueryParams,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const loadedAnyMedia = await fetchMissingMedia(ctx, params, signal);
    if (loadedAnyMedia && !signal?.aborted) {
      rebuildGraph(params.locale ?? 'en');
    }
    return loadedAnyMedia;
  }

  /** Loads full eager data once or merges bounded lazy ancestor/descendant queries, then refreshes `currentGraph`. */
  async function fetchData(
    ctx: OaksPluginContext<'simple'>,
    { rootPersonId, settings, locale }: QueryParams,
    signal?: AbortSignal,
  ): Promise<{ graphChanged: boolean; resolvedRootId: string | null }> {
    const chartType = String(settings.chartType ?? 'hourglass');
    const ancGens = clampGenerations(settings.ancestorGenerations);
    const descGens = clampGenerations(settings.descendantGenerations);
    const queryOpts = signal ? { signal } : undefined;

    let dataChanged = false;
    // On eager sources (GEDCOM / GEDZIP / URL), fetch the full dataset once so clicking any
    // person animates smoothly in-place on the same ModelGraph (just like topola-viewer).
    if (ctx.init.sourceInfo.isEager && loadedFullEagerDataset && currentGraph) {
      dataChanged = false;
    } else if (ctx.init.sourceInfo.isEager) {
      const all = await ctx.getAll(queryOpts);
      signal?.throwIfAborted();
      setCurrentData(all.data);
      datasetComplete = !isPartialSubgraph(all, ctx.init.sourceInfo);
      loadedFullEagerDataset = true;
      dataChanged = true;
    } else if (!rootPersonId) {
      // Never call getAll() on lazy/remote sources when no root person is selected
      dataChanged =
        currentData.individuals.length > 0 ||
        currentData.families.length > 0 ||
        currentGraph !== null;
      setCurrentData({ individuals: [], families: [] });
      currentGraph = null;
      datasetComplete = true;
      return { graphChanged: dataChanged, resolvedRootId: null };
    } else if (chartType === 'relatives') {
      const all = await ctx.getAll(queryOpts);
      signal?.throwIfAborted();
      // Merge into existing cumulative data on lazy sources so previously loaded rootPersonId isn't discarded
      const mergedChanges = mergeIntoCurrentData([all.data]);
      datasetComplete = !isPartialSubgraph(all, ctx.init.sourceInfo);
      dataChanged = mergedChanges || !currentGraph;
    } else {
      const queries: Promise<SubgraphResponse<SimpleData>>[] = [];
      if (chartType === 'hourglass' || chartType === 'ancestors') {
        queries.push(ctx.getAncestors({ personId: rootPersonId, generations: ancGens }, queryOpts));
      }
      if (chartType === 'hourglass' || chartType === 'descendants') {
        queries.push(
          ctx.getDescendants({ personId: rootPersonId, generations: descGens }, queryOpts),
        );
      }
      const results = await Promise.all(queries);
      signal?.throwIfAborted();
      // Merge into existing cumulative data so previous nodes can glide smoothly into their new places
      const mergedChanges = mergeIntoCurrentData(results.map((r) => r.data));
      datasetComplete =
        results.length > 0 && results.every((r) => !isPartialSubgraph(r, ctx.init.sourceInfo));
      dataChanged = mergedChanges || !currentGraph;
    }

    const resolvedRootId = rootPersonId ?? currentData.individuals[0]?.id ?? null;

    if (dataChanged || !currentGraph) {
      const unnamedLabel = tr(locale ?? 'en').unnamed;
      currentGraph = createModelGraph(
        simpleDataToTopolaModel(currentData, mediaUrls, unnamedLabel),
      );
      return { graphChanged: true, resolvedRootId };
    }
    return { graphChanged: false, resolvedRootId };
  }

  function destroy() {
    mediaCache?.clear();
    mediaCache = null;
    mediaUrls.clear();
  }

  return {
    getData: () => currentData,
    getGraph: () => currentGraph,
    isComplete: () => datasetComplete,
    hasPerson: (id) => Boolean(id && personById.has(id)),
    getPerson: (id) => (id ? personById.get(id) : undefined),
    rebuildGraph,
    fetchData,
    loadNeighborhoodMedia,
    destroy,
  };
}
