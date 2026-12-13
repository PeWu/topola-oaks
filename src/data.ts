/**
 * Manages OAKS `SimpleData` loading (eager full fetch vs. lazy neighborhood merging),
 * priority-ordered portrait thumbnail preloading, and Topola `ModelGraph` caching.
 */

import type {
  OaksPluginContext,
  SettingsValues,
  SimpleData,
  SimpleFamily,
  SimpleIndividual,
} from '@oaksjs/plugin';
import { createModelGraph, type ModelGraph } from 'topola/model';
import { simpleDataToTopolaModel } from './topola-adapter.js';

export interface QueryParams {
  rootPersonId: string | null;
  selectedPersonId: string | null;
  settings: SettingsValues;
}

export interface DataStore {
  getData(): SimpleData;
  getGraph(): ModelGraph | null;
  isComplete(): boolean;
  hasPerson(id: string | null): boolean;
  /**
   * Loads or expands genealogy data from the OAKS shell, preloads nearby portraits,
   * and rebuilds the cached Topola `ModelGraph` when data or portraits changed.
   */
  fetchData(
    ctx: OaksPluginContext<'simple'>,
    params: QueryParams,
  ): Promise<{ graphChanged: boolean; resolvedRootId: string | null }>;
  /**
   * Lazily fetches portrait thumbnails for the currently visible neighborhood.
   * Rebuilds the cached `ModelGraph` and returns `true` if any new portrait loaded.
   */
  loadNeighborhoodMedia(ctx: OaksPluginContext<'simple'>, params: QueryParams): Promise<boolean>;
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
            if (parId && !visited.has(parId)) {
              visit(parId);
              next.push(parId);
            }
          }
        }
      }
      ancFrontier = next;
    }

    // Descendants + spouses around root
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
            if (!visited.has(chId)) {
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

/**
 * Merges two `SimpleIndividual` records for the same person across separate lazy queries
 * (e.g. `getAncestors` + `getDescendants`) without discarding previously loaded family links.
 */
function mergeIndividual(
  prev: SimpleIndividual | undefined,
  next: SimpleIndividual,
): SimpleIndividual {
  if (!prev) return next;
  return {
    ...prev,
    ...next,
    famc: mergeUnique(prev.famc, next.famc),
    fams: mergeUnique(prev.fams, next.fams),
    mediaIds: mergeUnique(prev.mediaIds, next.mediaIds),
    ...((next.primaryMediaId ?? prev.primaryMediaId)
      ? { primaryMediaId: next.primaryMediaId ?? prev.primaryMediaId }
      : {}),
  };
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
  let currentGraph: ModelGraph | null = null;
  let loadedFullEagerDataset = false;
  let datasetComplete = true;
  /** Maps OAKS `mediaId` -> resolved object URL (`blob:` or `data:`) for portrait avatars. */
  const mediaUrls = new Map<string, string>();
  /** Tracks already-requested media IDs so missing portraits are not retried on every re-root. */
  const attemptedMediaIds = new Set<string>();

  /** Fetches up to 60 uncached portrait thumbnails (max 160x160) for visible individuals via the OAKS media proxy. */
  async function fetchMissingMedia(
    ctx: OaksPluginContext<'simple'>,
    { rootPersonId, selectedPersonId, settings }: QueryParams,
  ): Promise<boolean> {
    const ancGens = Number(settings.ancestorGenerations ?? 4);
    const descGens = Number(settings.descendantGenerations ?? 4);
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
      const mid = ind.primaryMediaId;
      if (!mid || mediaUrls.has(mid) || attemptedMediaIds.has(mid) || seen.has(mid)) continue;
      seen.add(mid);
      pendingMediaIds.push(mid);
      if (pendingMediaIds.length >= 60) break;
    }

    if (pendingMediaIds.length === 0) return false;

    let loadedAnyMedia = false;
    await Promise.all(
      pendingMediaIds.map(async (mid) => {
        attemptedMediaIds.add(mid);
        try {
          const url = await ctx.getMediaObjectUrl(mid, { maxWidth: 160, maxHeight: 160 });
          mediaUrls.set(mid, url);
          loadedAnyMedia = true;
        } catch {
          // ignore missing photo
        }
      }),
    );
    return loadedAnyMedia;
  }

  /** Fetches missing neighborhood portraits and rebuilds `currentGraph` if any new portrait loaded. */
  async function loadNeighborhoodMedia(
    ctx: OaksPluginContext<'simple'>,
    params: QueryParams,
  ): Promise<boolean> {
    const loadedAnyMedia = await fetchMissingMedia(ctx, params);
    if (loadedAnyMedia) {
      currentGraph = createModelGraph(simpleDataToTopolaModel(currentData, mediaUrls));
    }
    return loadedAnyMedia;
  }

  /** Loads full eager data once or merges bounded lazy ancestor/descendant queries, then refreshes `currentGraph`. */
  async function fetchData(
    ctx: OaksPluginContext<'simple'>,
    { rootPersonId, selectedPersonId, settings }: QueryParams,
  ): Promise<{ graphChanged: boolean; resolvedRootId: string | null }> {
    const chartType = String(settings.chartType ?? 'hourglass');
    const ancGens = Number(settings.ancestorGenerations ?? 4);
    const descGens = Number(settings.descendantGenerations ?? 4);

    let dataChanged = false;
    // On eager sources (GEDCOM / GEDZIP / URL), fetch the full dataset once so clicking any
    // person animates smoothly in-place on the same ModelGraph (just like topola-viewer).
    if (ctx.init.sourceInfo.isEager && loadedFullEagerDataset && currentGraph) {
      dataChanged = false;
    } else if (ctx.init.sourceInfo.isEager || chartType === 'relatives' || !rootPersonId) {
      const all = await ctx.getAll();
      currentData = all.data;
      datasetComplete = all.complete;
      if (ctx.init.sourceInfo.isEager) {
        loadedFullEagerDataset = true;
      }
      dataChanged = true;
    } else {
      const queries: Promise<{ data: SimpleData; complete: boolean }>[] = [];
      if (chartType === 'hourglass' || chartType === 'ancestors') {
        queries.push(ctx.getAncestors({ personId: rootPersonId, generations: ancGens }));
      }
      if (chartType === 'hourglass' || chartType === 'descendants') {
        queries.push(ctx.getDescendants({ personId: rootPersonId, generations: descGens }));
      }
      const results = await Promise.all(queries);
      // Merge into existing cumulative data so previous nodes can glide smoothly into their new places
      const indMap = new Map<string, SimpleIndividual>(
        currentData.individuals.map((i) => [i.id, i]),
      );
      const famMap = new Map<string, SimpleFamily>(currentData.families.map((f) => [f.id, f]));
      let mergedChanges = false;
      for (const r of results) {
        for (const ind of r.data.individuals) {
          const prev = indMap.get(ind.id);
          const merged = mergeIndividual(prev, ind);
          if (
            !prev ||
            merged.famc.length !== prev.famc.length ||
            merged.fams.length !== prev.fams.length ||
            merged.mediaIds.length !== prev.mediaIds.length
          ) {
            mergedChanges = true;
          }
          indMap.set(ind.id, merged);
        }
        for (const fam of r.data.families) {
          const prev = famMap.get(fam.id);
          const merged = mergeFamily(prev, fam);
          if (
            !prev ||
            merged.children.length !== prev.children.length ||
            merged.husb !== prev.husb ||
            merged.wife !== prev.wife
          ) {
            mergedChanges = true;
          }
          famMap.set(fam.id, merged);
        }
      }
      currentData = {
        individuals: Array.from(indMap.values()),
        families: Array.from(famMap.values()),
      };
      datasetComplete = false;
      dataChanged = mergedChanges || !currentGraph;
    }

    const resolvedRootId = rootPersonId ?? currentData.individuals[0]?.id ?? null;
    const loadedAnyMedia = await fetchMissingMedia(ctx, {
      rootPersonId: resolvedRootId,
      selectedPersonId,
      settings,
    });

    if (dataChanged || loadedAnyMedia || !currentGraph) {
      currentGraph = createModelGraph(simpleDataToTopolaModel(currentData, mediaUrls));
      return { graphChanged: true, resolvedRootId };
    }
    return { graphChanged: false, resolvedRootId };
  }

  return {
    getData: () => currentData,
    getGraph: () => currentGraph,
    isComplete: () => datasetComplete,
    hasPerson: (id) => Boolean(id && currentData.individuals.some((i) => i.id === id)),
    fetchData,
    loadNeighborhoodMedia,
  };
}
