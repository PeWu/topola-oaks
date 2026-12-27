import { describe, expect, it } from 'vitest';
import manifest from '../manifest.json';
import {
  buildSettingsSchema,
  clampGenerations,
  DEFAULT_SETTINGS,
  I18N,
  resolveLocale,
  tr,
} from './i18n.js';

const EXPECTED_LOCALES = [
  'bg',
  'cs',
  'de',
  'en',
  'es',
  'fi',
  'fr',
  'hu',
  'it',
  'nl',
  'pl',
  'pt',
  'ru',
  'sv',
  'uk',
] as const;

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{[^}]+\}/g)].map((m) => m[0]).sort();
}

describe('i18n and manifest locale parity', () => {
  it('supports all 15 expected locales', () => {
    expect(Object.keys(I18N).sort()).toEqual([...EXPECTED_LOCALES]);
  });

  it('has matching locales and valid field lengths between manifest.json and I18N', () => {
    const manifestLocales = Object.keys(manifest.locales ?? {}).sort();
    const nonDefaultI18nLocales = Object.keys(I18N)
      .filter((loc) => loc !== 'en')
      .sort();
    expect(manifestLocales).toEqual(nonDefaultI18nLocales);

    for (const [locale, meta] of Object.entries(manifest.locales ?? {})) {
      expect(meta.title.trim().length, `empty manifest title for ${locale}`).toBeGreaterThan(0);
      expect(meta.title.length, `manifest title too long for ${locale}`).toBeLessThanOrEqual(120);
      expect(
        meta.description.trim().length,
        `empty manifest description for ${locale}`,
      ).toBeGreaterThan(0);
      expect(
        meta.description.length,
        `manifest description too long for ${locale}`,
      ).toBeLessThanOrEqual(500);
      expect('readme' in meta, `unexpected inline readme for ${locale}`).toBe(false);
    }
  });

  it('has identical, non-empty keys and placeholder parity across all I18N locales', () => {
    const enKeys = Object.keys(I18N.en).sort();
    for (const [locale, dict] of Object.entries(I18N)) {
      expect(Object.keys(dict).sort(), `keys mismatch for ${locale}`).toEqual(enKeys);
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `empty string for ${locale}.${key}`).toBeGreaterThan(0);
        const enValue = I18N.en[key as keyof typeof I18N.en];
        expect(extractPlaceholders(value), `placeholder mismatch for ${locale}.${key}`).toEqual(
          extractPlaceholders(enValue),
        );
      }
    }
  });

  it('resolves all 15 locales across primary/regional/delimited tags and falls back to English', () => {
    for (const locale of EXPECTED_LOCALES) {
      expect(resolveLocale(locale)).toBe(locale);
      expect(resolveLocale(locale.toUpperCase())).toBe(locale);
      expect(resolveLocale(`${locale}-${locale.toUpperCase()}`)).toBe(locale);
      expect(resolveLocale(`${locale}_XX.UTF-8`)).toBe(locale);
      expect(resolveLocale(`  ${locale}@latin  `)).toBe(locale);
      expect(tr(locale)).toBe(I18N[locale]);
      expect(tr(`${locale.toUpperCase()}-US`)).toBe(I18N[locale]);
    }

    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale('')).toBe('en');
    expect(resolveLocale('   ')).toBe('en');
    expect(resolveLocale('ja-JP')).toBe('en');
    expect(resolveLocale('zh_Hans_CN')).toBe('en');
    expect(resolveLocale('toString')).toBe('en');
    expect(resolveLocale('constructor')).toBe('en');
    expect(tr('ja-JP')).toBe(I18N.en);
  });

  it('clamps generation counts to [1, 8] with fallback 4', () => {
    expect(clampGenerations(undefined)).toBe(4);
    expect(clampGenerations(Number.NaN)).toBe(4);
    expect(clampGenerations(0)).toBe(1);
    expect(clampGenerations(12)).toBe(8);
    expect(clampGenerations(5.6)).toBe(6);
  });

  it('matches DEFAULT_SETTINGS keys and defaults in buildSettingsSchema for all locales', () => {
    for (const locale of EXPECTED_LOCALES) {
      const schema = buildSettingsSchema(locale);
      const fields = schema.sections.flatMap((s) => s.fields);
      const schemaDefaults = Object.fromEntries(fields.map((f) => [f.key, f.default]));
      expect(schemaDefaults).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('uses updated double-click copy in partialNotice', () => {
    expect(I18N.en.partialNotice.toLowerCase()).toContain('double-click');
    expect(I18N.en.partialNotice.toLowerCase()).not.toContain('click a person again');
    expect(I18N.pl.partialNotice.toLowerCase()).toContain('dwukrotnie');
  });
});
