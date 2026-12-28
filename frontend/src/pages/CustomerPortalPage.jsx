import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Calendar, QrCode, Star, MessageSquareWarning, CheckCircle2, XCircle, RefreshCw, Package, ShieldCheck, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { COMPLAINT_STATUS_META, RESOLUTION_LABELS, SKIN_TYPES, formatVnd, getTodayDateStr, minutesToTime } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import LifecycleStepper from '../components/LifecycleStepper.jsx';
import QrDepositModal from '../components/QrDepositModal.jsx';
import ConfirmModal from '../components/ConfirmModal.jsx';

export default function CustomerPortalPage() {
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [tab, setTab] = useState('appointments');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);

  const [appointments, setAppointments] = useState([]);
  const [enrollments, setEnrollments] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [profile, setProfile] = useState({
    skin_type: 'normal',
    allergies: '',
    is_pregnant: 0,
    medications: '',
    health_notes: '',
    consent_given: 1
  });

  const [qrModal, setQrModal] = useState(null);
  const [cancelModal, setCancelModal] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [rescheduleModal, setRescheduleModal] = useState(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleSlots, setRescheduleSlots] = useState([]);
  const [rescheduleMinute, setRescheduleMinute] = useState(null);

  const [reviewModal, setReviewModal] = useState(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');

  const [complaintModal, setComplaintModal] = useState(null);
  const [complaintDesc, setComplaintDesc] = useState('');
  const [complaintSeverity, setComplaintSeverity] = useState('MEDIUM');
  const [confirmDialog, setConfirmDialog] = useState(null);

  function loadAll({ noCache = false, showSpinner = false } = {}) {
    if (showSpinner) setLoading(true);
    Promise.all([
      apiFetch('/appointments', { noCache }).then((d) => setAppointments(d.appointments || [])),
      // B-04: Hiển thị trọn vẹn cả gói liệu trình mua thật (GOI-...) lẫn gói buổi tặng bảo hành (GIFT-...)
      apiFetch('/packages/my', { noCache }).then((d) => setEnrollments(d.enrollments || [])),
      apiFetch('/complaints', { noCache }).then((d) => setComplaints(d.complaints || [])),
      apiFetch('/profiles/me', { noCache }).then((d) => d.profile && setProfile(d.profile))
    ])
      .catch((err) => showToast(err.message || 'Không thể tải dữ liệu khách hàng', 'error'))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadAll({ showSpinner: true });
  }, []);

  const hasPendingReport = appointments.some((a) => a.status === 'HOLD' && a.deposit_reported_at);

  useEffect(() => {
    if (!hasPendingReport) return;
    const id = setInterval(() => {
      apiFetch('/appointments', { noCache: true }).then((d) => setAppointments(d.appointments || [])).catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }, [hasPendingReport]);

  async function openQr(appt) {
    try {
      const detail = await apiFetch(`/appointments/${appt.id}`, { noCache: true });
      setQrModal({ appointment: detail.appointment, qrData: detail.qrData });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function openCancel(appt) {
    try {
      const detail = await apiFetch(`/appointments/${appt.id}`, { noCache: true });
      setCancelReason('');
      setCancelModal({ appointment: detail.appointment, refundPreview: detail.refundPreview });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function confirmCancel() {
    if (busyKey) return;
    setBusyKey('cancel');
    try {
      const res = await apiFetch(`/appointments/${cancelModal.appointment.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason || 'Khách hàng chủ động hủy lịch' })
      });
      showToast(`Đã hủy lịch. Hoàn tiền: ${formatVnd(res.refundInfo.refundAmount)}`, 'success');
      setCancelModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function openReschedule(appt) {
    setRescheduleModal(appt);
    setRescheduleDate(appt.appointment_date);
    setRescheduleMinute(null);
    try {
      const data = await apiFetch(`/appointments/slots?serviceId=${appt.service_id}&date=${appt.appointment_date}`);
      setRescheduleSlots(data.slots || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function changeRescheduleDate(newDate) {
    setRescheduleDate(newDate);
    setRescheduleMinute(null);
    try {
      const data = await apiFetch(`/appointments/slots?serviceId=${rescheduleModal.service_id}&date=${newDate}`);
      setRescheduleSlots(data.slots || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function submitReschedule() {
    if (rescheduleMinute === null || busyKey) return;
    setBusyKey('reschedule');
    try {
      await apiFetch(`/appointments/${rescheduleModal.id}/reschedule`, {
        method: 'POST',
        body: JSON.stringify({ date: rescheduleDate, startMinute: rescheduleMinute })
      });
      showToast('Đã đổi lịch hẹn thành công!', 'success');
      setRescheduleModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  function promptConfirmCompleted(appt) {
    setConfirmDialog({
      title: `Xác nhận hoàn thành buổi làm ${appt.booking_code}`,
      description: `Bạn xác nhận Kỹ thuật viên đã thực hiện xong dịch vụ "${appt.service_name}"?`,
      confirmText: 'Xác nhận hoàn thành',
      tone: 'primary',
      action: async () => {
        await apiFetch(`/appointments/${appt.id}/customer-confirm`, { method: 'POST' });
        showToast('Đã xác nhận hoàn thành buổi làm!', 'success');
        loadAll({ noCache: true });
      }
    });
  }

  async function submitReview(e) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey('review');
    try {
      await apiFetch('/reviews', {
        method: 'POST',
        body: JSON.stringify({
          appointmentId: reviewModal.id,
          rating: reviewRating,
          comment: reviewComment
        })
      });
      showToast('Cảm ơn bạn đã gửi đánh giá cho Sen Việt Spa!', 'success');
      setReviewModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function submitComplaint(e) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey('complaint');
    try {
      await apiFetch('/complaints', {
        method: 'POST',
        body: JSON.stringify({
          appointmentId: complaintModal.id,
          description: complaintDesc,
          severity: complaintSeverity
        })
      });
      showToast('Đã tạo phiếu khiếu nại/bảo hành. Quản lý sẽ phản hồi trong 24h!', 'success');
      setComplaintModal(null);
      setComplaintDesc('');
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  function promptCloseComplaint(c) {
    setConfirmDialog({
      title: `Đóng phiếu khiếu nại ${c.ticket_code}`,
      description: 'Bạn xác nhận phương án hỗ trợ/bảo hành đã thỏa đáng và muốn đóng phiếu khiếu nại này?',
      confirmText: 'Xác nhận & Đóng phiếu',
      tone: 'primary',
      action: async () => {
        await apiFetch(`/complaints/${c.id}/customer-confirm`, { method: 'PATCH' });
        showToast('Đã xác nhận đóng phiếu khiếu nại!', 'success');
        loadAll({ noCache: true });
      }
    });
  }

  async function executeConfirmDialog() {
    if (!confirmDialog || busyKey) return;
    setBusyKey('dialog');
    try {
      await confirmDialog.action();
      setConfirmDialog(null);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function saveProfile(e) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey('profile');
    try {
      await apiFetch('/profiles/me', {
        method: 'PUT',
        body: JSON.stringify({ ...profile, consent_given: true })
      });
      showToast('Đã cập nhật hồ sơ sức khỏe!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332]">Không gian Khách hàng</h1>
          <p className="text-xs sm:text-sm text-[#4F5952]">
            Theo dõi lịch hẹn, cọc QR, gói liệu trình, hồ sơ sức khỏe và đánh giá dịch vụ.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadAll({ noCache: true, showSpinner: true })}
            className="px-3.5 py-2.5 rounded-xl border border-[#E6DCCD] text-xs font-semibold text-[#1B4332] hover:bg-[#F3ECE1] inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Làm mới
          </button>
          <Link to="/book" className="btn-primary px-4 py-2.5 rounded-xl text-sm font-semibold">
            + Đặt lịch mới
          </Link>
        </div>
      </div>

      {/* Tabs — B-04: Mở lại đầy đủ tab Gói liệu trình */}
      <div className="flex flex-wrap gap-2 mb-6 border-b border-[#E6DCCD] pb-3">
        {[
          { key: 'appointments', label: `Lịch hẹn của tôi (${appointments.length})` },
          { key: 'packages', label: `Gói liệu trình (${enrollments.length})` },
          { key: 'complaints', label: `Khiếu nại / Bảo hành (${complaints.length})` },
          { key: 'profile', label: 'Hồ sơ sức khỏe' }
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 rounded-xl text-sm font-medium transition ${
              tab === t.key ? 'bg-[#1B4332] text-[#FAF6F0]' : 'bg-[#F3ECE1] text-[#1B4332] hover:bg-[#E6DCCD]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="lotus-card p-10 text-center text-sm text-[#4F5952]">Đang tải dữ liệu của bạn...</div>
      ) : null}

      {!loading && tab === 'appointments' && (
        <div className="space-y-4">
          {appointments.length === 0 ? (
            <div className="lotus-card p-10 text-center text-sm text-[#4F5952]">
              Bạn chưa có lịch hẹn nào. <Link to="/consultation" className="text-[#1B4332] font-semibold underline">Thử tư vấn tự động ngay</Link>.
            </div>
          ) : (
            appointments.map((a) => {
              const hasActiveComplaint = complaints.some(
                (c) => c.appointment_id === a.id && c.status !== 'REJECTED'
              );
              return (
                <div key={a.id} className="lotus-card p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#A87E43]">{a.booking_code}</span>
                        {/* U-01: Hiển thị đúng 1 huy hiệu trạng thái duy nhất (không lặp đúp) */}
                        {a.status === 'HOLD' && a.deposit_reported_at ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-300">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Đã báo CK — Chờ lễ tân đối chiếu
                          </span>
                        ) : (
                          <StatusBadge status={a.status} />
                        )}
                      </div>
                      <h3 className="text-lg font-bold text-[#1B4332] mt-1">{a.service_name}</h3>
                      <div className="text-xs text-[#4F5952] mt-1 flex flex-wrap gap-x-4 gap-y-1">
                        <span><Calendar className="w-3.5 h-3.5 inline mr-1" />{a.appointment_date} • {minutesToTime(a.start_minute)}–{minutesToTime(a.end_minute)}</span>
                        <span>KTV: <strong>{a.technician_name || 'Đang phân công'}</strong></span>
                        <span>Phòng: <strong>{a.room_name}</strong></span>
                      </div>
                    </div>

                    <div className="text-right text-xs">
                      <div className="text-base font-bold text-[#1B4332]">{formatVnd(a.total_amount)}</div>
                      {a.deposit_required > 0 && (
                        <div className="text-[#4F5952]">
                          Cọc: {formatVnd(a.deposit_paid)} / {formatVnd(a.deposit_required)}
                        </div>
                      )}
                      {a.remaining_amount > 0 && a.status !== 'CANCELLED' && (
                        <div className="text-amber-700 font-medium">Còn lại: {formatVnd(a.remaining_amount)}</div>
                      )}
                      {a.refund_amount > 0 && (
                        <div className="text-emerald-700 font-semibold">Đã hoàn: {formatVnd(a.refund_amount)}</div>
                      )}
                    </div>
                  </div>

                  <LifecycleStepper status={a.status} />
                  {a.status === 'HOLD' && a.deposit_reported_at && (
                    <div className="text-xs p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-sky-900">
                      Bạn đã báo chuyển khoản lúc <strong>{a.deposit_reported_at}</strong>. Lịch được giữ đến <strong>{a.hold_expires_at?.slice(11, 16)}</strong> để lễ tân đối chiếu sao kê. Nếu quá giờ này mà chưa được xác nhận, lịch sẽ tự hủy — vui lòng liên hệ lễ tân.
                    </div>
                  )}
                  {a.ktv_rejected_or_swapped && (
                    <div className="text-xs p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                      {a.ktv_rejected_or_swapped}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-2 border-t border-stone-100">
                    {a.status === 'HOLD' && a.deposit_required > 0 && (
                      <button onClick={() => openQr(a)} className="btn-gold px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5">
                        <QrCode className="w-3.5 h-3.5" /> {a.deposit_reported_at ? 'Xem lại mã QR / Thông tin CK' : 'Mở mã QR thanh toán cọc'}
                      </button>
                    )}
                    {['HOLD', 'CONFIRMED'].includes(a.status) && (
                      <>
                        <button onClick={() => openReschedule(a)} className="px-3 py-1.5 rounded-lg border border-[#E6DCCD] text-xs font-medium hover:bg-[#F3ECE1] inline-flex items-center gap-1">
                          <RefreshCw className="w-3.5 h-3.5" /> Đổi giờ
                        </button>
                        <button onClick={() => openCancel(a)} className="px-3 py-1.5 rounded-lg border border-rose-200 text-rose-700 text-xs font-medium hover:bg-rose-50 inline-flex items-center gap-1">
                          <XCircle className="w-3.5 h-3.5" /> Hủy lịch
                        </button>
                      </>
                    )}
                    {a.status === 'COMPLETED' && (
                      <button onClick={() => promptConfirmCompleted(a)} className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Xác nhận buổi làm đã hoàn thành
                      </button>
                    )}
                    {['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(a.status) && !a.review_id && (
                      <button
                        onClick={() => {
                          setReviewRating(5);
                          setReviewComment('');
                          setReviewModal(a);
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-600" /> Gửi đánh giá (1–5★)
                      </button>
                    )}
                    {['COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(a.status) && !hasActiveComplaint && (
                      <button
                        onClick={() => setComplaintModal(a)}
                        className="px-3 py-1.5 rounded-lg border border-stone-300 text-stone-700 text-xs font-medium hover:bg-stone-100 inline-flex items-center gap-1"
                      >
                        <MessageSquareWarning className="w-3.5 h-3.5" /> Khiếu nại / Bảo hành
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {!loading && tab === 'packages' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {enrollments.length === 0 ? (
            <div className="col-span-2 lotus-card p-8 text-center text-sm text-[#4F5952]">
              Bạn chưa đăng ký gói liệu trình nào. <Link to="/services" className="text-[#1B4332] font-semibold underline">Xem các gói liệu trình</Link>.
            </div>
          ) : (
            enrollments.map((cp) => (
              <div key={cp.id} className="lotus-card p-5 space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <span className="font-mono text-xs font-bold text-[#A87E43]">{cp.package_code}</span>
                    <h3 className="font-bold text-lg text-[#1B4332]">{cp.package_name}</h3>
                    <p className="text-xs text-[#4F5952]">Hạn dùng: {cp.expires_at} • Còn {cp.remaining_sessions}/{cp.total_sessions} buổi</p>
                  </div>
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#E6F0EA] text-[#1B4332] font-semibold">
                    {cp.status}
                  </span>
                </div>

                <div className="space-y-1.5 bg-[#FAF6F0] p-3 rounded-xl border border-[#E6DCCD] text-xs">
                  <div className="font-semibold text-[#1B4332]">Các đợt thanh toán (BR-10):</div>
                  {cp.installments.map((inst) => (
                    <div key={inst.id} className="flex justify-between items-center">
                      <span>Đợt {inst.installment_no} ({inst.percent}% — trước buổi {inst.due_before_session}): {formatVnd(inst.amount)}</span>
                      <span
                        className={`font-semibold ${
                          inst.status === 'PAID'
                            ? 'text-emerald-700'
                            : inst.status === 'CANCELLED'
                              ? 'text-stone-500 line-through'
                              : 'text-amber-700'
                        }`}
                      >
                        {inst.status === 'PAID' ? 'Đã thanh toán' : inst.status === 'CANCELLED' ? 'Đã hủy' : 'Chưa thanh toán'}
                      </span>
                    </div>
                  ))}
                </div>

                {cp.blockedReason && (
                  <div className="text-xs p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                    {cp.blockedReason} (liên hệ Lễ tân để xác nhận đợt đóng).
                  </div>
                )}

                <button
                  disabled={!cp.canBookNextSession}
                  onClick={() => navigate(`/book?serviceId=${cp.service_id}&packageEnrollmentId=${cp.id}`)}
                  className="btn-primary w-full py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Package className="w-4 h-4" /> Đặt lịch buổi tiếp theo từ gói này
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {!loading && tab === 'complaints' && (
        <div className="space-y-4">
          {complaints.length === 0 ? (
            <div className="lotus-card p-8 text-center text-sm text-[#4F5952]">
              Không có phiếu khiếu nại/bảo hành nào.
            </div>
          ) : (
            complaints.map((c) => (
              <div key={c.id} className="lotus-card p-5 space-y-2">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#A87E43]">{c.ticket_code}</span>
                    <span className={`text-xs px-2.5 py-0.5 rounded-full font-medium ${COMPLAINT_STATUS_META[c.status]?.bg}`}>
                      {COMPLAINT_STATUS_META[c.status]?.label}
                    </span>
                  </div>
                  <span className="text-xs text-[#4F5952]">Lịch gốc: {c.booking_code} ({c.service_name})</span>
                </div>
                <p className="text-sm text-[#1F2421]">{c.description}</p>
                {c.inspector_technician_name && (
                  <div className="text-xs text-[#4F5952]">
                    KTV kiểm tra độc lập: <strong>{c.inspector_technician_name}</strong>
                    {c.inspection_notes && ` — Kết quả: "${c.inspection_notes}"`}
                  </div>
                )}
                {c.resolution_type && (
                  <div className="text-xs p-2.5 rounded-lg bg-[#E6F0EA] text-[#1B4332]">
                    Phương án duyệt: <strong>{RESOLUTION_LABELS[c.resolution_type]}</strong>
                    {c.resolution_note && ` (${c.resolution_note})`}
                    {c.warranty_booking_code && ` • Mã lịch bảo hành: ${c.warranty_booking_code}`}
                    {c.gift_package_code && ` • Mã gói tặng: ${c.gift_package_code}`}
                  </div>
                )}
                {/* U-03: Bỏ c.status === 'REJECTED' khỏi nút đóng phiếu để không phát sinh lỗi HTTP 400 */}
                {(c.status === 'WARRANTY_BOOKED' ||
                  (c.status === 'APPROVED' && ['PARTIAL_REFUND', 'GIFT_SESSION'].includes(c.resolution_type))) &&
                  !c.customer_confirmed && (
                    <button
                      onClick={() => promptCloseComplaint(c)}
                      className="btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold"
                    >
                      Xác nhận đã được xử lý xong & Đóng phiếu
                    </button>
                  )}
              </div>
            ))
          )}
        </div>
      )}

      {!loading && tab === 'profile' && (
        <form onSubmit={saveProfile} className="lotus-card p-6 max-w-2xl space-y-4">
          <div className="flex items-center gap-2 text-[#1B4332] font-bold text-lg">
            <ShieldCheck className="w-5 h-5 text-[#2D6A4F]" /> Hồ sơ sức khỏe & An toàn (FR-07)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Loại da</label>
              <select
                value={profile.skin_type || 'normal'}
                onChange={(e) => setProfile({ ...profile, skin_type: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
              >
                {SKIN_TYPES.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Dị ứng</label>
              <input
                type="text"
                value={profile.allergies || ''}
                onChange={(e) => setProfile({ ...profile, allergies: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Thuốc đang dùng</label>
              <input
                type="text"
                value={profile.medications || ''}
                onChange={(e) => setProfile({ ...profile, medications: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={Boolean(profile.is_pregnant)}
                  onChange={(e) => setProfile({ ...profile, is_pregnant: e.target.checked ? 1 : 0 })}
                />
                <span>Đang mang thai</span>
              </label>
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4F5952] mb-1">Ghi chú sức khỏe</label>
            <textarea
              rows={3}
              value={profile.health_notes || ''}
              onChange={(e) => setProfile({ ...profile, health_notes: e.target.value })}
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            />
          </div>
          <button
            type="submit"
            disabled={busyKey === 'profile'}
            className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            {busyKey === 'profile' ? 'Đang lưu...' : 'Lưu hồ sơ sức khỏe'}
          </button>
        </form>
      )}

      {/* QR Modal */}
      {qrModal && (
        <QrDepositModal
          appointment={qrModal.appointment}
          qrData={qrModal.qrData}
          onClose={() => setQrModal(null)}
          onReported={() => {
            setQrModal(null);
            loadAll({ noCache: true });
          }}
        />
      )}

      {/* Cancel Modal */}
      {cancelModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button disabled={busyKey === 'cancel'} onClick={() => setCancelModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Xác nhận hủy lịch {cancelModal.appointment.booking_code}</h3>
            {cancelModal.refundPreview && (
              <div className="p-3.5 rounded-xl bg-white border border-[#E6DCCD] text-xs space-y-1">
                <div>{cancelModal.refundPreview.refundRateLabel}</div>
                <div className="text-sm font-bold text-[#1B4332]">
                  Số tiền cọc được hoàn: {formatVnd(cancelModal.refundPreview.refundAmount)}
                </div>
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Lý do hủy (tùy chọn)</label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="VD: Bận việc đột xuất..."
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
              />
            </div>
            <div className="flex gap-2">
              <button
                disabled={busyKey === 'cancel'}
                onClick={() => setCancelModal(null)}
                className="flex-1 py-2 rounded-xl border border-[#E6DCCD] text-sm disabled:opacity-40"
              >
                Giữ lại lịch
              </button>
              <button
                disabled={busyKey === 'cancel'}
                onClick={confirmCancel}
                className="flex-1 py-2 rounded-xl bg-rose-700 text-white text-sm font-semibold disabled:opacity-50"
              >
                {busyKey === 'cancel' ? 'Đang hủy...' : 'Xác nhận hủy'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule Modal */}
      {rescheduleModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button disabled={busyKey === 'reschedule'} onClick={() => setRescheduleModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Đổi giờ lịch {rescheduleModal.booking_code}</h3>
            <input
              type="date"
              min={getTodayDateStr()}
              value={rescheduleDate}
              onChange={(e) => changeRescheduleDate(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            {rescheduleSlots.length === 0 ? (
              <p className="text-xs text-rose-700 bg-rose-50 p-3 rounded-xl border border-rose-200 text-center">
                Ngày này không còn khung giờ trống phù hợp, vui lòng chọn ngày khác.
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                {rescheduleSlots.map((s) => (
                  <button
                    key={s.startMinute}
                    type="button"
                    onClick={() => setRescheduleMinute(s.startMinute)}
                    className={`py-2 rounded-lg text-xs font-semibold border ${
                      rescheduleMinute === s.startMinute
                        ? 'bg-[#1B4332] text-white border-[#1B4332]'
                        : 'bg-white border-[#E6DCCD]'
                    }`}
                  >
                    {s.startTime}
                  </button>
                ))}
              </div>
            )}
            <button
              disabled={rescheduleMinute === null || busyKey === 'reschedule'}
              onClick={submitReschedule}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {busyKey === 'reschedule' ? 'Đang đổi giờ...' : 'Xác nhận đổi khung giờ'}
            </button>
          </div>
        </div>
      )}

      {/* Review Modal */}
      {reviewModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={submitReview} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" disabled={busyKey === 'review'} onClick={() => setReviewModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Đánh giá dịch vụ</h3>
            <p className="text-xs text-[#4F5952]">{reviewModal.service_name} ({reviewModal.booking_code})</p>
            <div className="flex gap-2 justify-center py-2">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setReviewRating(star)}
                  className={`p-2 rounded-xl border ${reviewRating >= star ? 'bg-amber-50 border-amber-400' : 'bg-white border-stone-200'}`}
                >
                  <Star className={`w-6 h-6 ${reviewRating >= star ? 'fill-amber-400 text-amber-500' : 'text-stone-300'}`} />
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={reviewComment}
              onChange={(e) => setReviewComment(e.target.value)}
              placeholder="Chia sẻ trải nghiệm của bạn về KTV và chất lượng buổi làm..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button
              type="submit"
              disabled={busyKey === 'review'}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {busyKey === 'review' ? 'Đang gửi...' : 'Gửi đánh giá'}
            </button>
          </form>
        </div>
      )}

      {/* Complaint Modal */}
      {complaintModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={submitComplaint} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" disabled={busyKey === 'complaint'} onClick={() => setComplaintModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Tạo phiếu khiếu nại / bảo hành</h3>
            <p className="text-xs text-[#4F5952]">
              Gắn với lịch {complaintModal.booking_code}. Quản lý sẽ chỉ định một KTV khác kiểm tra trong 24–48h (BR-09).
            </p>
            <select
              value={complaintSeverity}
              onChange={(e) => setComplaintSeverity(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            >
              <option value="LOW">Mức độ nhẹ (cần tư vấn / chỉnh lại)</option>
              <option value="MEDIUM">Mức độ trung bình (chưa hài lòng kết quả)</option>
              <option value="HIGH">Mức độ cao (kích ứng da / cần xử lý gấp)</option>
            </select>
            <textarea
              required
              rows={3}
              value={complaintDesc}
              onChange={(e) => setComplaintDesc(e.target.value)}
              placeholder="Mô tả chi tiết tình trạng gặp phải sau buổi làm..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button
              type="submit"
              disabled={busyKey === 'complaint'}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {busyKey === 'complaint' ? 'Đang gửi phiếu...' : 'Gửi phiếu khiếu nại'}
            </button>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        description={confirmDialog?.description}
        confirmText={confirmDialog?.confirmText}
        tone={confirmDialog?.tone}
        loading={busyKey === 'dialog'}
        onConfirm={executeConfirmDialog}
        onClose={() => !busyKey && setConfirmDialog(null)}
      />
    </div>
  );
}
