import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogIn, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { apiFetch } from '../lib/api.js';
import { ROLE_META } from '../lib/format.js';

export default function LoginPage() {
  const { login } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [demoAccounts, setDemoAccounts] = useState([]);

  useEffect(() => {
    apiFetch('/auth/demo-accounts').then((d) => setDemoAccounts(d.accounts || [])).catch(() => {});
  }, []);

  async function doLogin(targetEmail, targetPassword) {
    setSubmitting(true);
    try {
      const user = await login(targetEmail, targetPassword);
      showToast(`Chào mừng ${user.full_name}!`, 'success');
      navigate(ROLE_META[user.role]?.home || '/');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    doLogin(email, password);
  }

  const hasDemoAccounts = demoAccounts.length > 0;

  return (
    <div
      className={
        hasDemoAccounts
          ? 'max-w-4xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 md:grid-cols-12 gap-6 items-start'
          : 'max-w-md mx-auto px-4 sm:px-6 py-14'
      }
    >
      <div className={`${hasDemoAccounts ? 'md:col-span-6' : ''} lotus-card p-6 sm:p-8`}>
        <h1 className="text-2xl font-bold text-[#1B4332] mb-1">Đăng nhập Sen Việt Spa</h1>
        <p className="text-xs text-[#4F5952] mb-6">
          Sử dụng tài khoản Khách hàng, Lễ tân, KTV hoặc Quản lý (Admin).
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@senvietspa.vn"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Mật khẩu</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="btn-primary w-full py-2.5 rounded-xl font-semibold text-sm inline-flex items-center justify-center gap-2"
          >
            <LogIn className="w-4 h-4" />
            {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
          </button>
        </form>

        <p className="text-xs text-center text-[#4F5952] mt-5">
          Khách hàng mới?{' '}
          <Link to="/register" className="text-[#1B4332] font-semibold underline">
            Đăng ký tài khoản miễn phí
          </Link>
        </p>
      </div>

      {/* Quick Demo Login Panel — chỉ hiển thị khi backend bật DEMO_MODE=true */}
      {hasDemoAccounts && (
        <div className="md:col-span-6 lotus-card p-6 bg-[#F3ECE1]/60">
          <div className="flex items-center gap-2 text-sm font-bold text-[#1B4332] mb-1">
            <Sparkles className="w-4 h-4 text-[#C59B5F]" />
            Đăng nhập nhanh tài khoản Demo (Mật khẩu: 123456)
          </div>
          <p className="text-xs text-[#4F5952] mb-4">
            Nhấn 1 lần để kiểm thử phân quyền 4 vai trò theo đúng Bảng 1.2 & FR-13.
          </p>
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {demoAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                disabled={submitting}
                onClick={() => doLogin(acc.email, '123456')}
                className="w-full text-left p-3 rounded-xl bg-white border border-[#E6DCCD] hover:border-[#1B4332] transition flex items-center justify-between gap-2"
              >
                <div>
                  <div className="text-xs font-bold text-[#1B4332]">{acc.full_name}</div>
                  <div className="text-[11px] text-[#4F5952]">{acc.email}</div>
                </div>
                <span className="text-[10px] font-semibold px-2.5 py-1 rounded-full bg-[#E6F0EA] text-[#1B4332] shrink-0">
                  {ROLE_META[acc.role]?.label}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
