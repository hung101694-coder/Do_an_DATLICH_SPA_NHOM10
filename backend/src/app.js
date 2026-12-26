import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

  // CORS: mặc định tắt (frontend gọi cùng origin qua proxy của Vite hoặc do chính server phục vụ).
  // Chỉ mở cho các origin khai báo trong CORS_ORIGIN (ngăn cách bằng dấu phẩy).
  const allowedOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : false }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'Sen Việt Spa API', timestamp: new Date().toISOString() });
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
            // Vite gắn hash theo nội dung cho mọi file trong /assets/ -> cache cứng 1 năm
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

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[API Error]', err);
    }
    res.status(status).json({ error: err.message || 'Đã xảy ra lỗi hệ thống' });
  });

  return app;
}
