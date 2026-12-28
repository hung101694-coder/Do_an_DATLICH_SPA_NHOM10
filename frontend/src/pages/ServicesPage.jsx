import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Clock, Search, Star, ShieldAlert, Package, MessageSquare, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { CONTRAINDICATIONS, GOALS, SKIN_TYPES, formatVnd, labelFor } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';

export default function ServicesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [tab, setTab] = useState('services'); // services | packages
  const [services, setServices] = useState([]);
  const [packages, setPackages] = useState([]);
  const [categories, setCategories] = useState([]);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [skinFilter, setSkinFilter] = useState('ALL');
  const [detailModal, setDetailModal] = useState(null);
  const [purchasingPkg, setPurchasingPkg] = useState(null);
  const [paymentPlan, setPaymentPlan] = useState('INSTALLMENT_3');
  const [loading, setLoading] = useState(true);
  const [submittingPkg, setSubmittingPkg] = useState(false);
  const [policy, setPolicy] = useState({ deposit_threshold: 500000, deposit_percent: 30 });

  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiFetch('/services').then((d) => {
        setServices(d.services || []);
        setCategories(d.categories || []);
      }),
      apiFetch('/packages').then((d) => setPackages(d.packages || [])).catch(() => {}),
      apiFetch('/admin/policy/public').then((p) => setPolicy((prev) => ({ ...prev, ...p }))).catch(() => {})
    ])
      .catch((err) => showToast(err.message || 'Không thể tải danh mục dịch vụ', 'error'))
      .finally(() => setLoading(false));
  }, [showToast]);

  async function openServiceDetail(svc) {
    try {
      const data = await apiFetch(`/services/${svc.id}`);
      setDetailModal(data);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handlePurchasePackage() {
    if (!user) {
      showToast('Vui lòng đăng nhập để đăng ký gói liệu trình', 'info');
      navigate('/login');
      return;
    }
    if (submittingPkg) return;
    setSubmittingPkg(true);
    try {
      const res = await apiFetch('/packages/purchase', {
        method: 'POST',
        body: JSON.stringify({ packageId: purchasingPkg.id, paymentPlan })
      });
      showToast(`Đã đăng ký gói ${res.enrollment.package_code} thành công!`, 'success');
      setPurchasingPkg(null);
      navigate('/portal/customer');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmittingPkg(false);
    }
  }

  const filtered = services.filter((s) => {
    if (categoryFilter !== 'ALL' && s.category !== categoryFilter) return false;
    if (skinFilter !== 'ALL' && !s.suitable_skin_types.includes(skinFilter)) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-[#1B4332]">Danh mục Dịch vụ & Gói liệu trình</h1>
          <p className="text-sm text-[#4F5952] mt-1">
            Công khai giá, thời lượng, mức cọc ({policy.deposit_percent}% cho dịch vụ từ {formatVnd(policy.deposit_threshold)}) và chống chỉ định an toàn.
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-[#F3ECE1] p-1 border border-[#E6DCCD]">
          <button
            onClick={() => setTab('services')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
              tab === 'services' ? 'bg-[#1B4332] text-[#FAF6F0]' : 'text-[#1B4332]'
            }`}
          >
            Dịch vụ lẻ ({services.length})
          </button>
          <button
            onClick={() => setTab('packages')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition inline-flex items-center gap-1.5 ${
              tab === 'packages' ? 'bg-[#1B4332] text-[#FAF6F0]' : 'text-[#1B4332]'
            }`}
          >
            <Package className="w-4 h-4" />
            Gói liệu trình ({packages.length})
          </button>
        </div>
      </div>

      {tab === 'services' ? (
        <>
          {/* Filters */}
          <div className="lotus-card p-4 mb-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-3" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm dịch vụ (VD: trị mụn, dưỡng sinh...)"
                className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0] focus:outline-none focus:border-[#2D6A4F]"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            >
              <option value="ALL">Tất cả nhóm dịch vụ</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={skinFilter}
              onChange={(e) => setSkinFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            >
              <option value="ALL">Tất cả loại da</option>
              {SKIN_TYPES.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </div>

          {loading ? (
            <div className="lotus-card p-10 text-center text-sm text-[#4F5952]">Đang tải danh mục dịch vụ...</div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((svc) => (
              <div key={svc.id} className="lotus-card p-5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#E6F0EA] text-[#1B4332]">
                      {svc.category}
                    </span>
                    <span className="text-xs text-[#4F5952] inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-[#A87E43]" />
                      {svc.duration_minutes} phút {svc.room_type === 'DOUBLE' ? '• Phòng đôi' : ''}
                    </span>
                  </div>

                  <h3 className="font-bold text-lg text-[#1B4332]">{svc.name}</h3>
                  <p className="text-xs text-[#4F5952] mt-1.5 leading-relaxed">{svc.description}</p>

                  {svc.contraindications?.length > 0 && (
                    <div className="mt-3 p-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                      <span>
                        Chống chỉ định:{' '}
                        {svc.contraindications.map((c) => labelFor(CONTRAINDICATIONS, c)).join('; ')}
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-3 border-t border-stone-100">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <div className="text-lg font-bold text-[#1B4332]">{formatVnd(svc.price)}</div>
                      <div className="text-[11px] text-[#4F5952]">
                        {svc.price >= policy.deposit_threshold
                          ? `Cọc ${policy.deposit_percent}%: ${formatVnd(Math.round((svc.price * policy.deposit_percent) / 100))}`
                          : 'Thanh toán tại quầy (không cần cọc)'}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="inline-flex items-center gap-1 text-xs font-medium text-[#A87E43]">
                        <Star className="w-3.5 h-3.5 fill-[#C59B5F] text-[#C59B5F]" />
                        {svc.ratingEligible ? `${svc.avg_rating}/5` : 'Chưa đủ đánh giá'}
                      </div>
                      <div className="text-[11px] text-stone-400">({svc.review_count} đánh giá)</div>
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button
                      onClick={() => openServiceDetail(svc)}
                      className="flex-1 py-2 px-3 rounded-xl border border-[#E6DCCD] text-xs font-medium text-[#1B4332] hover:bg-[#F3ECE1] inline-flex items-center justify-center gap-1"
                    >
                      <MessageSquare className="w-3.5 h-3.5" /> Chi tiết & Đánh giá
                    </button>
                    <Link
                      to={`/book?serviceId=${svc.id}`}
                      className="flex-1 btn-primary py-2 px-3 rounded-xl text-xs font-semibold text-center"
                    >
                      Đặt lịch
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
          )}
        </>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {packages.map((pkg) => {
            const savings = pkg.original_price - pkg.package_price;
            return (
              <div key={pkg.id} className="lotus-card p-6 flex flex-col justify-between border-t-4 border-t-[#C59B5F]">
                <div>
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="font-mono font-semibold text-[#A87E43]">{pkg.code}</span>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-medium">
                      Hạn dùng {pkg.validity_months} tháng
                    </span>
                  </div>
                  <h3 className="text-xl font-bold text-[#1B4332]">{pkg.name}</h3>
                  <p className="text-xs text-[#4F5952] mt-2 leading-relaxed">{pkg.description}</p>
                  <div className="mt-4 p-3 rounded-xl bg-[#FAF6F0] border border-[#E6DCCD] text-xs space-y-1">
                    <div>Dịch vụ áp dụng: <strong>{pkg.service_name}</strong></div>
                    <div>Số buổi: <strong>{pkg.total_sessions} buổi</strong> ({pkg.duration_minutes}p/buổi)</div>
                    <div>Hỗ trợ trả 3 đợt: <strong>40% → 30% (trước buổi 4) → 30% (trước buổi 7)</strong></div>
                  </div>
                </div>

                <div className="mt-5 pt-4 border-t border-stone-100">
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-[#1B4332]">{formatVnd(pkg.package_price)}</span>
                    <span className="text-xs text-stone-400 line-through">{formatVnd(pkg.original_price)}</span>
                  </div>
                  <div className="text-xs text-emerald-700 font-medium mb-4">
                    Tiết kiệm {formatVnd(savings)} so với mua lẻ
                  </div>
                  <button
                    onClick={() => setPurchasingPkg(pkg)}
                    className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold"
                  >
                    Đăng ký gói liệu trình
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Service Detail & Reviews Modal */}
      {detailModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-xl w-full p-6 max-h-[88vh] overflow-y-auto relative border border-[#E6DCCD]">
            <button onClick={() => setDetailModal(null)} className="absolute top-4 right-4 text-stone-500 hover:text-stone-800">
              <X className="w-5 h-5" />
            </button>
            <span className="text-xs font-semibold text-[#A87E43]">{detailModal.service.category}</span>
            <h3 className="text-2xl font-bold text-[#1B4332] mt-1">{detailModal.service.name}</h3>
            <p className="text-sm text-[#4F5952] mt-2">{detailModal.service.description}</p>
            <div className="mt-3 p-3 rounded-xl bg-white border border-[#E6DCCD] text-xs space-y-1.5">
              <div><strong>Hiệu quả:</strong> {detailModal.service.benefits}</div>
              <div><strong>Loại da phù hợp:</strong> {detailModal.service.suitable_skin_types.map((s) => labelFor(SKIN_TYPES, s)).join(', ')}</div>
              <div><strong>Mục tiêu:</strong> {detailModal.service.target_goals.map((g) => labelFor(GOALS, g)).join(', ')}</div>
            </div>

            <div className="mt-5">
              <h4 className="font-bold text-sm text-[#1B4332] mb-2">
                Đánh giá từ khách hàng ({detailModal.reviews.length})
              </h4>
              {detailModal.reviews.length === 0 ? (
                <p className="text-xs text-stone-500">Chưa có đánh giá nào.</p>
              ) : (
                <div className="space-y-2.5">
                  {detailModal.reviews.map((rv) => (
                    <div key={rv.id} className="bg-white p-3 rounded-xl border border-[#E6DCCD] text-xs">
                      <div className="flex justify-between items-center mb-1">
                        <strong className="text-[#1B4332]">{rv.customer_name}</strong>
                        <span className="text-[#A87E43] font-semibold">{'★'.repeat(rv.rating)} ({rv.rating}/5)</span>
                      </div>
                      <p className="text-[#4F5952]">{rv.comment}</p>
                      <div className="text-[10px] text-stone-400 mt-1">KTV: {rv.technician_name} • {rv.created_at}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Package Purchase Modal */}
      {purchasingPkg && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative">
            <button onClick={() => setPurchasingPkg(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Đăng ký {purchasingPkg.name}</h3>
            <p className="text-xs text-[#4F5952] mt-1">Chọn hình thức thanh toán (Bảng 1.4 & BR-10)</p>

            <div className="mt-4 space-y-2.5 text-sm">
              <label className={`block p-3.5 rounded-xl border cursor-pointer ${paymentPlan === 'INSTALLMENT_3' ? 'bg-white border-[#1B4332]' : 'bg-[#F3ECE1] border-[#E6DCCD]'}`}>
                <input
                  type="radio"
                  name="plan"
                  checked={paymentPlan === 'INSTALLMENT_3'}
                  onChange={() => setPaymentPlan('INSTALLMENT_3')}
                  className="mr-2"
                />
                <strong>Thanh toán theo 3 đợt (40% / 30% / 30%)</strong>
                <div className="text-xs text-[#4F5952] mt-1 pl-5">
                  Đợt 1: {formatVnd(Math.round(purchasingPkg.package_price * 0.4))} khi mua •
                  Đợt 2: {formatVnd(Math.round(purchasingPkg.package_price * 0.3))} trước buổi 4 •
                  Đợt 3: phần còn lại trước buổi 7.
                </div>
              </label>

              <label className={`block p-3.5 rounded-xl border cursor-pointer ${paymentPlan === 'ONE_TIME' ? 'bg-white border-[#1B4332]' : 'bg-[#F3ECE1] border-[#E6DCCD]'}`}>
                <input
                  type="radio"
                  name="plan"
                  checked={paymentPlan === 'ONE_TIME'}
                  onChange={() => setPaymentPlan('ONE_TIME')}
                  className="mr-2"
                />
                <strong>Thanh toán 1 lần toàn bộ ({formatVnd(purchasingPkg.package_price)})</strong>
              </label>
            </div>

            <button
              disabled={submittingPkg}
              onClick={handlePurchasePackage}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold mt-5 disabled:opacity-50"
            >
              {submittingPkg ? 'Đang đăng ký gói...' : 'Xác nhận đăng ký gói'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
