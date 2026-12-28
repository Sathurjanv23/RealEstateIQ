import { mapPredictionInterval } from '../utils/mlClient';

describe('ML client prediction interval mapping (REIQ-061 / REIQ-063)', () => {
  it('returns null when ML service omits prediction_interval', () => {
    expect(mapPredictionInterval(undefined)).toBeNull();
    expect(mapPredictionInterval(null)).toBeNull();
  });

  it('maps snake_case interval contract to camelCase frontend contract', () => {
    expect(
      mapPredictionInterval({
        low: 18500000,
        high: 31200000,
        level: 0.8,
        method: 'residual_quantile_log',
        empirical_coverage: 0.7981,
      })
    ).toEqual({
      low: 18500000,
      high: 31200000,
      level: 0.8,
      method: 'residual_quantile_log',
      empiricalCoverage: 0.7981,
    });
  });

  it('normalizes missing empirical_coverage to null', () => {
    const mapped = mapPredictionInterval({
      low: 10000000,
      high: 20000000,
      level: 0.8,
      method: 'residual_quantile_log',
    });
    expect(mapped).not.toBeNull();
    expect(mapped?.empiricalCoverage).toBeNull();
  });
});
