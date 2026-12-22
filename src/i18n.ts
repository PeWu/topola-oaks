import type { SettingsSchema, SettingsValues } from '@oaksjs/plugin';

/** Localized UI strings (Polish when locale starts with `pl`, English otherwise). */
export const I18N = {
  en: {
    chartSection: 'Chart layout',
    appearanceSection: 'Appearance & details',
    chartType: 'Chart type',
    hourglass: 'Hourglass',
    ancestors: 'Ancestors',
    descendants: 'Descendants',
    relatives: 'All relatives',
    look: 'Card style',
    detailed: 'Detailed',
    simple: 'Compact',
    direction: 'Orientation',
    dirHorizontal: 'Horizontal',
    dirVertical: 'Vertical',
    colorScheme: 'Color scheme',
    colorGen: 'By generation',
    colorSex: 'By sex',
    colorNone: 'Monochrome',
    showIds: 'Show person IDs',
    showSex: 'Show sex badges',
    showOccupations: 'Show occupations',
    ancestorGens: 'Ancestor generations',
    descendantGens: 'Descendant generations',
    fitView: 'Fit',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    resetRoot: 'Show chart for this person',
    selectedPerson: 'Selected person',
    chartAriaLabel: 'Topola Tree Chart',
    printTitle: 'Topola Tree Chart',
    partialNotice:
      'Showing nearby generations only (online source). Double-click a person to load more.',
    dismissNotice: 'Dismiss',
    loading: 'Loading family tree…',
    chartLimit: 'Some branches were omitted at the chart limit. Reduce generations in settings.',
    notReady: 'No chart is available to export.',
    empty: 'No people to display.',
    loadError: 'Could not load genealogy data. Try again or select another person.',
    expanderParents: 'Parents',
    expanderChildren: 'Children',
    unnamed: 'N.N.',
  },
  pl: {
    chartSection: 'Układ wykresu',
    appearanceSection: 'Wygląd i szczegóły',
    chartType: 'Typ wykresu',
    hourglass: 'Klepsydra',
    ancestors: 'Przodkowie',
    descendants: 'Potomkowie',
    relatives: 'Wszyscy krewni',
    look: 'Styl kart',
    detailed: 'Szczegółowy',
    simple: 'Kompaktowy',
    direction: 'Orientacja',
    dirHorizontal: 'Poziomo',
    dirVertical: 'Pionowo',
    colorScheme: 'Kolorystyka',
    colorGen: 'Według pokoleń',
    colorSex: 'Według płci',
    colorNone: 'Monochromatyczna',
    showIds: 'Pokaż identyfikatory (ID)',
    showSex: 'Pokaż oznaczenia płci',
    showOccupations: 'Pokaż zawody',
    ancestorGens: 'Pokolenia przodków',
    descendantGens: 'Pokolenia potomków',
    fitView: 'Dopasuj',
    zoomIn: 'Powiększ',
    zoomOut: 'Pomniejsz',
    resetRoot: 'Ustaw jako osobę główną',
    selectedPerson: 'Wybrana osoba',
    chartAriaLabel: 'Drzewo rodzinne Topola',
    printTitle: 'Drzewo rodzinne Topola',
    partialNotice:
      'Pokazano tylko najbliższe pokolenia (źródło online). Kliknij dwukrotnie inną osobę, aby wczytać kolejne pokolenia.',
    dismissNotice: 'Zamknij',
    loading: 'Wczytywanie drzewa…',
    chartLimit:
      'Pominięto część gałęzi z powodu limitu wykresu. Zmniejsz liczbę pokoleń w ustawieniach.',
    notReady: 'Brak wykresu do wyeksportowania.',
    empty: 'Brak osób do wyświetlenia.',
    loadError:
      'Nie udało się wczytać danych genealogicznych. Spróbuj ponownie lub wybierz inną osobę.',
    expanderParents: 'Rodzice',
    expanderChildren: 'Dzieci',
    unnamed: 'N.N.',
  },
} as const;

export type Strings = (typeof I18N)[keyof typeof I18N];

/** Returns localized UI strings for the given BCP-47 locale tag. */
export function tr(locale: string): Strings {
  return locale.toLowerCase().startsWith('pl') ? I18N.pl : I18N.en;
}

/** Clamps a generation count setting to `[1, 8]` with a fallback of `4`. */
export function clampGenerations(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 4;
  return Math.min(8, Math.max(1, Math.round(n)));
}

/** Default plugin settings matching `buildSettingsSchema`. */
export const DEFAULT_SETTINGS: SettingsValues = {
  chartType: 'hourglass',
  look: 'detailed',
  direction: 'down',
  colorScheme: 'generation',
  showIds: false,
  showSex: true,
  showOccupations: false,
  ancestorGenerations: 4,
  descendantGenerations: 4,
};

/** Builds the OAKS settings panel schema localized for the active shell locale. */
export function buildSettingsSchema(locale: string): SettingsSchema {
  const s = tr(locale);
  return {
    sections: [
      {
        id: 'chart',
        title: s.chartSection,
        fields: [
          {
            key: 'chartType',
            type: 'select',
            label: s.chartType,
            default: 'hourglass',
            options: [
              { value: 'hourglass', label: s.hourglass },
              { value: 'ancestors', label: s.ancestors },
              { value: 'descendants', label: s.descendants },
              { value: 'relatives', label: s.relatives },
            ],
          },
          {
            key: 'direction',
            type: 'select',
            label: s.direction,
            default: 'down',
            options: [
              { value: 'down', label: s.dirVertical },
              { value: 'right', label: s.dirHorizontal },
            ],
          },
          {
            key: 'ancestorGenerations',
            type: 'number',
            label: s.ancestorGens,
            min: 1,
            max: 8,
            step: 1,
            default: 4,
          },
          {
            key: 'descendantGenerations',
            type: 'number',
            label: s.descendantGens,
            min: 1,
            max: 8,
            step: 1,
            default: 4,
          },
        ],
      },
      {
        id: 'appearance',
        title: s.appearanceSection,
        fields: [
          {
            key: 'look',
            type: 'select',
            label: s.look,
            default: 'detailed',
            options: [
              { value: 'detailed', label: s.detailed },
              { value: 'simple', label: s.simple },
            ],
          },
          {
            key: 'colorScheme',
            type: 'select',
            label: s.colorScheme,
            default: 'generation',
            options: [
              { value: 'generation', label: s.colorGen },
              { value: 'sex', label: s.colorSex },
              { value: 'none', label: s.colorNone },
            ],
          },
          { key: 'showIds', type: 'boolean', label: s.showIds, default: false },
          { key: 'showSex', type: 'boolean', label: s.showSex, default: true },
          { key: 'showOccupations', type: 'boolean', label: s.showOccupations, default: false },
        ],
      },
    ],
  };
}
