import type { SettingsSchema, SettingsValues } from '@oaksjs/plugin';

/** Localized UI strings (Polish when locale starts with `pl`, English otherwise). */
export const I18N = {
  en: {
    chartSection: 'Chart Layout',
    appearanceSection: 'Appearance & Details',
    chartType: 'Chart Type',
    hourglass: 'Hourglass',
    ancestors: 'Ancestors',
    descendants: 'Descendants',
    relatives: 'All Relatives',
    look: 'Card Style',
    detailed: 'Detailed',
    simple: 'Compact',
    direction: 'Orientation',
    dirHorizontal: 'Horizontal',
    dirVertical: 'Vertical',
    colorScheme: 'Color Scheme',
    colorGen: 'By Generation',
    colorSex: 'By Sex',
    colorNone: 'Monochrome',
    showIds: 'Show Person IDs',
    showSex: 'Show Sex Badges',
    showOccupations: 'Show Occupations',
    ancestorGens: 'Ancestor Generations',
    descendantGens: 'Descendant Generations',
    fitView: 'Fit',
    resetRoot: 'Center on Selected',
    partialNotice:
      'Showing nearby generations only (online source). Double-click another person to load more.',
    dismissNotice: 'Dismiss',
    empty: 'No family members to display.',
  },
  pl: {
    chartSection: 'Układ drzewa',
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
    showSex: 'Pokaż oznaczenie płci',
    showOccupations: 'Pokaż zawody',
    ancestorGens: 'Pokolenia przodków',
    descendantGens: 'Pokolenia potomków',
    fitView: 'Dopasuj',
    resetRoot: 'Pokaż drzewo dla tej osoby',
    partialNotice:
      'Pokazano tylko najbliższe pokolenia (źródło online). Kliknij inną osobę dwukrotnie, aby doczytać dalej.',
    dismissNotice: 'Zamknij',
    empty: 'Brak osób do wyświetlenia.',
  },
} as const;

export type Strings = (typeof I18N)[keyof typeof I18N];

/** Returns localized UI strings for the given BCP-47 locale tag. */
export function tr(locale: string): Strings {
  return locale.startsWith('pl') ? I18N.pl : I18N.en;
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
