import React from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Phone, Clock, ShieldCheck } from 'lucide-react';
import LotusLogo from './LotusLogo.jsx';

export default function Footer() {
  return (
    <footer className="bg-[#112A1F] text-[#E6DCCD] mt-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 md:grid-cols-3 gap-8">
        <div>
          <div className="flex items-center gap-2.5 mb-3">
            <LotusLogo className="w-9 h-9" />
            <div>
              <div className="font-serif-display font-bold text-lg text-[#FAF6F0]">Sen Việt Spa</div>
              <div className="text-xs text-[#C59B5F]">Tư vấn & Đặt lịch Dưỡng sinh 24/7</div>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[#E6DCCD]/80">
            Vòng khép kín chăm sóc sắc đẹp chuẩn mực: Tư vấn tự động minh bạch — Đặt lịch chống trùng 100% —
            An toàn hồ sơ khách hàng — Đánh giá thực tế từ trải nghiệm.
          </p>
        </div>

        <div className="space-y-2 text-xs">
          <div className="font-semibold text-[#FAF6F0] text-sm mb-2">Thông tin liên hệ</div>
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#C59B5F] shrink-0" />
            <span>484 Lạch Tray, Lê Chân, Hải Phòng (1 cơ sở — 5 phòng dưỡng sinh)</span>
          </div>
          <div className="flex items-center gap-2">
            <Phone className="w-4 h-4 text-[#C59B5F] shrink-0" />
            <span>Hotline đặt lịch: 0901 000 002</span>
          </div>
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#C59B5F] shrink-0" />
            <span>Mở cửa: 09:00 – 19:00 hằng ngày (Thứ 2 – Chủ Nhật)</span>
          </div>
        </div>

        <div className="space-y-2 text-xs">
          <div className="font-semibold text-[#FAF6F0] text-sm mb-2">Cam kết an toàn & Điều hướng</div>
          <div className="flex items-start gap-2 text-[#E6DCCD]/85">
            <ShieldCheck className="w-4 h-4 text-[#C59B5F] shrink-0 mt-0.5" />
            <span>
              Tư vấn tự động chỉ mang tính tham khảo; Kỹ thuật viên luôn kiểm tra và xác nhận lại tình trạng da/sức khỏe trước khi thực hiện.
            </span>
          </div>
          <div className="flex flex-wrap gap-3 pt-2 text-[#C59B5F]">
            <Link to="/services" className="hover:underline">Bảng giá dịch vụ</Link>
            <Link to="/consultation" className="hover:underline">Trắc nghiệm tư vấn</Link>
            <Link to="/book" className="hover:underline">Đặt lịch ngay</Link>
            <Link to="/login" className="hover:underline">Cổng nhân sự</Link>
          </div>
        </div>
      </div>
      <div className="border-t border-[#1B4332] py-4 text-center text-[11px] text-[#E6DCCD]/60">
        © 2026 Sen Việt Spa — Đồ án Nhóm 10 (CNT64ĐH — Đại học Hàng hải Việt Nam).
      </div>
    </footer>
  );
}
