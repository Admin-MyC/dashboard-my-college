import type { IncomingMessage, ServerResponse } from 'http';
import { app } from '../server/app.js';
import { connectDB, isDBConnected } from '../server/db/connection.js';
import { seedDatabaseIfEmpty } from '../server/db/seed.js';
import { ensurePersistentSessionSecret } from '../server/security/sessionAuth.js';

let initPromise: Promise<void> | null = null;
let seededOnce = false;

async function ensureServerlessReady(): Promise<void> {
  if (isDBConnected() && seededOnce) {
    await ensurePersistentSessionSecret();
    return;
  }

  if (!initPromise) {
    initPromise = (async () => {
      try {
        const connected = await connectDB();
        if (connected || isDBConnected()) {
          await ensurePersistentSessionSecret();
          if (!seededOnce) {
            seededOnce = true;
            await seedDatabaseIfEmpty();
          }
        }
      } catch (err: any) {
        console.warn('[Vercel Serverless] Error en conexión a MongoDB:', err?.message || err);
      } finally {
        initPromise = null;
      }
    })();
  }

  await initPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await ensureServerlessReady();

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    res.once('finish', done);
    res.once('close', done);
    app(req as any, res as any);
  });
}
