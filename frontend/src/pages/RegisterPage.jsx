import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';

export default function RegisterPage() {
  const { register } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [form, setForm] = useState({ full_name: '', email: '', phone: '', password: '' });
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await register(form);
      showToast('Đăng ký tài khoản thành công!', 'success');
      navigate('/portal/customer');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-md mx-auto px-4 py-12">
      <div className="lotus-card p-6 sm:p-8">
        <h1 className="text-2xl font-bold text-[#1B4332] mb-1">Tạo tài khoản Khách hàng</h1>
        <p className="text-xs text-[#4F5952] mb-6">
          Lưu hồ sơ da, theo dõi lịch hẹn, cọc QR, gói liệu trình và đánh giá dịch vụ.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Họ và tên</label>
            <input
              type="text"
              required
              value={form.full_name}
              onChange={(e) => setForm({ ...form, full_name: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Email</label>
            <input
              type="email"
              required
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Số điện thoại</label>
            <input
              type="tel"
              required
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Mật khẩu (tối thiểu 6 ký tự)</label>
            <input
              type="password"
              required
              minLength={6}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-primary w-full py-2.5 rounded-xl font-semibold text-sm inline-flex items-center justify-center gap-2"
          >
            <UserPlus className="w-4 h-4" />
            {submitting ? 'Đang tạo...' : 'Đăng ký ngay'}
          </button>
        </form>

        <p className="text-xs text-center text-[#4F5952] mt-5">
          Đã có tài khoản? <Link to="/login" className="text-[#1B4332] font-semibold underline">Đăng nhập</Link>
        </p>
      </div>
    </div>
  );
}
