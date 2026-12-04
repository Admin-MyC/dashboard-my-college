import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import { apiRouter } from './routes/api.js';
import { apiGeneralRateLimiter } from './security/authSecurity.js';

dotenv.config();

export const app = express();

// Trust reverse proxy for accurate IP determination in rate-limiting
app.set('trust proxy', 1);

// 1. Security Headers (Helmet):
// Protects against MIME-sniffing, enforces X-Content-Type-Options, HSTS, Referrer-Policy,
// while configuring frameguard/CSP to allow the preview iframe to render seamlessly.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: false,
    hidePoweredBy: true,
    xssFilter: true,
    noSniff: true,
  })
);

// 2. Scoped CORS (Replaces wildcard Access-Control-Allow-Origin: * on authenticated API routes)
const configuredOrigins = (process.env.ALLOWED_ORIGINS || process.env.APP_URL || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const isAllowedOrigin = (origin?: string): boolean => {
  // Same-origin / server-to-server requests do not include an Origin header
  if (!origin) return true;
  if (configuredOrigins.includes(origin)) return true;

  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    if (
      hostname.endsWith('.run.app') ||
      hostname.endsWith('.vercel.app') ||
      hostname.endsWith('.aistudio.google.com') ||
      hostname.endsWith('.googleusercontent.com') ||
      hostname.endsWith('.mycollege.com.mx')
    ) {
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    }
  } catch {
    return false;
  }
  return false;
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  })
);

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// General API Rate Limiting to prevent DoS
app.use('/api', apiGeneralRateLimiter);

// Mount API routes on BOTH '/api' AND '/' so requests work seamlessly
// whether called on standard server (/api/...) or via Vercel serverless rewrites
app.use('/api', apiRouter);
app.use('/', apiRouter);

export default app;
