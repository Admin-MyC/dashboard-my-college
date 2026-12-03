import type { IncomingMessage, ServerResponse } from 'http';
import { app } from '../server/app';
import { connectDB, isDBConnected } from '../server/db/connection';
import { ensurePersistentSessionSecret } from '../server/security/sessionAuth';

let isDbConnecting = false;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  // Ensure MongoDB connection is initialized in Vercel serverless environment
  if (!isDbConnecting) {
    isDbConnecting = true;
    try {
      const connected = await connectDB();
      if (connected || isDBConnected()) {
        await ensurePersistentSessionSecret();
      }
    } catch (err: any) {
      console.warn('[Vercel Serverless] Error en conexión a MongoDB:', err?.message || err);
    } finally {
      isDbConnecting = false;
    }
  }

  return app(req as any, res as any);
}
