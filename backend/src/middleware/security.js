import zlib from 'node:zlib';

/**
 * C-01: Wrapper cho Express 4 async route handlers để tự chuyển lỗi về error middleware.
 */
export function asyncHandler(fn) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * S-03: Bộ giới hạn tần suất (Rate Limiter) nhẹ trên RAM với cơ chế đuổi FIFO chống tràn bộ nhớ.
 */
export function createRateLimiter({
  windowMs = 60 * 1000,
  max = 60,
  keyPrefix = 'rl',
  message = 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.'
} = {}) {
  const buckets = new Map(); // key -> { count, resetAt }
  const MAX_BUCKETS = 10000;

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets) {
      if (now >= v.resetAt) buckets.delete(k);
    }
  }, Math.min(windowMs, 5 * 60 * 1000)).unref();

  return function rateLimiter(req, res, next) {
    const now = Date.now();
    const key = `${keyPrefix}|${req.ip || 'unknown'}`;
    let entry = buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      while (buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
      entry = { count: 1, resetAt: now + windowMs };
      buckets.set(key, entry);
      return next();
    }

    entry.count += 1;
    if (entry.count > max) {
      const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(retrySec));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

/**
 * S-05: HTTP Security Headers (tương đương Helmet cho SPA + VietQR + Google Fonts).
 */
export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data: blob: https://img.vietqr.io https:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "script-src 'self'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'"
    ].join('; ')
  );
  next();
}

/**
 * P-03: Nén Gzip tự động bằng node:zlib cho JSON API và file tĩnh văn bản (> 1KB).
 */
const COMPRESSIBLE_RE = /\b(json|text|javascript|css|svg|xml|html)\b/i;

export function gzipCompression(req, res, next) {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding) || req.method === 'HEAD') {
    return next();
  }

  const origSend = res.send.bind(res);
  res.send = function compressedSend(body) {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origSend(body);
    }
    const contentType = String(res.getHeader('Content-Type') || '');
    const isStringOrBuf = typeof body === 'string' || Buffer.isBuffer(body);
    if (!isStringOrBuf) {
      return origSend(body);
    }
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf-8');
    if (buf.length < 1024 || (contentType && !COMPRESSIBLE_RE.test(contentType))) {
      return origSend(body);
    }

    const gz = zlib.gzipSync(buf, { level: zlib.constants.Z_DEFAULT_COMPRESSION });
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', String(gz.length));
    return origSend(gz);
  };

  next();
}
