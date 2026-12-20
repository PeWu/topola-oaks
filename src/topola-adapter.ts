/**
 * Adapts OAKS v1 `SimpleData` structures (dates, events, individuals, families)
 * into Topola's `ModelData` graph format.
 */

import type {
  SimpleData,
  SimpleDate,
  SimpleEvent,
  SimpleFamily,
  SimpleIndividual,
} from '@oaksjs/plugin/types';
import type {
  DateOrRange,
  DateValue,
  EventRecord,
  FamilyRecord,
  ModelData,
  PersonRecord,
} from 'topola/model';

/** Maps an OAKS date qualifier (`about`/`calculated`/`estimated`) to Topola's short GEDCOM code. */
function mapQualifier(q: SimpleDate['qualifier']): string | undefined {
  switch (q) {
    case 'about':
      return 'abt';
    case 'calculated':
      return 'cal';
    case 'estimated':
      return 'est';
    default:
      return undefined;
  }
}

/** Converts an OAKS `SimpleDate` (exact, qualified, open-ended, or range) into a Topola `DateOrRange`. */
export function simpleDateToTopola(d: SimpleDate | undefined): DateOrRange | undefined {
  if (!d) return undefined;
  const start: DateValue = {};
  if (d.year !== undefined) start.year = d.year;
  if (d.month !== undefined) start.month = d.month;
  if (d.day !== undefined) start.day = d.day;
  const q = mapQualifier(d.qualifier);
  if (q) start.qualifier = q;

  const hasStart = start.year !== undefined || start.month !== undefined || start.day !== undefined;

  if (d.qualifier === 'before' && hasStart) {
    return { dateRange: { to: start } };
  }
  if (d.qualifier === 'after' && hasStart) {
    return { dateRange: { from: start } };
  }
  if ((d.qualifier === 'between' || d.qualifier === 'from_to') && (hasStart || d.end)) {
    const end: DateValue | undefined = d.end
      ? {
          ...(d.end.year !== undefined ? { year: d.end.year } : {}),
          ...(d.end.month !== undefined ? { month: d.end.month } : {}),
          ...(d.end.day !== undefined ? { day: d.end.day } : {}),
        }
      : undefined;
    return {
      dateRange: {
        ...(hasStart ? { from: start } : {}),
        ...(end ? { to: end } : {}),
      },
    };
  }

  if (hasStart) {
    return { date: start };
  }
  if (d.raw) {
    return { date: { text: d.raw } };
  }
  return undefined;
}

/** Converts an OAKS `SimpleEvent` into a Topola `EventRecord`, preserving confirmed-without-details events. */
function simpleEventToTopola(ev: SimpleEvent | undefined): EventRecord | undefined {
  if (!ev) return undefined;
  const datePart = simpleDateToTopola(ev.date);
  if (!datePart && !ev.place && !ev.description) {
    return { confirmed: true };
  }
  return {
    ...(datePart ?? {}),
    ...(ev.place ? { place: ev.place } : {}),
    ...(ev.type ? { type: ev.type } : {}),
    confirmed: true,
  };
}

/**
 * Adapts OAKS v1 `SimpleData` and resolved portrait URLs into Topola `ModelData`,
 * filtering out references to unloaded families or individuals so Topola never sees dangling links.
 */
export function simpleDataToTopolaModel(
  data: SimpleData,
  mediaUrls: ReadonlyMap<string, string>,
  unnamedLabel = 'N.N.',
): ModelData {
  const familyById = new Map(data.families.map((f) => [f.id, f]));
  const personIds = new Set(data.individuals.map((i) => i.id));
  const hasLoadedParent = (fid: string): boolean => {
    const fam = familyById.get(fid);
    return Boolean(
      fam && ((fam.husb && personIds.has(fam.husb)) || (fam.wife && personIds.has(fam.wife))),
    );
  };

  const indis: PersonRecord[] = data.individuals.map((ind: SimpleIndividual) => {
    const famc =
      ind.famc.find((fid) => hasLoadedParent(fid)) ?? ind.famc.find((fid) => familyById.has(fid));
    const fams = ind.fams.filter((fid) => familyById.has(fid));
    const given = ind.name.given?.trim() || undefined;
    const surname = ind.name.surname?.trim() || undefined;
    const full = ind.name.full?.trim() || undefined;
    const firstName = given ?? (surname ? undefined : (full ?? unnamedLabel));

    const maidenSurname = ind.alternateNames
      ?.map((n) => n.surname?.trim())
      .find((s): s is string => Boolean(s) && s !== surname);

    const orderedMediaIds = ind.primaryMediaId
      ? [ind.primaryMediaId, ...ind.mediaIds.filter((mid) => mid !== ind.primaryMediaId)]
      : ind.mediaIds;
    const images = orderedMediaIds
      .map((mid) => mediaUrls.get(mid))
      .filter((u): u is string => Boolean(u))
      .map((url) => ({ url }));

    const rec: PersonRecord = {
      id: ind.id,
      firstName,
      lastName: surname,
      ...(maidenSurname ? { maidenName: maidenSurname } : {}),
      ...(famc ? { famc } : {}),
      fams,
      ...(ind.sex !== 'U' ? { sex: ind.sex } : {}),
      ...(ind.birth ? { birth: simpleEventToTopola(ind.birth) } : {}),
      ...(ind.death ? { death: simpleEventToTopola(ind.death) } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(ind.occupations?.length ? { occupations: ind.occupations } : {}),
      ...(ind.titles?.length ? { titles: ind.titles } : {}),
      ...(ind.notes?.length ? { notes: ind.notes } : {}),
    };
    return rec;
  });

  const fams: FamilyRecord[] = data.families.map((fam: SimpleFamily) => ({
    id: fam.id,
    ...(fam.husb && personIds.has(fam.husb) ? { husb: fam.husb } : {}),
    ...(fam.wife && personIds.has(fam.wife) ? { wife: fam.wife } : {}),
    children: fam.children.filter((cid) => personIds.has(cid)),
    ...(fam.marriage ? { marriage: simpleEventToTopola(fam.marriage) } : {}),
  }));

  return { indis, fams };
}
