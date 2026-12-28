import React, { Suspense, lazy } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import Navbar from './components/Navbar.jsx';
import Footer from './components/Footer.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';

import HomePage from './pages/HomePage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import RegisterPage from './pages/RegisterPage.jsx';

// P-03: Lazy-load các trang danh mục, đặt lịch và 4 cổng Portal (đặc biệt tách recharts của AdminPortalPage)
const ServicesPage = lazy(() => import('./pages/ServicesPage.jsx'));
const ConsultationPage = lazy(() => import('./pages/ConsultationPage.jsx'));
const BookingPage = lazy(() => import('./pages/BookingPage.jsx'));
const CustomerPortalPage = lazy(() => import('./pages/CustomerPortalPage.jsx'));
const ReceptionPortalPage = lazy(() => import('./pages/ReceptionPortalPage.jsx'));
const TechnicianPortalPage = lazy(() => import('./pages/TechnicianPortalPage.jsx'));
const AdminPortalPage = lazy(() => import('./pages/AdminPortalPage.jsx'));

function PageLoader() {
  return (
    <div className="max-w-5xl mx-auto px-4 py-16 text-center">
      <div className="inline-block w-7 h-7 border-2 border-[#1B4332] border-t-transparent rounded-full animate-spin mb-3" />
      <p className="text-xs text-[#4F5952]">Đang tải trang Sen Việt Spa...</p>
    </div>
  );
}

// U-03: Trang 404 thân thiện khi người dùng truy cập đường dẫn không tồn tại
function NotFoundPage() {
  return (
    <div className="max-w-lg mx-auto px-4 py-20 text-center space-y-4">
      <div className="text-5xl font-serif-display font-bold text-[#A87E43]">404</div>
      <h1 className="text-2xl font-bold text-[#1B4332]">Không tìm thấy trang bạn yêu cầu</h1>
      <p className="text-sm text-[#4F5952]">
        Đường dẫn có thể đã thay đổi hoặc không tồn tại trên hệ thống Sen Việt Spa.
      </p>
      <div className="flex justify-center gap-3 pt-2">
        <Link to="/" className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold">
          Về Trang chủ
        </Link>
        <Link
          to="/book"
          className="px-5 py-2.5 rounded-xl border border-[#1B4332] text-[#1B4332] text-sm font-semibold hover:bg-[#E6F0EA]"
        >
          Đặt lịch hẹn
        </Link>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <div className="min-h-screen flex flex-col bg-[#FAF6F0]">
      <Navbar />
      <main className="flex-1">
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/services" element={<ServicesPage />} />
            <Route path="/consultation" element={<ConsultationPage />} />
            <Route path="/book" element={<BookingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />

            <Route
              path="/portal/customer"
              element={
                <ProtectedRoute roles={['CUSTOMER', 'ADMIN']}>
                  <CustomerPortalPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/portal/reception"
              element={
                <ProtectedRoute roles={['RECEPTIONIST', 'ADMIN']}>
                  <ReceptionPortalPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/portal/technician"
              element={
                <ProtectedRoute roles={['TECHNICIAN', 'ADMIN']}>
                  <TechnicianPortalPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/portal/admin"
              element={
                <ProtectedRoute roles={['ADMIN']}>
                  <AdminPortalPage />
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}
