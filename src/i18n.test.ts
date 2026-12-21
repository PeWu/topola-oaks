import { describe, expect, it } from 'vitest';
import manifest from '../manifest.json';
import { buildSettingsSchema, clampGenerations, DEFAULT_SETTINGS, I18N, tr } from './i18n.js';

describe('i18n and manifest locale parity', () => {
  it('has matching locales between manifest.json and I18N', () => {
    const manifestLocales = Object.keys(manifest.locales ?? {}).sort();
    const nonDefaultI18nLocales = Object.keys(I18N)
      .filter((loc) => loc !== 'en')
      .sort();
    expect(manifestLocales).toEqual(nonDefaultI18nLocales);
  });

  it('has identical, non-empty keys across all I18N locales', () => {
    const enKeys = Object.keys(I18N.en).sort();
    for (const [locale, dict] of Object.entries(I18N)) {
      expect(Object.keys(dict).sort(), `keys mismatch for ${locale}`).toEqual(enKeys);
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `empty string for ${locale}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('resolves Polish case-insensitively for pl tags and falls back to English otherwise', () => {
    expect(tr('pl')).toBe(I18N.pl);
    expect(tr('pl-PL')).toBe(I18N.pl);
    expect(tr('PL-pl')).toBe(I18N.pl);
    expect(tr('en')).toBe(I18N.en);
    expect(tr('de-DE')).toBe(I18N.en);
  });

  it('clamps generation counts to [1, 8] with fallback 4', () => {
    expect(clampGenerations(undefined)).toBe(4);
    expect(clampGenerations(Number.NaN)).toBe(4);
    expect(clampGenerations(0)).toBe(1);
    expect(clampGenerations(12)).toBe(8);
    expect(clampGenerations(5.6)).toBe(6);
  });

  it('matches DEFAULT_SETTINGS keys and defaults in buildSettingsSchema', () => {
    const schema = buildSettingsSchema('en');
    const fields = schema.sections.flatMap((s) => s.fields);
    const schemaDefaults = Object.fromEntries(fields.map((f) => [f.key, f.default]));
    expect(schemaDefaults).toEqual(DEFAULT_SETTINGS);
  });

  it('uses updated double-click copy in partialNotice', () => {
    expect(I18N.en.partialNotice.toLowerCase()).toContain('double-click');
    expect(I18N.en.partialNotice.toLowerCase()).not.toContain('click a person again');
    expect(I18N.pl.partialNotice.toLowerCase()).toContain('dwukrotnie');
  });
});
