import React from 'react';
import { Navigate, Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';

export default function ProtectedRoute({ roles, children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center text-[#2D6A4F] text-sm">
        Đang tải thông tin tài khoản...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (roles && !roles.includes(user.role)) {
    return (
      <div className="max-w-lg mx-auto my-16 lotus-card p-8 text-center">
        <ShieldAlert className="w-12 h-12 text-rose-600 mx-auto mb-3" />
        <h2 className="text-xl font-bold text-[#1B4332] mb-2">Không đủ quyền truy cập</h2>
        <p className="text-sm text-[#4F5952] mb-5">
          Tài khoản hiện tại không được phân quyền sử dụng trang này (FR-13 / NFR-02).
        </p>
        <Link to="/" className="btn-primary px-5 py-2.5 rounded-xl text-sm font-medium inline-block">
          Quay về trang chủ
        </Link>
      </div>
    );
  }

  return children;
}
