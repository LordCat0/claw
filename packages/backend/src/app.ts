import express from 'express';
import cors from 'cors';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import discoveryRouter from './routes/discovery.ts';
import healthRouter from './routes/health/check.ts';
import collectionRouter from './routes/packages/collection.ts';
import packageDownloadRouter from './routes/packages/download.ts';
import metadataRouter from './routes/packages/metadata.ts';
import packageReportRouter from './routes/packages/report.ts';
import versionRouter from './routes/packages/version.ts';
import profileRouter from './routes/users/profile.ts';
import { env } from './config.ts';

const app = express();

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  next();
});

app.use(cors({
  methods: ['GET', 'HEAD', 'POST', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type']
}));
app.use(rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
  keyGenerator: req => {
    // On railway (which we deploy to), X-Real-IP is the actual IP address.
    if (env.isRailway) {
      return ipKeyGenerator(req.get('X-Real-IP') || req.ip!);
    }
    return ipKeyGenerator(req.ip!);
  }
}));

app.use('/health', healthRouter);
app.use(discoveryRouter);
app.use('/users', profileRouter);
app.use(
  '/packages',
  collectionRouter,
  metadataRouter,
  versionRouter,
  packageDownloadRouter,
  packageReportRouter
);

app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

const handleError: ErrorRequestHandler = (
  error: unknown,
  req,
  res,
  next
) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  res.set('Cache-Control', 'no-store');

  if (error instanceof ZodError) {
    res.status(400).json({
      error: 'Invalid request',
      issues: error.issues
    });
    return;
  }

  if (error instanceof Error && 'status' in error
    && typeof error.status === 'number'
    && error.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: 'Invalid request' });
    return;
  }

  console.error(`${req.method} ${req.path} failed`, error);
  res.status(500).json({ error: 'Internal server error' });
};

app.use(handleError);

export default app;
