import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Bell, Menu, X, LogOut, UserCircle2, Sparkles, CalendarCheck } from 'lucide-react';
import LotusLogo from './LotusLogo.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { ROLE_META } from '../lib/format.js';
import { apiFetch } from '../lib/api.js';

export default function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const notifContainerRef = useRef(null);

  // U-03: Tự đóng popup chuông thông báo khi chạm/click ra bên ngoài
  useEffect(() => {
    if (!notifOpen) return;
    function handleOutsideClick(e) {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target)) {
        setNotifOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [notifOpen]);

  useEffect(() => {
    if (!user) {
      setNotifications([]);
      setUnreadCount(0);
      return;
    }
    let mounted = true;
    const loadNotifs = () => {
      apiFetch('/notifications')
        .then((res) => {
          if (mounted) {
            setNotifications(res.notifications || []);
            setUnreadCount(res.unreadCount || 0);
          }
        })
        .catch(() => {});
    };
    loadNotifs();
    const id = setInterval(loadNotifs, 20000);
    return () => {
      mounted = false;
      clearInterval(id);
    };
  }, [user]);

  async function markAllRead() {
    try {
      await apiFetch('/notifications/read-all', { method: 'POST' });
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
      setUnreadCount(0);
    } catch {
      // ignore
    }
  }

  async function markOneRead(notif) {
    if (notif.is_read) return;
    try {
      await apiFetch(`/notifications/${notif.id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, is_read: 1 } : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // ignore
    }
  }

  const navClass = ({ isActive }) =>
    `px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
      isActive ? 'bg-[#1B4332] text-[#FAF6F0]' : 'text-[#1F2421] hover:bg-[#E6DCCD]/60'
    }`;

  const portalHome = user ? ROLE_META[user.role]?.home || '/' : '/login';

  return (
    <header className="sticky top-0 z-40 bg-[#FAF6F0]/92 backdrop-blur-md border-b border-[#E6DCCD]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        <Link to="/" className="flex items-center gap-2.5 shrink-0">
          <LotusLogo className="w-9 h-9" />
          <div>
            <div className="font-serif-display font-bold text-lg leading-none text-[#1B4332]">
              Sen Việt Spa
            </div>
            <div className="text-[11px] text-[#A87E43] font-medium tracking-wide">
              Dưỡng sinh & Chăm sóc sắc đẹp
            </div>
          </div>
        </Link>

        {/* Desktop links */}
        <nav className="hidden lg:flex items-center gap-1">
          <NavLink to="/" end className={navClass}>
            Trang chủ
          </NavLink>
          <NavLink to="/services" className={navClass}>
            Dịch vụ & Gói
          </NavLink>
          <NavLink to="/consultation" className={navClass}>
            <span className="inline-flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-[#C59B5F]" />
              Tư vấn tự động
            </span>
          </NavLink>
          <NavLink to="/book" className={navClass}>
            <span className="inline-flex items-center gap-1">
              <CalendarCheck className="w-3.5 h-3.5" />
              Đặt lịch
            </span>
          </NavLink>

          {user && (
            <NavLink to={portalHome} className={navClass}>
              {user.role === 'CUSTOMER'
                ? 'Hồ sơ & Lịch hẹn'
                : user.role === 'RECEPTIONIST'
                  ? 'Cổng Lễ tân'
                  : user.role === 'TECHNICIAN'
                    ? 'Cổng KTV'
                    : 'Quản trị Admin'}
            </NavLink>
          )}
        </nav>

        {/* Right actions */}
        <div className="flex items-center gap-2">
          {user && (
            <div className="relative" ref={notifContainerRef}>
              <button
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 rounded-lg hover:bg-[#E6DCCD]/60 text-[#1B4332]"
                aria-label="Thông báo"
              >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {/* U-03: Responsive mobile (fixed inset-x-3 trên màn hình nhỏ 360px, không tràn mép trái) */}
              {notifOpen && (
                <div className="fixed inset-x-3 top-16 sm:inset-x-auto sm:absolute sm:right-0 sm:top-auto sm:mt-2 sm:w-96 bg-white border border-[#E6DCCD] rounded-2xl shadow-xl p-3 z-50">
                  <div className="flex items-center justify-between pb-2 border-b border-stone-100">
                    <span className="text-sm font-bold text-[#1B4332]">Thông báo ({unreadCount} mới)</span>
                    {unreadCount > 0 && (
                      <button onClick={markAllRead} className="text-xs text-[#2D6A4F] hover:underline font-medium">
                        Đánh dấu tất cả đã đọc
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-stone-100 mt-1">
                    {notifications.length === 0 ? (
                      <p className="text-xs text-stone-500 py-6 text-center">Chưa có thông báo nào</p>
                    ) : (
                      notifications.slice(0, 12).map((n) => (
                        <div
                          key={n.id}
                          onClick={() => markOneRead(n)}
                          className={`py-2.5 px-2 text-xs transition ${
                            n.is_read ? 'opacity-70' : 'bg-[#FAF6F0]/80 rounded-lg cursor-pointer hover:bg-[#E6F0EA]/60'
                          }`}
                        >
                          <div className="font-semibold text-[#1B4332]">{n.title}</div>
                          <div className="text-[#4F5952] mt-0.5 leading-relaxed">{n.message}</div>
                          <div className="text-[10px] text-stone-400 mt-1">{n.created_at}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {user ? (
            <div className="hidden sm:flex items-center gap-2">
              <Link
                to={portalHome}
                className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F3ECE1] border border-[#E6DCCD] hover:border-[#C59B5F] transition"
              >
                <UserCircle2 className="w-4 h-4 text-[#1B4332]" />
                <div className="text-left leading-tight">
                  <div className="text-xs font-semibold text-[#1B4332] max-w-[130px] truncate">
                    {user.full_name}
                  </div>
                  <div className="text-[10px] text-[#A87E43] font-medium">
                    {ROLE_META[user.role]?.label}
                  </div>
                </div>
              </Link>
              <button
                onClick={() => {
                  logout();
                  navigate('/');
                }}
                className="p-2 rounded-lg text-stone-600 hover:bg-rose-50 hover:text-rose-700"
                title="Đăng xuất"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="hidden sm:flex items-center gap-2">
              <Link
                to="/login"
                className="px-3.5 py-1.5 rounded-xl text-sm font-medium text-[#1B4332] border border-[#1B4332] hover:bg-[#E6F0EA]"
              >
                Đăng nhập
              </Link>
              <Link
                to="/register"
                className="btn-primary px-3.5 py-1.5 rounded-xl text-sm font-medium"
              >
                Đăng ký
              </Link>
            </div>
          )}

          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="lg:hidden p-2 rounded-lg text-[#1B4332] hover:bg-[#E6DCCD]/60"
            aria-label="Mở menu"
          >
            {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {menuOpen && (
        <div className="lg:hidden bg-[#FAF6F0] border-t border-[#E6DCCD] px-4 py-3 space-y-1.5">
          <NavLink to="/" end onClick={() => setMenuOpen(false)} className="block px-3 py-2 rounded-lg text-sm font-medium hover:bg-[#E6DCCD]/50">
            Trang chủ
          </NavLink>
          <NavLink to="/services" onClick={() => setMenuOpen(false)} className="block px-3 py-2 rounded-lg text-sm font-medium hover:bg-[#E6DCCD]/50">
            Dịch vụ & Gói
          </NavLink>
          <NavLink to="/consultation" onClick={() => setMenuOpen(false)} className="block px-3 py-2 rounded-lg text-sm font-medium hover:bg-[#E6DCCD]/50">
            Tư vấn tự động
          </NavLink>
          <NavLink to="/book" onClick={() => setMenuOpen(false)} className="block px-3 py-2 rounded-lg text-sm font-medium hover:bg-[#E6DCCD]/50">
            Đặt lịch hẹn
          </NavLink>
          {user ? (
            <>
              <NavLink to={portalHome} onClick={() => setMenuOpen(false)} className="block px-3 py-2 rounded-lg text-sm font-semibold text-[#1B4332] bg-[#E6F0EA]">
                Cổng làm việc: {ROLE_META[user.role]?.label}
              </NavLink>
              <button
                onClick={() => {
                  logout();
                  setMenuOpen(false);
                  navigate('/');
                }}
                className="w-full text-left px-3 py-2 rounded-lg text-sm text-rose-700 hover:bg-rose-50"
              >
                Đăng xuất ({user.full_name})
              </button>
            </>
          ) : (
            <div className="flex gap-2 pt-2">
              <Link to="/login" onClick={() => setMenuOpen(false)} className="flex-1 text-center py-2 rounded-xl border border-[#1B4332] text-[#1B4332] text-sm font-medium">
                Đăng nhập
              </Link>
              <Link to="/register" onClick={() => setMenuOpen(false)} className="flex-1 text-center py-2 rounded-xl btn-primary text-sm font-medium">
                Đăng ký
              </Link>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
