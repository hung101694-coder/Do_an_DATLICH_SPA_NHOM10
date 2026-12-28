import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { Calendar, Clock, ShieldCheck, CreditCard, AlertCircle, AlertTriangle, CheckCircle2, Package } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { CONTRAINDICATIONS, SKIN_TYPES, formatVnd, getDateOffsetStr, getTodayDateStr, labelFor } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import QrDepositModal from '../components/QrDepositModal.jsx';

function parseJsonList(val) {
  if (Array.isArray(val)) return val;
  try {
    return JSON.parse(val || '[]');
  } catch {
    return [];
  }
}

function getMatchedContraindications(service, decl) {
  const contras = parseJsonList(service?.contraindications);
  if (contras.length === 0) return [];
  const declared = new Set(Array.isArray(decl?.specialConditions) ? decl.specialConditions : []);
  if (decl?.isPregnant) declared.add('pregnant');
  if (decl?.skinType === 'sensitive') declared.add('sensitive');
  if (/retinol|tretinoin|isotretinoin|adapalene|accutane/i.test(decl?.medications || '')) {
    declared.add('retinol');
  }
  return contras.filter((c) => declared.has(c));
}

function contraLabel(code) {
  if (code === 'sensitive') return 'Da nhạy cảm';
  return labelFor(CONTRAINDICATIONS, code);
}

const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

function formatQuickDayLabel(dateStr, idx) {
  if (idx === 0) return 'Hôm nay';
  if (idx === 1) return 'Ngày mai';
  const [y, m, d] = dateStr.split('-').map(Number);
  return WEEKDAY_SHORT[new Date(y, m - 1, d).getDay()];
}

function formatDayMonth(dateStr) {
  const [, m, d] = dateStr.split('-');
  return `${d}/${m}`;
}

export default function BookingPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();

  // Đọc prefill 1 lần trước khi effect chạy để tránh /profiles/me ghi đè
  const prefillRef = useRef(null);
  if (prefillRef.current === null) {
    try {
      const raw = sessionStorage.getItem('senviet_booking_prefill');
      prefillRef.current = raw ? JSON.parse(raw) : false;
    } catch {
      prefillRef.current = false;
    }
  }

  const [services, setServices] = useState([]);
  const [technicians, setTechnicians] = useState([]);
  const [myPackages, setMyPackages] = useState([]);
  const [policy, setPolicy] = useState({ deposit_threshold: 500000, deposit_percent: 30, hold_minutes: 15, cleanup_minutes: 15 });

  const [serviceId, setServiceId] = useState(searchParams.get('serviceId') || '');
  const [customerPackageId, setCustomerPackageId] = useState(searchParams.get('packageEnrollmentId') || '');
  const [date, setDate] = useState(getDateOffsetStr(1));
  const [technicianId, setTechnicianId] = useState('');
  const [slotsData, setSlotsData] = useState(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [weekSummary, setWeekSummary] = useState([]);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [paymentChoice, setPaymentChoice] = useState('DEFAULT');
  const [skinType, setSkinType] = useState('normal');
  const [allergies, setAllergies] = useState('');
  const [specialConditions, setSpecialConditions] = useState([]);
  const [isPregnant, setIsPregnant] = useState(false);
  const [medications, setMedications] = useState('');
  const [healthNotes, setHealthNotes] = useState('');
  const [consentGiven, setConsentGiven] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [createdModal, setCreatedModal] = useState(null);

  useEffect(() => {
    const pre = prefillRef.current;
    if (pre) {
      if (pre.serviceId) setServiceId(String(pre.serviceId));
      if (pre.skinType) setSkinType(pre.skinType);
      const initConditions = Array.isArray(pre.specialConditions)
        ? pre.specialConditions
        : pre.isPregnant
          ? ['pregnant']
          : [];
      setSpecialConditions(initConditions);
      setIsPregnant(Boolean(pre.isPregnant) || initConditions.includes('pregnant'));
      if (pre.healthNotes) setHealthNotes(pre.healthNotes);
      sessionStorage.removeItem('senviet_booking_prefill');
    }
  }, []);

  useEffect(() => {
    apiFetch('/services').then((d) => {
      setServices(d.services || []);
      const pre = prefillRef.current;
      if (!searchParams.get('serviceId') && !pre?.serviceId && d.services?.length) {
        setServiceId(String(d.services[0].id));
      }
    });
    apiFetch('/appointments/technicians').then((d) => setTechnicians(d.technicians || []));
    apiFetch('/admin/policy/public').then((p) => setPolicy(p)).catch(() => {});
  }, [searchParams]);

  useEffect(() => {
    if (!user) return;
    apiFetch('/profiles/me')
      .then((d) => {
        if (!d.profile) return;
        const pre = prefillRef.current || null;
        if (!pre?.skinType) {
          setSkinType(d.profile.skin_type || 'normal');
        }
        setAllergies(d.profile.allergies || '');
        setMedications(d.profile.medications || '');
        if (!pre) {
          const profPregnant = Boolean(d.profile.is_pregnant);
          setIsPregnant(profPregnant);
          setSpecialConditions(profPregnant ? ['pregnant'] : []);
        }
        if (!pre?.healthNotes) {
          setHealthNotes(d.profile.health_notes || '');
        }
        setConsentGiven(Boolean(d.profile.consent_given));
      })
      .catch(() => {});
    // Chỉ hiển thị buổi tặng bảo hành (GIFT-...), ẩn gói liệu trình trả góp theo phạm vi nhóm
    apiFetch('/packages/my')
      .then((d) =>
        setMyPackages(
          (d.enrollments || []).filter(
            (e) =>
              e.status === 'ACTIVE' &&
              e.remaining_sessions > 0 &&
              String(e.package_code || '').startsWith('GIFT-')
          )
        )
      )
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    if (!serviceId) return;
    setLoadingSummary(true);
    const qs = new URLSearchParams({ serviceId, days: '7' });
    if (technicianId) qs.set('technicianId', technicianId);
    apiFetch(`/appointments/availability-summary?${qs.toString()}`)
      .then((d) => setWeekSummary(d.days || []))
      .catch(() => setWeekSummary([]))
      .finally(() => setLoadingSummary(false));
  }, [serviceId, technicianId]);

  useEffect(() => {
    if (!serviceId || !date) return;
    setLoadingSlots(true);
    const qs = new URLSearchParams({ serviceId, date });
    if (technicianId) qs.set('technicianId', technicianId);
    apiFetch(`/appointments/slots?${qs.toString()}`)
      .then((d) => {
        setSlotsData(d);
        setSelectedSlot((prev) => {
          if (!prev) return null;
          return (d.slots || []).find((s) => s.startMinute === prev.startMinute) || null;
        });
      })
      .catch((err) => showToast(err.message, 'error'))
      .finally(() => setLoadingSlots(false));
  }, [serviceId, date, technicianId, showToast]);

  function toggleSpecialCondition(val) {
    setSpecialConditions((prev) => {
      const next = prev.includes(val) ? prev.filter((c) => c !== val) : [...prev, val];
      setIsPregnant(next.includes('pregnant'));
      return next;
    });
  }

  const selectedService = services.find((s) => String(s.id) === String(serviceId));
  const matchingEnrollments = myPackages.filter((p) => String(p.service_id) === String(serviceId));
  const activePkg = matchingEnrollments.find((p) => String(p.id) === String(customerPackageId));

  const matchedContraindications = getMatchedContraindications(selectedService, {
    skinType,
    isPregnant,
    medications,
    specialConditions
  });
  const hasContraindicationConflict = matchedContraindications.length > 0;

  const needsDeposit = !activePkg && selectedService && selectedService.price >= policy.deposit_threshold;
  const depositAmount = !activePkg && selectedService
    ? paymentChoice === 'PREPAY_100'
      ? selectedService.price
      : needsDeposit
        ? Math.round((selectedService.price * policy.deposit_percent) / 100)
        : 0
    : 0;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!user) {
      showToast('Vui lòng đăng nhập để giữ chỗ và đặt lịch hẹn', 'info');
      navigate('/login');
      return;
    }
    if (!selectedSlot) {
      showToast('Vui lòng chọn một khung giờ trống', 'error');
      return;
    }
    if (hasContraindicationConflict) {
      showToast('Dịch vụ đã chọn chống chỉ định với tình trạng bạn khai báo. Vui lòng đổi dịch vụ an toàn hơn.', 'error');
      return;
    }
    if (!consentGiven) {
      showToast('Vui lòng xác nhận đồng ý lưu thông tin hồ sơ sức khỏe (FR-07)', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/appointments', {
        method: 'POST',
        body: JSON.stringify({
          serviceId: Number(serviceId),
          date,
          startMinute: selectedSlot.startMinute,
          technicianId: technicianId ? Number(technicianId) : null,
          paymentChoice: needsDeposit ? paymentChoice : 'DEFAULT',
          customerPackageId: activePkg ? activePkg.id : null,
          healthDeclaration: {
            skinType,
            allergies,
            isPregnant,
            specialConditions,
            medications,
            healthNotes,
            consentGiven: true
          }
        })
      });

      if (res.qrData) {
        setCreatedModal(res);
      } else {
        showToast(`Đặt lịch thành công! Mã lịch: ${res.appointment.booking_code}`, 'success');
        navigate('/portal/customer');
      }
    } catch (err) {
      showToast(err.message, 'error');
      if (err.status === 409) {
        const qs = new URLSearchParams({ serviceId, date });
        if (technicianId) qs.set('technicianId', technicianId);
        apiFetch(`/appointments/slots?${qs.toString()}`).then(setSlotsData).catch(() => {});
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-[#1B4332]">Đặt lịch hẹn Sen Việt Spa</h1>
        <p className="text-sm text-[#4F5952] mt-1">
          Khung giờ hiển thị theo thời gian thực khi cả Kỹ thuật viên đủ kỹ năng và Phòng đều trống trọn buổi + {policy.cleanup_minutes} phút dọn dẹp (BR-04).
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          {/* 1. Service & Package */}
          <div className="lotus-card p-6 space-y-4">
            <h2 className="text-lg font-bold text-[#1B4332] flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#1B4332] text-[#FAF6F0] text-xs flex items-center justify-center">1</span>
              Chọn dịch vụ & Kỹ thuật viên
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#4F5952] mb-1">Dịch vụ</label>
                <select
                  value={serviceId}
                  onChange={(e) => {
                    setServiceId(e.target.value);
                    setCustomerPackageId('');
                  }}
                  className="w-full px-3 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                >
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.duration_minutes}p — {formatVnd(s.price)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#4F5952] mb-1">Kỹ thuật viên (tùy chọn)</label>
                <select
                  value={technicianId}
                  onChange={(e) => setTechnicianId(e.target.value)}
                  className="w-full px-3 py-2.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                >
                  <option value="">Tự động chọn KTV trống phù hợp</option>
                  {technicians.map((t) => (
                    <option key={t.id} value={t.id}>{t.full_name}</option>
                  ))}
                </select>
              </div>
            </div>

            {matchingEnrollments.length > 0 && (
              <div className="p-3.5 rounded-xl bg-[#E6F0EA] border border-[#2D6A4F]/30">
                <label className="block text-xs font-semibold text-[#1B4332] mb-1.5 flex items-center gap-1.5">
                  <Package className="w-4 h-4" /> Sử dụng buổi tặng (Khiếu nại / Bảo hành)
                </label>
                <select
                  value={customerPackageId}
                  onChange={(e) => setCustomerPackageId(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-[#2D6A4F]/40 bg-white"
                >
                  <option value="">Không dùng gói — Đặt buổi lẻ thông thường</option>
                  {matchingEnrollments.map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.canBookNextSession}>
                      {p.package_name} ({p.package_code}) — Còn {p.remaining_sessions}/{p.total_sessions} buổi
                      {!p.canBookNextSession ? ` [${p.blockedReason}]` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* 2. Date & Available Slots */}
          <div className="lotus-card p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-[#1B4332] flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-[#1B4332] text-[#FAF6F0] text-xs flex items-center justify-center">2</span>
                Chọn ngày & Khung giờ trống
              </h2>
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[#A87E43]" />
                <input
                  type="date"
                  min={getTodayDateStr()}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="px-3 py-1.5 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                />
              </div>
            </div>

            {/* Dải xem nhanh lịch trống 7 ngày tới */}
            <div>
              <div className="text-xs font-semibold text-[#4F5952] mb-2">
                Xem nhanh lịch còn trống 7 ngày tới:
              </div>
              {loadingSummary ? (
                <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
                  {Array.from({ length: 7 }).map((_, i) => (
                    <div key={i} className="h-16 rounded-xl bg-[#F3ECE1] animate-pulse" />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
                  {weekSummary.map((day, idx) => {
                    const isActive = date === day.date;
                    const isFull = day.availableCount === 0;
                    return (
                      <button
                        key={day.date}
                        type="button"
                        onClick={() => setDate(day.date)}
                        className={`p-2 rounded-xl border text-center transition ${
                          isActive
                            ? 'bg-[#1B4332] text-[#FAF6F0] border-[#1B4332] shadow-sm'
                            : isFull
                              ? 'bg-stone-100 text-stone-400 border-stone-200 hover:border-stone-300'
                              : 'bg-[#FAF6F0] text-[#1F2421] border-[#E6DCCD] hover:border-[#C59B5F]'
                        }`}
                      >
                        <div className={`text-[11px] font-semibold ${isActive ? 'text-[#E6DCCD]' : 'text-[#4F5952]'}`}>
                          {formatQuickDayLabel(day.date, idx)}
                        </div>
                        <div className="text-xs font-bold mt-0.5">{formatDayMonth(day.date)}</div>
                        <div
                          className={`text-[10px] font-semibold mt-1 px-1.5 py-0.5 rounded-full ${
                            isActive
                              ? isFull
                                ? 'bg-rose-500/30 text-rose-100'
                                : 'bg-[#40916C] text-white'
                              : isFull
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-[#E6F0EA] text-[#1B4332]'
                          }`}
                        >
                          {isFull ? 'Hết chỗ' : `Còn ${day.availableCount}`}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Chú thích & tổng quan trong ngày */}
            {slotsData && !loadingSlots && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1 border-t border-stone-100">
                <span className="text-[#1B4332] font-medium">
                  Ngày <strong>{formatDayMonth(date)}</strong>:{' '}
                  <strong className={slotsData.slots.length > 0 ? 'text-emerald-700' : 'text-rose-700'}>
                    còn {slotsData.slots.length}
                  </strong>
                  {' / '}
                  {(slotsData.allSlots || slotsData.slots).length} khung giờ trống
                </span>
                <div className="flex items-center gap-3 text-[11px] text-[#4F5952]">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#FAF6F0] border border-[#2D6A4F]" /> Còn trống
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#1B4332]" /> Đang chọn
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm bg-stone-200 border border-stone-300" /> Đã kín lịch
                  </span>
                </div>
              </div>
            )}

            {loadingSlots ? (
              <div className="py-8 text-center text-sm text-[#4F5952]">Đang kiểm tra lịch trống KTV & phòng...</div>
            ) : !slotsData || (slotsData.allSlots || slotsData.slots).length === 0 ? (
              <div className="py-8 text-center text-sm text-rose-700 bg-rose-50 rounded-xl border border-rose-200">
                Không còn khung giờ mở đặt trong ngày {formatDayMonth(date)}. Vui lòng chọn ngày khác ở dải 7 ngày phía trên.
              </div>
            ) : (
              <>
                {slotsData.slots.length === 0 && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    Tất cả khung giờ ngày <strong>{formatDayMonth(date)}</strong> đều đã kín lịch. Bạn hãy chọn ngày khác còn chỗ ở phía trên hoặc đổi KTV sang "Tự động chọn".
                  </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {(slotsData.allSlots || slotsData.slots).map((slot) => {
                    const isAvailable = slot.available !== false;
                    const isSelected = isAvailable && selectedSlot?.startMinute === slot.startMinute;
                    return (
                      <button
                        key={slot.startMinute}
                        type="button"
                        disabled={!isAvailable}
                        onClick={() => isAvailable && setSelectedSlot(slot)}
                        className={`p-3 rounded-xl border text-left transition ${
                          !isAvailable
                            ? 'bg-stone-100 text-stone-400 border-stone-200 cursor-not-allowed'
                            : isSelected
                              ? 'bg-[#1B4332] text-[#FAF6F0] border-[#1B4332] shadow-md'
                              : 'bg-[#FAF6F0] border-[#E6DCCD] hover:border-[#C59B5F]'
                        }`}
                      >
                        <div className={`font-bold text-sm flex items-center gap-1 ${!isAvailable ? 'line-through' : ''}`}>
                          <Clock className="w-3.5 h-3.5" /> {slot.startTime}
                        </div>
                        <div
                          className={`text-[11px] mt-0.5 ${
                            !isAvailable
                              ? 'text-rose-600 font-medium'
                              : isSelected
                                ? 'text-[#E6DCCD]'
                                : 'text-[#4F5952]'
                          }`}
                        >
                          {isAvailable
                            ? `${slot.availableTechnicians.length} KTV • ${slot.availableRoomCount} phòng`
                            : slot.unavailableReason || 'Đã kín lịch'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* 3. Health & Safety Declaration (FR-07 & BR-06) */}
          <div className="lotus-card p-6 space-y-4">
            <h2 className="text-lg font-bold text-[#1B4332] flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-[#1B4332] text-[#FAF6F0] text-xs flex items-center justify-center">3</span>
              Khai báo an toàn trước buổi làm (FR-07)
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#4F5952] mb-1">Loại da</label>
                <select
                  value={skinType}
                  onChange={(e) => setSkinType(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                >
                  {SKIN_TYPES.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#4F5952] mb-1">Dị ứng mỹ phẩm / thành phần</label>
                <input
                  type="text"
                  value={allergies}
                  onChange={(e) => setAllergies(e.target.value)}
                  placeholder="VD: Không, hoặc BHA / hương liệu..."
                  className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#4F5952] mb-1">Thuốc / hoạt chất đang dùng</label>
                <input
                  type="text"
                  value={medications}
                  onChange={(e) => setMedications(e.target.value)}
                  placeholder="VD: Retinol, Isotretinoin, thuốc kê đơn..."
                  className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-2">
                Tình trạng đặc biệt cần đối chiếu chống chỉ định (BR-06)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {CONTRAINDICATIONS.map((c) => {
                  const checked = specialConditions.includes(c.value);
                  return (
                    <label
                      key={c.value}
                      className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs cursor-pointer ${
                        checked ? 'bg-amber-50 border-amber-400 text-amber-950 font-medium' : 'bg-[#FAF6F0] border-[#E6DCCD]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSpecialCondition(c.value)}
                        className="w-4 h-4 accent-[#1B4332]"
                      />
                      <span>{c.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {hasContraindicationConflict && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">Cảnh báo chống chỉ định (BR-06): Không thể đặt dịch vụ này</div>
                  <p className="mt-0.5">
                    Dịch vụ <strong>{selectedService?.name}</strong> chống chỉ định với:{' '}
                    <strong>{matchedContraindications.map(contraLabel).join(', ')}</strong>. Vui lòng chọn dịch vụ khác hoặc{' '}
                    <Link to="/consultation" className="underline font-semibold">dùng Tư vấn tự động</Link> để chọn liệu trình an toàn.
                  </p>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Ghi chú thêm cho KTV</label>
              <textarea
                rows={2}
                value={healthNotes}
                onChange={(e) => setHealthNotes(e.target.value)}
                placeholder="Lưu ý thêm về vùng da nhạy cảm hoặc tiền sử bệnh lý..."
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
              />
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#E6F0EA]/70 border border-[#2D6A4F]/30 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={consentGiven}
                onChange={(e) => setConsentGiven(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#1B4332]"
              />
              <span>
                Tôi xác nhận thông tin trên là trung thực và <strong>đồng ý cho Sen Việt Spa lưu trữ hồ sơ sức khỏe</strong> nhằm phục vụ kiểm tra an toàn trước buổi làm (chỉ KTV được phân công mới có quyền xem).
              </span>
            </label>
          </div>
        </div>

        {/* Right column: Summary & Payment Policy */}
        <div className="lg:col-span-4 space-y-5">
          <div className="lotus-card p-6 sticky top-20 space-y-4">
            <h3 className="text-lg font-bold text-[#1B4332] border-b border-stone-200 pb-3">
              Tóm tắt lịch hẹn & Thanh toán
            </h3>

            {selectedService && (
              <div className="space-y-2 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="text-[#4F5952]">Dịch vụ:</span>
                  <span className="font-semibold text-right text-[#1B4332]">{selectedService.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4F5952]">Ngày & Giờ:</span>
                  <span className="font-semibold">
                    {date} • {selectedSlot ? `${selectedSlot.startTime} – ${selectedSlot.endTime}` : 'Chưa chọn giờ'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#4F5952]">Thời lượng:</span>
                  <span>{selectedService.duration_minutes} phút (+{policy.cleanup_minutes}p dọn phòng)</span>
                </div>

                <hr className="border-stone-200 my-2" />

                {activePkg ? (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                    Sử dụng <strong>1 buổi</strong> từ gói {activePkg.package_code}. Không phát sinh phí cọc!
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="text-[#4F5952]">Tổng giá trị:</span>
                      <span className="font-bold text-[#1B4332]">{formatVnd(selectedService.price)}</span>
                    </div>

                    {needsDeposit ? (
                      <div className="space-y-2 pt-1">
                        <div className="text-xs font-semibold text-[#A87E43] flex items-center gap-1">
                          <CreditCard className="w-3.5 h-3.5" />
                          Dịch vụ ≥ {formatVnd(policy.deposit_threshold)} yêu cầu giữ chỗ qua QR:
                        </div>
                        <label className="flex items-center gap-2 text-xs p-2.5 rounded-lg border border-[#E6DCCD] bg-[#FAF6F0] cursor-pointer">
                          <input
                            type="radio"
                            name="pay"
                            checked={paymentChoice === 'DEFAULT'}
                            onChange={() => setPaymentChoice('DEFAULT')}
                          />
                          <span>Đặt cọc {policy.deposit_percent}% ({formatVnd(Math.round((selectedService.price * policy.deposit_percent) / 100))})</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs p-2.5 rounded-lg border border-[#E6DCCD] bg-[#FAF6F0] cursor-pointer">
                          <input
                            type="radio"
                            name="pay"
                            checked={paymentChoice === 'PREPAY_100'}
                            onChange={() => setPaymentChoice('PREPAY_100')}
                          />
                          <span>Thanh toán trước 100% ({formatVnd(selectedService.price)})</span>
                        </label>
                        <div className="flex justify-between text-sm font-bold text-[#1B4332] pt-1">
                          <span>Cần chuyển khi giữ chỗ:</span>
                          <span>{formatVnd(depositAmount)}</span>
                        </div>
                        <div className="flex justify-between text-xs text-[#4F5952]">
                          <span>Còn lại thu tại quầy:</span>
                          <span>{formatVnd(selectedService.price - depositAmount)}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-[#E6F0EA] text-xs text-[#1B4332] flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          Dịch vụ dưới {formatVnd(policy.deposit_threshold)} được xác nhận ngay, thanh toán tại quầy sau buổi làm.
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="p-3 rounded-xl bg-[#F3ECE1] text-[11px] text-[#4F5952] space-y-1">
              <div className="font-semibold text-[#1B4332] flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#2D6A4F]" /> Chính sách đổi / hủy minh bạch (BR-03)
              </div>
              <div>• Hủy trước ≥ {policy.cancel_full_refund_hours} giờ: Hoàn 100% cọc</div>
              <div>• Hủy từ {policy.cancel_half_refund_hours}h đến &lt; {policy.cancel_full_refund_hours}h: Hoàn 50% cọc</div>
              <div>• Hủy dưới {policy.cancel_half_refund_hours}h hoặc không đến: Không hoàn cọc</div>
            </div>

            {hasContraindicationConflict && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-xs text-rose-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                <span>Dịch vụ đang chọn trùng chống chỉ định với bản khai sức khỏe. Hãy đổi dịch vụ để tiếp tục.</span>
              </div>
            )}

            {!user && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Bạn chưa đăng nhập. <Link to="/login" className="underline font-semibold">Đăng nhập ngay</Link> để hoàn tất đặt lịch.
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !selectedSlot || hasContraindicationConflict}
              className="btn-primary w-full py-3 rounded-xl font-semibold text-sm shadow-md disabled:opacity-50"
            >
              {submitting
                ? 'Đang khóa khung giờ...'
                : hasContraindicationConflict
                  ? 'Không thể đặt do chống chỉ định'
                  : needsDeposit
                    ? `Giữ chỗ ${policy.hold_minutes} phút & Tạo mã QR`
                    : 'Xác nhận đặt lịch ngay'}
            </button>
          </div>
        </div>
      </form>

      {createdModal && (
        <QrDepositModal
          appointment={createdModal.appointment}
          qrData={createdModal.qrData}
          onClose={() => {
            setCreatedModal(null);
            navigate('/portal/customer');
          }}
          onReported={() => {
            setCreatedModal(null);
            navigate('/portal/customer');
          }}
        />
      )}
    </div>
  );
}