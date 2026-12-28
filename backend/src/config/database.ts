import mongoose from 'mongoose';
import { logger } from '../utils/logger';

export function resolveMongoConfig(env: NodeJS.ProcessEnv = process.env): {
  uri: string;
  dbName?: string;
} {
  const uri = env.MONGODB_URI || env.MONGO_URI || 'mongodb://localhost:27017/realestate_iq';
  const explicitDb = env.MONGODB_DB_NAME?.trim();
  if (explicitDb) {
    return { uri, dbName: explicitDb };
  }

  // Respect an explicit database name in the connection URI (e.g. staging/test DBs)
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  const slashIdx = withoutScheme.indexOf('/');
  const afterSlash = slashIdx === -1 ? '' : withoutScheme.slice(slashIdx + 1).split('?')[0];
  if (afterSlash && afterSlash.trim().length > 0) {
    return { uri };
  }

  return { uri, dbName: 'realestate_iq' };
}

export async function connectDB(): Promise<void> {
  const { uri, dbName } = resolveMongoConfig();
  try {
    await mongoose.connect(uri, {
      ...(dbName ? { dbName } : {}),
      maxPoolSize: 50,
      minPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      maxIdleTimeMS: 30000,
    });
    logger.info(`MongoDB connected: ${mongoose.connection.host} (Pool: min 10, max 50)`);
  } catch (error) {
    logger.error('MongoDB connection failed:', error);
    if (process.env.NODE_ENV !== 'test') {
      process.exit(1);
    } else {
      throw error;
    }
  }
}

export async function disconnectDB(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

mongoose.connection.on('disconnected', () => {
  logger.warn('MongoDB disconnected');
});

mongoose.connection.on('error', (err) => {
  logger.error('MongoDB error:', err);
});
