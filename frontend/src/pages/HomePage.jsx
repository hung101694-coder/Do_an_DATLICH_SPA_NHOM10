import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, CalendarCheck, ShieldCheck, Star, ArrowRight, Clock, Award, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { formatVnd } from '../lib/format.js';

export default function HomePage() {
  const [services, setServices] = useState([]);
  const [reviews, setReviews] = useState([]);

  useEffect(() => {
    apiFetch('/services').then((d) => setServices(d.services || [])).catch(() => {});
    apiFetch('/reviews').then((d) => setReviews((d.reviews || []).slice(0, 3))).catch(() => {});
  }, []);

  const featured = services.slice(0, 6);

  return (
    <div>
      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-br from-[#1B4332] via-[#1B4332] to-[#2D6A4F] text-[#FAF6F0]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-14 sm:py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <span className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#FAF6F0]/10 border border-[#C59B5F]/40 text-[#E6DCCD] text-xs font-medium">
              <Sparkles className="w-3.5 h-3.5 text-[#C59B5F]" />
              Nhân viên tư vấn & đặt lịch 24/7 của Sen Việt Spa
            </span>
            <h1 className="text-3xl sm:text-5xl font-bold leading-tight">
              Tìm đúng liệu trình, <br />
              <span className="text-[#C59B5F]">an tâm từng phút thư giãn</span>
            </h1>
            <p className="text-sm sm:text-base text-[#E6DCCD]/90 max-w-xl leading-relaxed">
              Chỉ với tối đa 6 câu hỏi ngắn trong 2 phút, hệ thống tự động lọc chống chỉ định an toàn,
              chấm điểm gợi ý tối đa 3 dịch vụ phù hợp nhất và giúp bạn giữ chỗ tức thì — không trùng lịch,
              minh bạch cọc & hoàn tiền.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                to="/consultation"
                className="btn-gold px-6 py-3 rounded-xl font-semibold text-sm inline-flex items-center gap-2 shadow-lg"
              >
                <Sparkles className="w-4 h-4" />
                Tư vấn dịch vụ tự động
              </Link>
              <Link
                to="/book"
                className="px-6 py-3 rounded-xl font-semibold text-sm bg-[#FAF6F0] text-[#1B4332] hover:bg-[#F3ECE1] inline-flex items-center gap-2"
              >
                <CalendarCheck className="w-4 h-4" />
                Đặt lịch ngay
              </Link>
            </div>
            <div className="grid grid-cols-3 gap-4 pt-3 max-w-lg text-xs">
              <div>
                <div className="text-xl font-bold text-[#C59B5F]">18+</div>
                <div className="text-[#E6DCCD]/80">Dịch vụ & gói liệu trình</div>
              </div>
              <div>
                <div className="text-xl font-bold text-[#C59B5F]">0%</div>
                <div className="text-[#E6DCCD]/80">Trùng lịch KTV & phòng</div>
              </div>
              <div>
                <div className="text-xl font-bold text-[#C59B5F]">15 phút</div>
                <div className="text-[#E6DCCD]/80">Giữ chỗ QR minh bạch</div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="bg-[#FAF6F0] text-[#1F2421] rounded-2xl p-6 shadow-2xl border border-[#C59B5F]/30 space-y-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#A87E43]">
                Vòng khép kín Sen Việt Spa
              </div>
              <div className="space-y-3">
                {[
                  { step: '01', title: 'Tư vấn tự động thông minh', desc: 'Loại cứng chống chỉ định (mang thai, retinol, dị ứng) trước khi chấm điểm gợi ý Top 3.' },
                  { step: '02', title: 'Xếp lịch nguyên tử chống trùng', desc: 'Khóa đồng thời KTV đủ kỹ năng + phòng trống + 15 phút dọn dẹp chuẩn BR-04.' },
                  { step: '03', title: 'An toàn & Minh bạch cọc QR', desc: 'Lịch ≥ 500.000đ cọc 30%, hoàn 100% trước 24h; KTV xác nhận lại sức khỏe trước khi làm.' },
                  { step: '04', title: 'Đánh giá cải thiện gợi ý', desc: 'Điểm sao thực tế (khi đủ ≥ 5 lượt) tự động cộng vào xếp hạng tư vấn cho khách tiếp theo.' }
                ].map((item) => (
                  <div key={item.step} className="flex gap-3 p-3 rounded-xl bg-[#F3ECE1]/70">
                    <div className="w-8 h-8 rounded-lg bg-[#1B4332] text-[#C59B5F] font-bold text-xs flex items-center justify-center shrink-0">
                      {item.step}
                    </div>
                    <div>
                      <div className="font-semibold text-sm text-[#1B4332]">{item.title}</div>
                      <div className="text-xs text-[#4F5952] leading-relaxed">{item.desc}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Featured Services */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-14">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-[#A87E43]">
              Bảng dịch vụ tiêu biểu
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold text-[#1B4332] mt-1">
              Chăm sóc da & Dưỡng sinh chuẩn mực
            </h2>
          </div>
          <Link to="/services" className="text-sm font-semibold text-[#2D6A4F] hover:text-[#1B4332] inline-flex items-center gap-1">
            Xem tất cả {services.length} dịch vụ & Gói liệu trình <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {featured.map((svc) => (
            <div key={svc.id} className="lotus-card p-5 flex flex-col justify-between hover:border-[#C59B5F] transition">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#E6F0EA] text-[#1B4332]">
                    {svc.category}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs text-[#4F5952]">
                    <Clock className="w-3.5 h-3.5 text-[#A87E43]" />
                    {svc.duration_minutes} phút
                  </span>
                </div>
                <h3 className="font-bold text-lg text-[#1B4332] mb-1.5">{svc.name}</h3>
                <p className="text-xs text-[#4F5952] line-clamp-2 leading-relaxed mb-3">{svc.description}</p>
              </div>

              <div className="pt-3 border-t border-stone-100 flex items-center justify-between">
                <div>
                  <div className="text-base font-bold text-[#1B4332]">{formatVnd(svc.price)}</div>
                  <div className="text-[11px] flex items-center gap-1 text-[#A87E43]">
                    <Star className="w-3.5 h-3.5 fill-[#C59B5F] text-[#C59B5F]" />
                    {svc.ratingDisplay}
                  </div>
                </div>
                <Link
                  to={`/book?serviceId=${svc.id}`}
                  className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium"
                >
                  Đặt lịch
                </Link>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Trust & Testimonials */}
      <section className="bg-[#F3ECE1] border-y border-[#E6DCCD] py-14">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
            <div className="space-y-4">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#A87E43] uppercase tracking-wider">
                <Award className="w-4 h-4" /> Đánh giá xác thực 100%
              </span>
              <h2 className="text-2xl font-bold text-[#1B4332]">
                Chỉ khách hàng đã hoàn thành buổi làm mới được gửi đánh giá
              </h2>
              <p className="text-sm text-[#4F5952] leading-relaxed">
                Mỗi lịch hẹn chỉ được đánh giá 1 lần trong 14 ngày (BR-07). Mọi đánh giá dưới 3 sao được cảnh báo trực tiếp cho Chủ spa để kịp thời hỗ trợ.
              </p>
              <div className="space-y-2 text-xs text-[#1B4332]">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#2D6A4F]" />
                  <span>Cọc 30% cho dịch vụ từ 500.000đ, hoàn 100% khi hủy trước 24h</span>
                </div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#2D6A4F]" />
                  <span>Bảo mật hồ sơ sức khỏe theo phân quyền chặt chẽ</span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-4">
              {reviews.map((r) => (
                <div key={r.id} className="lotus-card p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center gap-0.5 text-[#C59B5F] mb-2">
                      {Array.from({ length: r.rating }).map((_, i) => (
                        <Star key={i} className="w-3.5 h-3.5 fill-[#C59B5F]" />
                      ))}
                    </div>
                    <p className="text-xs text-[#1F2421] leading-relaxed italic">“{r.comment}”</p>
                  </div>
                  <div className="mt-4 pt-2 border-t border-stone-100 text-[11px]">
                    <div className="font-semibold text-[#1B4332]">{r.customer_name}</div>
                    <div className="text-[#4F5952] truncate">{r.service_name}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
