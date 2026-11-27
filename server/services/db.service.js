import mongoose from 'mongoose';
import { config } from '../config/env.js';

// Serverless functions are re-invoked on warm instances that keep module state.
// Caching the connection promise on globalThis lets those invocations reuse one
// Mongoose connection instead of opening a new one every request.
const cache = globalThis.__mongoose ?? (globalThis.__mongoose = { promise: null });

mongoose.set('strictQuery', true);

export async function connectToDatabase() {
  if (!config.mongodbUri) {
    throw new Error('MONGODB_URI is not set');
  }
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }
  if (!cache.promise) {
    cache.promise = mongoose
      .connect(config.mongodbUri, {
        dbName: config.mongodbDbName,
        bufferCommands: false,
        // Indexes are created once by `npm run seed` (syncIndexes), not on every cold start.
        autoIndex: false,
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 5000,
      })
      .then((m) => m.connection)
      .catch((err) => {
        cache.promise = null; // allow a retry on the next invocation
        throw err;
      });
  }
  return cache.promise;
}

export async function pingDatabase() {
  const connection = await connectToDatabase();
  const started = Date.now();
  await connection.db.admin().command({ ping: 1 });
  return { latencyMs: Date.now() - started, dbName: connection.name };
}
