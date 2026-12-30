// Vercel serverless entry: every request is rewritten here (see vercel.json).
import mongoose from 'mongoose';
import { env, productionConfigError } from '../src/config/env.js';
import { connectDb } from '../src/config/db.js';
import { createApp } from '../src/app.js';

const app = createApp();
if (productionConfigError) console.error('Production API configuration is incomplete or invalid; check MONGODB_URI, JWT_SECRET and CORS_ORIGINS.');
let connecting = null;

async function ensureDatabase() {
  if (mongoose.connection.readyState === 1) return;
  connecting ??= connectDb(env.mongoUri).finally(() => { connecting = null; });
  await connecting;
}

export default async function handler(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname.toLowerCase().replace(/\/+$/, '') || '/';
  // Keep public diagnostics reachable and never attempt to connect with invalid configuration.
  // Express blocks all data routes when production configuration is invalid.
  if (productionConfigError || req.method === 'OPTIONS' || path === '/' ||
      path === '/health/live' || path === '/api/openapi.json' ||
      path === '/api/docs' || path.startsWith('/api/docs/')) return app(req, res);
  try {
    await ensureDatabase();
  } catch (err) {
    console.error('database connection failed:', err.name);
    // Return through the Express middleware, including CORS and request IDs.
    req.databaseUnavailable = true;
  }
  return app(req, res);
}
