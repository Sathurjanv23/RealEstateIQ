import path from 'path';
import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import compression from 'compression';
import rateLimit from 'express-rate-limit';

import { connectDB } from './config/database';
import { assertProductionConfig, isOriginAllowed } from './config/env';
import authRoutes from './routes/authRoutes';
import propertyRoutes from './routes/propertyRoutes';
import predictionRoutes from './routes/predictionRoutes';
import marketRoutes from './routes/marketRoutes';
import adminRoutes from './routes/adminRoutes';
import inquiryRoutes from './routes/inquiryRoutes';
import paymentRoutes from './routes/paymentRoutes';
import offerRoutes from './routes/offerRoutes';
import rentalRoutes from './routes/rentalRoutes';
import { errorHandler, notFound } from './middleware/errorHandler';
import { logger } from './utils/logger';
import { initKeepAlive } from './utils/keepAlive';

const app = express();
const PORT = process.env.PORT || 5000;

// Honor reverse-proxy client IPs in production/Render so rate limits & audit logs
// do not collapse all traffic onto the proxy IP.
if (
  (process.env.NODE_ENV || '').trim().toLowerCase() === 'production' ||
  process.env.RENDER === 'true'
) {
  const rawHops = Number.parseInt(process.env.TRUST_PROXY_HOPS ?? '1', 10);
  const proxyHops = Number.isInteger(rawHops) && rawHops >= 0 ? rawHops : 1;
  app.set('trust proxy', proxyHops);
}

// ── Security middleware ──────────────────────────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);


app.use(
  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin, process.env.CORS_ORIGIN, process.env.NODE_ENV)) {
        return callback(null, true);
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  })
);

// ── Rate limiting ────────────────────────────────────────────────────────────
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests. Please try again after 15 minutes.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number.parseInt(process.env.AUTH_RATE_LIMIT_MAX || '20', 10) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please try again after 15 minutes.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

const predictionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number.parseInt(process.env.PREDICTION_RATE_LIMIT_MAX || '40', 10) || 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many valuation requests. Please try again after 15 minutes.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

app.use('/api', generalLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/predictions/estimate', predictionLimiter);

// ── Compression (Gzip / Brotli for 10K+ users zero-lag payloads) ────────────
app.use(compression());

// ── Body parsing ────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Logging ─────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined', { stream: { write: (msg) => logger.info(msg.trim()) } }));
}

// ── Health endpoint ──────────────────────────────────────────────────────────
app.get(['/health', '/api/health'], (req, res) => {
  res.json({
    success: true,
    data: {
      status: 'ok',
      service: 'RealEstateIQ Backend',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    },
  });
});

// ── Static uploads ─────────────────────────────────────────────────────────
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// ── API routes ───────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/properties', propertyRoutes);
app.use('/api/predictions', predictionRoutes);
app.use('/api/market', marketRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/inquiries', inquiryRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/offers', offerRoutes);
app.use('/api/rentals', rentalRoutes);

// ── 404 & Error handlers ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ── Start ────────────────────────────────────────────────────────────────────
const startServer = async () => {
  assertProductionConfig();
  await connectDB();
  app.listen(PORT, () => {
    logger.info(`RealEstateIQ Backend running on port ${PORT}`);
    initKeepAlive();
  });
};

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    logger.error('Failed to start server:', err);
    process.exit(1);
  });
}

export default app;
