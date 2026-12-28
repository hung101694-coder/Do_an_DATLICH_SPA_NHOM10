const TOKEN_KEY = 'senviet_token';
const USER_KEY = 'senviet_user';

// In-memory GET response cache & in-flight deduplication
const responseCache = new Map(); // cacheKey -> { data, expiresAt }
const inFlightRequests = new Map(); // cacheKey -> Promise

const MAX_CACHE_ENTRIES = 100;

export function clearApiCache() {
  responseCache.clear();
  inFlightRequests.clear();
}

function getCacheTtlMs(path) {
  const cleanPath = String(path || '').split('?')[0];

  // Không bao giờ cache dữ liệu thời gian thực hoặc nhạy cảm (hồ sơ sức khỏe, slot trống, thông báo, auth, audit)
  if (
    cleanPath.startsWith('/appointments/slots') ||
    cleanPath.startsWith('/appointments/availability-summary') ||
    cleanPath.startsWith('/notifications') ||
    cleanPath.startsWith('/profiles/customer') ||
    cleanPath.startsWith('/admin/audit-logs') ||
    cleanPath.startsWith('/admin/settings') ||
    cleanPath.startsWith('/auth/')
  ) {
    return 0;
  }

  // Danh mục / chính sách ít thay đổi -> cache 5 phút
  if (
    cleanPath === '/services' ||
    /^\/services\/\d+$/.test(cleanPath) ||
    cleanPath === '/packages' ||
    cleanPath === '/appointments/technicians' ||
    cleanPath === '/admin/policy/public' ||
    cleanPath === '/admin/rooms/public'
  ) {
    return 5 * 60 * 1000;
  }

  // Lịch hẹn (có polling 15s ở cổng Lễ tân, KTV & Khách) -> cache ngắn 8 giây
  if (cleanPath.startsWith('/appointments')) {
    return 8 * 1000;
  }

  // Các GET khác -> cache 20 giây
  return 20 * 1000;
}

function cloneData(data) {
  if (typeof structuredClone === 'function') {
    return structuredClone(data);
  }
  return JSON.parse(JSON.stringify(data));
}

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredAuth(token, user) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(USER_KEY);
  // Đổi tài khoản hoặc đăng xuất -> xóa sạch cache để tránh lộ dữ liệu giữa các phiên
  clearApiCache();
}

export function getStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function apiFetch(path, options = {}) {
  const { noCache = false, ...fetchOptions } = options;
  const method = String(fetchOptions.method || 'GET').toUpperCase();
  const token = getStoredToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(fetchOptions.headers || {})
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const ttlMs = method === 'GET' && !noCache ? getCacheTtlMs(path) : 0;
  const cacheKey = `${token || 'anon'}::${path}`;

  if (ttlMs > 0) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cloneData(cached.data);
    }
    if (cached) {
      responseCache.delete(cacheKey);
    }
    const pending = inFlightRequests.get(cacheKey);
    if (pending) {
      return pending.then((d) => cloneData(d));
    }
  }

  const requestPromise = (async () => {
    const res = await fetch(`/api${path}`, {
      ...fetchOptions,
      method,
      headers
    });

    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || 'Phản hồi máy chủ không hợp lệ' };
    }

    if (!res.ok) {
      // P-04: Nếu phiên đăng nhập hết hạn hoặc tài khoản bị khóa giữa chừng (401), tự xóa phiên & báo AuthContext
      const cleanPath = String(path || '').split('?')[0];
      if (
        res.status === 401 &&
        token &&
        cleanPath !== '/auth/login' &&
        cleanPath !== '/auth/change-password'
      ) {
        setStoredAuth(null, null);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('senviet:unauthorized'));
        }
      }

      const err = new Error(data.error || `Lỗi ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    if (method !== 'GET') {
      clearApiCache();
    } else if (ttlMs > 0) {
      if (responseCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = responseCache.keys().next().value;
        responseCache.delete(oldestKey);
      }
      responseCache.set(cacheKey, {
        data,
        expiresAt: Date.now() + ttlMs
      });
    }

    return data;
  })();

  if (ttlMs > 0) {
    inFlightRequests.set(cacheKey, requestPromise);
    try {
      const data = await requestPromise;
      return cloneData(data);
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  }

  return requestPromise;
}
