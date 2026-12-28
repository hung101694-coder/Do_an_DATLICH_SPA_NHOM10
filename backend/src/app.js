import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { db } from './db/index.js';
import { gzipCompression, securityHeaders } from './middleware/security.js';
import authRoutes from './routes/auth.js';
import servicesRoutes from './routes/services.js';
import consultationRoutes from './routes/consultation.js';
import appointmentsRoutes from './routes/appointments.js';
import profilesRoutes from './routes/profiles.js';
import reviewsRoutes from './routes/reviews.js';
import packagesRoutes from './routes/packages.js';
import complaintsRoutes from './routes/complaints.js';
import adminRoutes from './routes/admin.js';
import notificationsRoutes from './routes/notifications.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // S-03: Tin tưởng 1 lớp Reverse Proxy (Nginx / Cloudflare / Funnel) để lấy đúng IP thật của client
  app.set('trust proxy', 1);

  // S-05 & P-03: Security headers + nén Gzip tự động
  app.use(securityHeaders);
  app.use(gzipCompression);

  const allowedOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : false }));

  // S-03: Giới hạn body JSON 64KB chống spam làm đầy đĩa
  app.use(express.json({ limit: '64kb' }));

  // D-02: Healthcheck kiểm tra cả kết nối thực tế tới SQLite
  app.get('/api/health', (_req, res) => {
    try {
      const row = db.prepare('SELECT 1 AS ok').get();
      res.json({
        status: row?.ok === 1 ? 'ok' : 'degraded',
        db: 'connected',
        service: 'Sen Việt Spa API',
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      console.error('[Healthcheck DB Error]', err.message);
      res.status(503).json({
        status: 'error',
        db: 'disconnected',
        error: 'Không thể kết nối cơ sở dữ liệu'
      });
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/services', servicesRoutes);
  app.use('/api/consultation', consultationRoutes);
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/profiles', profilesRoutes);
  app.use('/api/reviews', reviewsRoutes);
  app.use('/api/packages', packagesRoutes);
  app.use('/api/complaints', complaintsRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/notifications', notificationsRoutes);

  // Serve built frontend in production if present
  const distDir = path.resolve(__dirname, '../../frontend/dist');
  if (fs.existsSync(distDir)) {
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        }
      })
    );
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // API 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Không tìm thấy đường dẫn API yêu cầu' });
  });

  // C-01 & B-08: Error middleware tập trung, chuyển lỗi SQLITE_CONSTRAINT thành 400/409 và không lộ chi tiết lỗi 500
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Dữ liệu JSON gửi lên không hợp lệ' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Dữ liệu gửi lên vượt quá giới hạn cho phép (64KB)' });
    }

    const rawMsg = String(err?.message || '');
    if (!err?.status && rawMsg.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'Dữ liệu bị trùng lặp mã hoặc thông tin duy nhất' });
    }
    if (!err?.status && (rawMsg.includes('FOREIGN KEY constraint failed') || rawMsg.includes('CHECK constraint failed'))) {
      return res.status(400).json({ error: 'Dữ liệu tham chiếu hoặc ràng buộc không hợp lệ' });
    }

    const status = Number(err?.status) || 500;
    if (status >= 500) {
      console.error('[API Error]', err);
      return res.status(status).json({ error: 'Đã xảy ra lỗi hệ thống, vui lòng thử lại sau' });
    }
    res.status(status).json({ error: rawMsg || 'Yêu cầu không hợp lệ' });
  });

  return app;
}
