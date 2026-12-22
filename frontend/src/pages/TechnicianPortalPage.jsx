import React, { useEffect, useState } from 'react';
import { ShieldCheck, Play, CheckCircle2, AlertTriangle, RefreshCw, FileText, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { COMPLAINT_STATUS_META, SKIN_TYPES, labelFor, minutesToTime } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';

export default function TechnicianPortalPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState('schedule');
  const [appointments, setAppointments] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [services, setServices] = useState([]);

  const [profileModal, setProfileModal] = useState(null);
  const [startModal, setStartModal] = useState(null);
  const [safetyNote, setSafetyNote] = useState('');
  const [swappedServiceId, setSwappedServiceId] = useState('');

  const [rejectModal, setRejectModal] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const [completeModal, setCompleteModal] = useState(null);
  const [sessionNotes, setSessionNotes] = useState('');

  const [inspectModal, setInspectModal] = useState(null);
  const [inspectNotes, setInspectNotes] = useState('');

  function loadAll() {
    apiFetch('/appointments').then((d) => setAppointments(d.appointments || [])).catch(() => {});
    apiFetch('/complaints').then((d) => setComplaints(d.complaints || [])).catch(() => {});
    apiFetch('/services').then((d) => setServices(d.services || [])).catch(() => {});
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function viewCustomerProfile(customerId) {
    try {
      const data = await apiFetch(`/profiles/customer/${customerId}`);
      setProfileModal(data);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleStartSession(e) {
    e.preventDefault();
    try {
      await apiFetch(`/appointments/${startModal.id}/start`, {
        method: 'POST',
        body: JSON.stringify({
          safetyConfirmed: true,
          safetyNote,
          swappedServiceId: swappedServiceId || null
        })
      });
      showToast('Đã xác nhận an toàn & bắt đầu buổi làm!', 'success');
      setStartModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleSafetyReject(e) {
    e.preventDefault();
    try {
      await apiFetch(`/appointments/${rejectModal.id}/safety-reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason })
      });
      showToast('Đã từ chối dịch vụ không phù hợp & hoàn 100% cọc cho khách (BR-06)!', 'success');
      setRejectModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleCompleteSession(e) {
    e.preventDefault();
    try {
      await apiFetch(`/appointments/${completeModal.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ sessionNotes })
      });
      showToast('Đã hoàn thành buổi làm & thông báo khách xác nhận!', 'success');
      setCompleteModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleInspectComplaint(e) {
    e.preventDefault();
    try {
      await apiFetch(`/complaints/${inspectModal.id}/inspect`, {
        method: 'PATCH',
        body: JSON.stringify({ inspectionNotes: inspectNotes })
      });
      showToast('Đã ghi nhận kết quả kiểm tra khiếu nại!', 'success');
      setInspectModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-6">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332]">Cổng Kỹ thuật viên (KTV)</h1>
        <p className="text-xs sm:text-sm text-[#4F5952]">
          Xem lịch cá nhân và hồ sơ an toàn của khách có lịch với mình (NFR-02). Có quyền đổi hoặc từ chối dịch vụ nếu phát hiện chống chỉ định (BR-06).
        </p>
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
          {appointments.map((a) => (
            <div key={a.id} className="lotus-card p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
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
                {a.ktv_session_notes && (
                  <div className="text-xs text-[#2D6A4F] italic">Ghi chú buổi làm: {a.ktv_session_notes}</div>
                )}
              </div>

              <div className="flex flex-wrap gap-2 shrink-0">
                {['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CUSTOMER_CONFIRMED', 'PAID'].includes(a.status) && (
                  <button
                    onClick={() => viewCustomerProfile(a.customer_id)}
                    className="px-3 py-1.5 rounded-lg border border-[#1B4332] text-[#1B4332] text-xs font-medium hover:bg-[#E6F0EA] inline-flex items-center gap-1"
                  >
                    <FileText className="w-3.5 h-3.5" /> Hồ sơ an toàn khách
                  </button>
                )}

                {a.status === 'CHECKED_IN' && (
                  <>
                    <button
                      onClick={() => {
                        setSafetyNote('Đã đối chiếu tình trạng da và chống chỉ định, đủ điều kiện thực hiện.');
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
          ))}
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

      {/* Profile Modal */}
      {profileModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-[#FAF6F0] rounded-2xl max-w-lg w-full p-6 border border-[#E6DCCD] relative max-h-[88vh] overflow-y-auto space-y-3">
            <button onClick={() => setProfileModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332] flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#2D6A4F]" /> Hồ sơ khách: {profileModal.customer.full_name}
            </h3>
            {profileModal.profile ? (
              <div className="bg-white p-4 rounded-xl border border-[#E6DCCD] text-xs space-y-1.5">
                <div><strong>Loại da:</strong> {labelFor(SKIN_TYPES, profileModal.profile.skin_type)}</div>
                <div><strong>Dị ứng:</strong> {profileModal.profile.allergies || 'Không'}</div>
                <div><strong>Mang thai:</strong> {profileModal.profile.is_pregnant ? 'CÓ (Lưu ý chống chỉ định!)' : 'Không'}</div>
                <div><strong>Thuốc đang dùng:</strong> {profileModal.profile.medications || 'Không'}</div>
                <div><strong>Ghi chú:</strong> {profileModal.profile.health_notes || 'Không'}</div>
              </div>
            ) : (
              <p className="text-xs text-stone-500">Chưa có hồ sơ khai báo.</p>
            )}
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
          <form onSubmit={handleStartSession} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" onClick={() => setStartModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-xl font-bold text-[#1B4332]">Xác nhận an toàn & Bắt đầu</h3>
            <p className="text-xs text-[#4F5952]">
              Khách: <strong>{startModal.customer_name}</strong> • Dịch vụ: <strong>{startModal.service_name}</strong>
            </p>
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
              <label className="block text-xs font-semibold text-[#4F5952] mb-1">Ghi chú xác nhận tình trạng khách</label>
              <textarea
                rows={2}
                required
                value={safetyNote}
                onChange={(e) => setSafetyNote(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
              />
            </div>
            <button type="submit" className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold">
              Xác nhận đủ điều kiện & Bắt đầu làm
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
            <button type="submit" className="w-full py-2.5 rounded-xl bg-rose-700 text-white text-sm font-semibold">
              Xác nhận từ chối & Hoàn 100% cọc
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
            <button type="submit" className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold">
              Xác nhận Hoàn thành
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
            <button type="submit" className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold">
              Lưu kết quả kiểm tra
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
