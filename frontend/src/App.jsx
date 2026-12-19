import React from 'react';
import { Route, Routes } from 'react-router-dom';
import Navbar from './components/Navbar.jsx';
import Footer from './components/Footer.jsx';
import ProtectedRoute from './components/ProtectedRoute.jsx';

import HomePage from './pages/HomePage.jsx';
import ServicesPage from './pages/ServicesPage.jsx';
import ConsultationPage from './pages/ConsultationPage.jsx';
import BookingPage from './pages/BookingPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import RegisterPage from './pages/RegisterPage.jsx';
import CustomerPortalPage from './pages/CustomerPortalPage.jsx';
import ReceptionPortalPage from './pages/ReceptionPortalPage.jsx';
import TechnicianPortalPage from './pages/TechnicianPortalPage.jsx';
import AdminPortalPage from './pages/AdminPortalPage.jsx';

export default function App() {
  return (
    <div className="min-h-screen flex flex-col bg-[#FAF6F0]">
      <Navbar />
      <main className="flex-1">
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
        </Routes>
      </main>
      <Footer />
    </div>
  );
}
