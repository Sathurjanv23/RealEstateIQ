import { resolveMongoConfig } from '../config/database';

describe('MongoDB connectivity configuration (REIQ-032)', () => {
  it('respects database name embedded in MongoDB URI (prevents staging/prod collisions)', () => {
    const cfg = resolveMongoConfig({
      MONGODB_URI: 'mongodb://127.0.0.1:27017/realestate_iq_staging?retryWrites=true',
    });
    expect(cfg.uri).toBe('mongodb://127.0.0.1:27017/realestate_iq_staging?retryWrites=true');
    expect(cfg.dbName).toBeUndefined();
  });

  it('defaults dbName to realestate_iq only when omitted from URI and MONGODB_DB_NAME', () => {
    const cfg = resolveMongoConfig({
      MONGODB_URI: 'mongodb+srv://cluster.example.com/',
    });
    expect(cfg.dbName).toBe('realestate_iq');

    const cfgNoSlash = resolveMongoConfig({
      MONGODB_URI: 'mongodb+srv://cluster.example.com',
    });
    expect(cfgNoSlash.dbName).toBe('realestate_iq');
  });

  it('honors explicit MONGODB_DB_NAME override', () => {
    const cfg = resolveMongoConfig({
      MONGODB_URI: 'mongodb://127.0.0.1:27017/other',
      MONGODB_DB_NAME: 'custom_db',
    });
    expect(cfg.dbName).toBe('custom_db');
  });
});
