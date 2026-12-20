import type { SimpleData } from '@oaksjs/plugin/types';
import { describe, expect, it } from 'vitest';
import { simpleDataToTopolaModel, simpleDateToTopola } from './topola-adapter.js';

describe('simpleDateToTopola', () => {
  it('converts exact and qualified dates', () => {
    expect(simpleDateToTopola(undefined)).toBeUndefined();
    expect(simpleDateToTopola({ year: 1920, month: 5, day: 14 })).toEqual({
      date: { year: 1920, month: 5, day: 14 },
    });
    expect(simpleDateToTopola({ year: 1850, qualifier: 'about' })).toEqual({
      date: { year: 1850, qualifier: 'abt' },
    });
    expect(simpleDateToTopola({ year: 1850, qualifier: 'calculated' })).toEqual({
      date: { year: 1850, qualifier: 'cal' },
    });
    expect(simpleDateToTopola({ year: 1850, qualifier: 'estimated' })).toEqual({
      date: { year: 1850, qualifier: 'est' },
    });
  });

  it('converts open-ended and bounded date ranges', () => {
    expect(simpleDateToTopola({ year: 1900, qualifier: 'before' })).toEqual({
      dateRange: { to: { year: 1900 } },
    });
    expect(simpleDateToTopola({ year: 1900, qualifier: 'after' })).toEqual({
      dateRange: { from: { year: 1900 } },
    });
    expect(
      simpleDateToTopola({
        year: 1900,
        qualifier: 'between',
        end: { year: 1910, month: 3 },
      }),
    ).toEqual({
      dateRange: { from: { year: 1900 }, to: { year: 1910, month: 3 } },
    });
    expect(
      simpleDateToTopola({
        year: 1940,
        qualifier: 'from_to',
        end: { year: 1945 },
      }),
    ).toEqual({
      dateRange: { from: { year: 1940 }, to: { year: 1945 } },
    });
  });

  it('falls back to raw text when no numeric parts exist', () => {
    expect(simpleDateToTopola({ raw: 'Spring 1888' })).toEqual({
      date: { text: 'Spring 1888' },
    });
    expect(simpleDateToTopola({})).toBeUndefined();
  });
});

describe('simpleDataToTopolaModel', () => {
  it('uses N.N. fallback for unnamed people and supports custom unnamed labels', () => {
    const data: SimpleData = {
      individuals: [
        {
          id: 'I1',
          name: { full: '' },
          sex: 'U',
          famc: [],
          fams: [],
          mediaIds: [],
        },
        {
          id: 'I2',
          name: { full: '   ', given: '  ', surname: '' },
          sex: 'F',
          famc: [],
          fams: [],
          mediaIds: [],
        },
        {
          id: 'I3',
          name: { full: 'Kowalski', surname: 'Kowalski' },
          sex: 'M',
          famc: [],
          fams: [],
          mediaIds: [],
        },
        {
          id: 'I4',
          name: { full: 'Jan Kowalski', given: 'Jan', surname: 'Kowalski' },
          alternateNames: [{ full: 'Jan Nowak', surname: 'Nowak' }],
          sex: 'M',
          famc: [],
          fams: [],
          mediaIds: ['M1', 'M2'],
        },
      ],
      families: [],
    };

    const mediaUrls = new Map([['M1', 'blob:portrait-1']]);
    const model = simpleDataToTopolaModel(data, mediaUrls);

    expect(model.indis[0]).toMatchObject({ id: 'I1', firstName: 'N.N.' });
    expect(model.indis[0].sex).toBeUndefined();
    expect(model.indis[1]).toMatchObject({ id: 'I2', firstName: 'N.N.', sex: 'F' });
    expect(model.indis[2]).toMatchObject({
      id: 'I3',
      firstName: undefined,
      lastName: 'Kowalski',
    });
    expect(model.indis[3]).toMatchObject({
      id: 'I4',
      firstName: 'Jan',
      lastName: 'Kowalski',
      maidenName: 'Nowak',
      images: [{ url: 'blob:portrait-1' }],
    });

    const custom = simpleDataToTopolaModel(data, mediaUrls, 'Unknown');
    expect(custom.indis[0].firstName).toBe('Unknown');
  });

  it('filters dangling family and person references and preserves confirmed events', () => {
    const data: SimpleData = {
      individuals: [
        {
          id: 'I1',
          name: { full: 'Child', given: 'Child' },
          sex: 'F',
          famc: ['F_MISSING', 'F_EMPTY_PARENTS', 'F_LOADED'],
          fams: ['F_MISSING', 'F_LOADED'],
          mediaIds: [],
          birth: { date: { year: 1990 }, place: 'Warsaw' },
          death: {},
        },
        {
          id: 'I2',
          name: { full: 'Parent', given: 'Parent' },
          sex: 'M',
          famc: [],
          fams: ['F_LOADED'],
          mediaIds: [],
        },
      ],
      families: [
        {
          id: 'F_EMPTY_PARENTS',
          husb: 'I_MISSING',
          children: ['I1'],
        },
        {
          id: 'F_LOADED',
          husb: 'I2',
          wife: 'I_MISSING_WIFE',
          children: ['I1', 'I_MISSING_CHILD'],
          marriage: { date: { year: 1988 }, place: 'Krakow' },
        },
      ],
    };

    const model = simpleDataToTopolaModel(data, new Map());

    expect(model.indis[0].famc).toBe('F_LOADED');
    expect(model.indis[0].fams).toEqual(['F_LOADED']);
    expect(model.indis[0].birth).toEqual({
      date: { year: 1990 },
      place: 'Warsaw',
      confirmed: true,
    });
    expect(model.indis[0].death).toEqual({ confirmed: true });

    const loadedFam = model.fams.find((f) => f.id === 'F_LOADED');
    expect(loadedFam).toEqual({
      id: 'F_LOADED',
      husb: 'I2',
      children: ['I1'],
      marriage: { date: { year: 1988 }, place: 'Krakow', confirmed: true },
    });
  });

  it('prepends primaryMediaId ahead of mediaIds (deduplicated) and trims maiden surnames', () => {
    const data: SimpleData = {
      individuals: [
        {
          id: 'I1',
          name: { full: 'Maria Kowalska', given: 'Maria', surname: ' Kowalska ' },
          alternateNames: [
            { full: 'Maria', surname: '   ' },
            { full: 'Maria Kowalska', surname: 'Kowalska' },
            { full: 'Maria Nowak', surname: '  Nowak  ' },
          ],
          sex: 'F',
          famc: [],
          fams: [],
          primaryMediaId: 'M_PRIMARY',
          mediaIds: ['M_OTHER', 'M_PRIMARY', 'M_SECOND'],
        },
      ],
      families: [],
    };

    const mediaUrls = new Map([
      ['M_OTHER', 'blob:other'],
      ['M_PRIMARY', 'blob:primary'],
      ['M_SECOND', 'blob:second'],
    ]);
    const model = simpleDataToTopolaModel(data, mediaUrls);

    expect(model.indis[0].maidenName).toBe('Nowak');
    expect(model.indis[0].images).toEqual([
      { url: 'blob:primary' },
      { url: 'blob:other' },
      { url: 'blob:second' },
    ]);
  });
});
