import React, { useEffect, useState } from 'react';
import { ShieldCheck, Play, CheckCircle2, AlertTriangle, RefreshCw, FileText, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { COMPLAINT_STATUS_META, CONTRAINDICATIONS, SKIN_TYPES, labelFor, minutesToTime } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';

function parseJsonSafe(val, fallback) {
  if (val && typeof val === 'object') return val;
  try {
    return JSON.parse(val || '');
  } catch {
    return fallback;
  }
}

function getMatchedContraindications(contraindicationsRaw, decl) {
  const contras = Array.isArray(contraindicationsRaw)
    ? contraindicationsRaw
    : parseJsonSafe(contraindicationsRaw, []);
  if (!Array.isArray(contras) || contras.length === 0) return [];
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

export default function TechnicianPortalPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState('schedule');
  const [appointments, setAppointments] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [services, setServices] = useState([]);

  const [profileModal, setProfileModal] = useState(null);
  const [startModal, setStartModal] = useState(null);
  const [safetyConfirmed, setSafetyConfirmed] = useState(false);
  const [safetyNote, setSafetyNote] = useState('');
  const [swappedServiceId, setSwappedServiceId] = useState('');

  const [rejectModal, setRejectModal] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const [completeModal, setCompleteModal] = useState(null);
  const [sessionNotes, setSessionNotes] = useState('');

  const [inspectModal, setInspectModal] = useState(null);
  const [inspectNotes, setInspectNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  function loadAll({ noCache = false, showSpinner = false } = {}) {
    if (showSpinner) setLoading(true);
    Promise.all([
      apiFetch('/appointments', { noCache }).then((d) => setAppointments(d.appointments || [])),
      apiFetch('/complaints', { noCache }).then((d) => setComplaints(d.complaints || [])),
      apiFetch('/services').then((d) => setServices(d.services || []))
    ])
      .catch((err) => showToast(err.message || 'Không thể tải lịch KTV', 'error'))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadAll({ showSpinner: true });
    // U-03: Tự động đồng bộ mỗi 15 giây để khi Lễ tân Check-in, màn hình KTV tự hiện nút Bắt đầu không cần F5
    const id = setInterval(() => {
      apiFetch('/appointments', { noCache: true }).then((d) => setAppointments(d.appointments || [])).catch(() => {});
      apiFetch('/complaints', { noCache: true }).then((d) => setComplaints(d.complaints || [])).catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }, []);

  async function viewCustomerProfile(appt) {
    try {
      const data = await apiFetch(`/profiles/customer/${appt.customer_id}`);
      setProfileModal({ ...data, appointment: appt });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleStartSession(e) {
    e.preventDefault();
    if (!safetyConfirmed) {
      showToast('Vui lòng tích xác nhận đã kiểm tra an toàn cho khách trước khi bắt đầu!', 'error');
      return;
    }
    if (!safetyNote.trim()) {
      showToast('Vui lòng nhập ghi chú xác nhận tình trạng thực tế của khách!', 'error');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch(`/appointments/${startModal.id}/start`, {
        method: 'POST',
        body: JSON.stringify({
          safetyConfirmed,
          safetyNote: safetyNote.trim(),
          swappedServiceId: swappedServiceId || null
        })
      });
      showToast('Đã xác nhận an toàn & bắt đầu buổi làm!', 'success');
      setStartModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSafetyReject(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch(`/appointments/${rejectModal.id}/safety-reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason })
      });
      showToast('Đã từ chối dịch vụ không phù hợp & hoàn 100% cọc cho khách (BR-06)!', 'success');
      setRejectModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteSession(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch(`/appointments/${completeModal.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ sessionNotes })
      });
      showToast('Đã hoàn thành buổi làm & thông báo khách xác nhận!', 'success');
      setCompleteModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectComplaint(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch(`/complaints/${inspectModal.id}/inspect`, {
        method: 'PATCH',
        body: JSON.stringify({ inspectionNotes: inspectNotes })
      });
      showToast('Đã ghi nhận kết quả kiểm tra khiếu nại!', 'success');
      setInspectModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const startDecl = startModal ? parseJsonSafe(startModal.health_declaration_json, {}) : {};
  const swappedServiceObj = swappedServiceId
    ? services.find((s) => String(s.id) === String(swappedServiceId))
    : null;
  const activeStartContras = swappedServiceObj
    ? swappedServiceObj.contraindications
    : startModal?.service_contraindications;
  const startMatchedContra = startModal
    ? getMatchedContraindications(activeStartContras, startDecl)
    : [];

  const profileApptDecl = profileModal?.appointment
    ? parseJsonSafe(profileModal.appointment.health_declaration_json, {})
    : null;
  const profileApptContra = profileModal?.appointment
    ? getMatchedContraindications(profileModal.appointment.service_contraindications, profileApptDecl)
    : [];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332]">Cổng Kỹ thuật viên (KTV)</h1>
          <p className="text-xs sm:text-sm text-[#4F5952]">
            Xem lịch cá nhân và bản khai an toàn của từng lịch hẹn (NFR-02). Có quyền đổi hoặc từ chối dịch vụ nếu phát hiện chống chỉ định (BR-06).
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAll({ noCache: true, showSpinner: true })}
          className="px-3.5 py-2 rounded-xl border border-[#E6DCCD] text-[#1B4332] text-xs font-semibold hover:bg-[#F3ECE1] inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Làm mới
        </button>
      </div>

      <div className="flex gap-2 mb-6">
        <button
          onClick={() => setTab('schedule')}
          className={`px-4 py-2 rounded-xl text-sm font-medium ${tab === 'schedule' ? 'bg-[#1B4332] text-white' : 'bg-[#F3ECE1] text-[#1B4332]'}`}
        >
          Lịch làm việc của tôi ({appointments.length})
        </button>
        <button
          onClick={() => setTab('complaints')}
          className={`px-4 py-2 rounded-xl text-sm font-medium ${tab === 'complaints' ? 'bg-[#1B4332] text-white' : 'bg-[#F3ECE1] text-[#1B4332]'}`}
        >
          Kiểm tra khiếu nại được giao ({complaints.length})
        </button>
      </div>

      {tab === 'schedule' ? (
        <div className="space-y-3">
          {appointments.map((a) => {
            const decl = parseJsonSafe(a.health_declaration_json, {});
            const matchedContra = getMatchedContraindications(a.service_contraindications, decl);
            return (
              <div
                key={a.id}
                className={`lotus-card p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                  matchedContra.length > 0 ? 'border-rose-400 bg-rose-50/40 ring-1 ring-rose-200' : ''
                }`}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#A87E43]">{a.booking_code}</span>
                    <StatusBadge status={a.status} />
                    <span className="text-xs text-[#4F5952]">{a.appointment_date} • {minutesToTime(a.start_minute)}–{minutesToTime(a.end_minute)}</span>
                  </div>
                  <div className="font-bold text-lg text-[#1B4332]">{a.service_name}</div>
                  <div className="text-xs text-[#4F5952]">
                    Khách: <strong>{a.customer_name}</strong> • Phòng: <strong>{a.room_name}</strong>
                  </div>
                  {matchedContra.length > 0 && (
                    <div className="text-xs p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-rose-900 font-semibold flex items-start gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                      <span>
                        Cảnh báo chống chỉ định (BR-06): Bản khai của lịch này trùng chống chỉ định dịch vụ ({matchedContra.map(contraLabel).join(', ')}). Cần kiểm tra kỹ, đổi dịch vụ hoặc từ chối!
                      </span>
                    </div>
                  )}
                  {a.ktv_session_notes && (
                    <div className="text-xs text-[#2D6A4F] italic">Ghi chú buổi làm: {a.ktv_session_notes}</div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2 shrink-0">
                  {['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(a.status) && (
                    <button
                      onClick={() => viewCustomerProfile(a)}
                      className="px-3 py-1.5 rounded-lg border border-[#1B4332] text-[#1B4332] text-xs font-medium hover:bg-[#E6F0EA] inline-flex items-center gap-1"
                    >
                      <FileText className="w-3.5 h-3.5" /> Bản khai & Hồ sơ khách
                    </button>
                  )}

                  {a.status === 'CHECKED_IN' && (
                    <>
                      <button
                        onClick={() => {
                          setSafetyConfirmed(false);
                          setSafetyNote('');
                          setSwappedServiceId('');
                          setStartModal(a);
                        }}
                        className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <Play className="w-3.5 h-3.5" /> Xác nhận an toàn & Bắt đầu
                      </button>
                      <button
                        onClick={() => {
                          setRejectReason('');
                          setRejectModal(a);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 text-xs font-medium hover:bg-rose-50 inline-flex items-center gap-1"
                      >
                        <AlertTriangle className="w-3.5 h-3.5" /> Từ chối (BR-06)
                      </button>
                    </>
                  )}

                  {a.status === 'IN_PROGRESS' && (
                    <button
                      onClick={() => {
                        setSessionNotes('');
                        setCompleteModal(a);
                      }}
                      className="btn-gold px-4 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Kết thúc buổi làm
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-3">
          {complaints.length === 0 ? (
            <div className="lotus-card p-8 text-center text-sm text-[#4F5952]">
              Bạn chưa được giao kiểm tra phiếu khiếu nại nào.
            </div>
          ) : (
            complaints.map((c) => (
              <div key={c.id} className="lotus-card p-5 space-y-2">
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#A87E43]">{c.ticket_code}</span>
                    <span className={`text-xs px-2.5 py-0.5 rounded-full ${COMPLAINT_STATUS_META[c.status]?.bg}`}>
                      {COMPLAINT_STATUS_META[c.status]?.label}
                    </span>
                  </div>
                  <span className="text-xs text-[#4F5952]">Khách: {c.customer_name} ({c.customer_phone})</span>
                </div>
                <p className="text-sm text-[#1F2421]">{c.description}</p>
                {c.inspection_notes && (
                  <div className="text-xs text-[#1B4332] bg-[#E6F0EA] p-2.5 rounded-lg">
                    Ghi nhận kiểm tra của bạn: {c.inspection_notes}
                  </div>
                )}
                <button
                  onClick={() => {
                    setInspectNotes(c.inspection_notes || '');
                    setInspectModal(c);
                  }}
                  className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                >
                  Cập nhật kết quả kiểm tra
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Profile & Appointment Declaration Modal */}
      {profileModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-lg w-full p-6 border border-[#E6DCCD] relative max-h-[88vh] overflow-y-auto space-y-4">
            <button onClick={() => setProfileModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332] flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#2D6A4F]" /> An toàn khách: {profileModal.customer.full_name}
            </h3>

            {profileModal.appointment && (
              <div className="space-y-2">
                <h4 className="font-bold text-xs text-[#1B4332]">
                  Bản khai riêng của lịch hẹn {profileModal.appointment.booking_code} ({profileModal.appointment.service_name}):
                </h4>
                {profileApptContra.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-semibold flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                    <span>Trùng chống chỉ định dịch vụ: {profileApptContra.map(contraLabel).join(', ')}</span>
                  </div>
                )}
                <div className="bg-white p-4 rounded-xl border-2 border-[#2D6A4F]/40 text-xs space-y-1.5">
                  <div><strong>Loại da:</strong> {labelFor(SKIN_TYPES, profileApptDecl?.skinType || 'normal')}</div>
                  <div><strong>Dị ứng:</strong> {profileApptDecl?.allergies || 'Không'}</div>
                  <div>
                    <strong>Mang thai:</strong>{' '}
                    <span className={profileApptDecl?.isPregnant ? 'text-rose-700 font-bold' : ''}>
                      {profileApptDecl?.isPregnant ? 'CÓ (Lưu ý chống chỉ định!)' : 'Không'}
                    </span>
                  </div>
                  <div>
                    <strong>Tình trạng đặc biệt:</strong>{' '}
                    {Array.isArray(profileApptDecl?.specialConditions) && profileApptDecl.specialConditions.length > 0
                      ? profileApptDecl.specialConditions.map(contraLabel).join(', ')
                      : 'Không'}
                  </div>
                  <div><strong>Thuốc đang dùng:</strong> {profileApptDecl?.medications || 'Không'}</div>
                  <div><strong>Ghi chú của lịch này:</strong> {profileApptDecl?.healthNotes || 'Không'}</div>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <h4 className="font-bold text-xs text-[#4F5952]">Hồ sơ sức khỏe cập nhật gần nhất (tham khảo thêm):</h4>
              {profileModal.profile ? (
                <div className="bg-white/80 p-3.5 rounded-xl border border-[#E6DCCD] text-xs space-y-1 text-[#4F5952]">
                  <div><strong>Loại da:</strong> {labelFor(SKIN_TYPES, profileModal.profile.skin_type)}</div>
                  <div><strong>Dị ứng:</strong> {profileModal.profile.allergies || 'Không'}</div>
                  <div><strong>Mang thai:</strong> {profileModal.profile.is_pregnant ? 'CÓ' : 'Không'}</div>
                  <div><strong>Thuốc đang dùng:</strong> {profileModal.profile.medications || 'Không'}</div>
                  <div><strong>Ghi chú:</strong> {profileModal.profile.health_notes || 'Không'}</div>
                </div>
              ) : (
                <p className="text-xs text-stone-500">Chưa có hồ sơ cập nhật chung.</p>
              )}
            </div>

            <div>
              <h4 className="font-bold text-xs text-[#1B4332] mb-1.5">Lịch sử thực hiện gần đây:</h4>
              <div className="space-y-1.5">
                {profileModal.recentAppointments.map((ra) => (
                  <div key={ra.id} className="bg-white p-2.5 rounded-lg border border-[#E6DCCD] text-xs">
                    <div className="font-semibold">{ra.appointment_date} • {ra.service_name} ({ra.booking_code})</div>
                    {ra.ktv_session_notes && <div className="text-[#4F5952]">Ghi chú KTV: {ra.ktv_session_notes}</div>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Start Session Modal */}
      {startModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleStartSession} className="bg-[#FAF6F0] rounded-2xl max-w-lg w-full p-6 border border-[#E6DCCD] relative max-h-[90vh] overflow-y-auto space-y-4">
            <button type="button" onClick={() => setStartModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Xác nhận an toàn & Bắt đầu</h3>
            <p className="text-xs text-[#4F5952]">
              Khách: <strong>{startModal.customer_name}</strong> • Dịch vụ: <strong>{startModal.service_name}</strong> ({startModal.booking_code})
            </p>

            {/* Bản khai của chính lịch hẹn này */}
            <div className="bg-white p-3.5 rounded-xl border border-[#E6DCCD] text-xs space-y-1">
              <div className="font-bold text-[#1B4332] mb-1">Bản khai sức khỏe của lịch hẹn này:</div>
              <div><strong>Loại da:</strong> {labelFor(SKIN_TYPES, startDecl?.skinType || 'normal')}</div>
              <div>
                <strong>Mang thai:</strong>{' '}
                <span className={startDecl?.isPregnant ? 'text-rose-700 font-bold' : ''}>
                  {startDecl?.isPregnant ? 'CÓ' : 'Không'}
                </span>
              </div>
              <div>
                <strong>Tình trạng đặc biệt:</strong>{' '}
                {Array.isArray(startDecl?.specialConditions) && startDecl.specialConditions.length > 0
                  ? startDecl.specialConditions.map(contraLabel).join(', ')
                  : 'Không'}
              </div>
              <div><strong>Dị ứng:</strong> {startDecl?.allergies || 'Không'}</div>
              <div><strong>Thuốc đang dùng:</strong> {startDecl?.medications || 'Không'}</div>
              <div><strong>Ghi chú:</strong> {startDecl?.healthNotes || 'Không'}</div>
            </div>

            {startMatchedContra.length > 0 && (
              <div className="p-3.5 rounded-xl bg-rose-50 border-2 border-rose-400 text-rose-900 text-xs flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">CẢNH BÁO ĐỎ — TRÙNG CHỐNG CHỈ ĐỊNH (BR-06)</div>
                  <p className="mt-0.5">
                    Dịch vụ đang chọn chống chỉ định với: <strong>{startMatchedContra.map(contraLabel).join(', ')}</strong>. Hãy đổi sang dịch vụ an toàn hơn bên dưới hoặc đóng hộp thoại này để bấm <strong>Từ chối (BR-06)</strong>.
                  </p>
                </div>
              </div>
            )}

            {startModal.appointment_type === 'STANDARD' && (
              <div>
                <label className="block text-xs font-semibold text-[#4F5952] mb-1 flex items-center gap-1">
                  <RefreshCw className="w-3.5 h-3.5" /> Đổi sang dịch vụ phù hợp hơn nếu phát hiện chống chỉ định (BR-06):
                </label>
                <select
                  value={swappedServiceId}
                  onChange={(e) => setSwappedServiceId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-[#E6DCCD] bg-white"
                >
                  <option value="">Giữ nguyên dịch vụ khách đã đặt</option>
                  {services.filter((s) => s.id !== startModal.service_id).map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.price.toLocaleString('vi-VN')}đ)</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">
                Ghi chú kiểm tra trực tiếp của KTV <span className="text-rose-600">*</span>
              </label>
              <textarea
                rows={2}
                required
                value={safetyNote}
                onChange={(e) => setSafetyNote(e.target.value)}
                placeholder="Nhập kết quả kiểm tra da/sức khỏe trực tiếp trước buổi làm (VD: Đã soi da, không kích ứng, đủ điều kiện)..."
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
              />
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#E6F0EA]/70 border border-[#2D6A4F]/40 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={safetyConfirmed}
                onChange={(e) => setSafetyConfirmed(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[#1B4332]"
              />
              <span>
                Tôi đã đối chiếu <strong>bản khai của lịch hẹn này</strong>, kiểm tra trực tiếp tình trạng của khách và xác nhận đủ điều kiện an toàn để thực hiện.
              </span>
            </label>

            <button
              type="submit"
              disabled={busy || !safetyConfirmed || !safetyNote.trim() || startMatchedContra.length > 0}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {busy ? 'Đang xử lý...' : 'Xác nhận đủ điều kiện & Bắt đầu làm'}
            </button>
          </form>
        </div>
      )}

      {/* Safety Reject Modal */}
      {rejectModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleSafetyReject} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" onClick={() => setRejectModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-rose-800">Từ chối dịch vụ vì an toàn (BR-06)</h3>
            <p className="text-xs text-[#4F5952]">
              Không tính là lỗi của khách hàng: tiền cọc (nếu có) sẽ được hoàn 100%.
            </p>
            <textarea
              required
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Ghi rõ lý do chống chỉ định (VD: khách đang dùng Retinol nồng độ cao / da kích ứng cấp)..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-rose-700 text-white text-sm font-semibold disabled:opacity-50"
            >
              {busy ? 'Đang từ chối...' : 'Xác nhận từ chối & Hoàn 100% cọc'}
            </button>
          </form>
        </div>
      )}

      {/* Complete Modal */}
      {completeModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleCompleteSession} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" onClick={() => setCompleteModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Hoàn thành buổi làm</h3>
            <textarea
              rows={3}
              value={sessionNotes}
              onChange={(e) => setSessionNotes(e.target.value)}
              placeholder="Ghi chú sau buổi làm & dặn dò chăm sóc tại nhà..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button type="submit" disabled={busy} className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50">
              {busy ? 'Đang lưu...' : 'Xác nhận Hoàn thành'}
            </button>
          </form>
        </div>
      )}

      {/* Inspect Complaint Modal */}
      {inspectModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleInspectComplaint} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" onClick={() => setInspectModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Ghi nhận kiểm tra {inspectModal.ticket_code}</h3>
            <textarea
              required
              rows={3}
              value={inspectNotes}
              onChange={(e) => setInspectNotes(e.target.value)}
              placeholder="Mô tả hiện trạng thực tế khi kiểm tra và đề xuất hướng khắc phục..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button type="submit" disabled={busy} className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50">
              {busy ? 'Đang lưu...' : 'Lưu kết quả kiểm tra'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}