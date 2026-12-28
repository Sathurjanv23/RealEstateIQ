import { Inquiry } from '../models/Inquiry';
import { Property } from '../models/Property';

describe('MongoDB Schema Indexes (REIQ-033)', () => {
  it('defines compound sorting indexes on Inquiry for admin listing queries', () => {
    const indexes = Inquiry.schema.indexes().map(([spec]) => spec);
    expect(indexes).toContainEqual({ createdAt: -1 });
    expect(indexes).toContainEqual({ status: 1, createdAt: -1 });
    expect(indexes).toContainEqual({ propertyId: 1, createdAt: -1 });
  });

  it('defines owner listing compound index on Property', () => {
    const indexes = Property.schema.indexes().map(([spec]) => spec);
    expect(indexes).toContainEqual({ createdBy: 1, createdAt: -1 });
  });
});
