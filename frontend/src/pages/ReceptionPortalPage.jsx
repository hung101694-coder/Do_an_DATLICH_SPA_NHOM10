import React, { useEffect, useState } from 'react';
import { BellRing, CheckCircle, DollarSign, Search, UserCheck, UserX, XCircle, Package, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { formatVnd, minutesToTime } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import ConfirmModal from '../components/ConfirmModal.jsx';

export default function ReceptionPortalPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState('appointments');
  const [appointments, setAppointments] = useState([]);
  const [enrollments, setEnrollments] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);

  function loadData({ noCache = false, showSpinner = false } = {}) {
    if (showSpinner) setLoading(true);
    const qs = new URLSearchParams();
    if (statusFilter !== 'ALL') qs.set('status', statusFilter);
    if (search.trim()) qs.set('search', search.trim());
    Promise.all([
      apiFetch(`/appointments?${qs.toString()}`, { noCache }).then((d) => setAppointments(d.appointments || [])),
      apiFetch('/packages/enrollments', { noCache }).then((d) => setEnrollments(d.enrollments || []))
    ])
      .catch((err) => showToast(err.message || 'Không thể tải dữ liệu Cổng Lễ tân', 'error'))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadData({ noCache: true, showSpinner: true });
  }, [statusFilter]);

  useEffect(() => {
    if (tab !== 'appointments') return;
    const id = setInterval(() => {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      apiFetch(`/appointments?${qs.toString()}`, { noCache: true })
        .then((d) => setAppointments(d.appointments || []))
        .catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }, [tab, statusFilter, search]);

  async function runDirectAction(actionKey, id, endpoint, body = {}, msg) {
    if (busyKey) return;
    setBusyKey(actionKey);
    try {
      await apiFetch(`/appointments/${id}/${endpoint}`, {
        method: 'POST',
        body: JSON.stringify(body)
      });
      showToast(msg, 'success');
      loadData({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmSubmit(inputVal) {
    if (!confirmDialog || busyKey) return;
    setBusyKey('dialog');
    try {
      await confirmDialog.onRun(inputVal);
      setConfirmDialog(null);
      loadData({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  function askConfirmDeposit(a, isExpiredRevive = false) {
    setConfirmDialog({
      title: isExpiredRevive
        ? `Khôi phục lịch hết hạn & Xác nhận cọc ${a.booking_code}`
        : `Xác nhận đã nhận tiền cọc ${a.booking_code}`,
      description: `Khách: ${a.customer_name} (${a.customer_phone})\nSố tiền cần đối chiếu sao kê: ${formatVnd(a.deposit_required)} (nội dung CK: COC ${a.booking_code}).\nChỉ xác nhận khi tiền đã thực sự vào tài khoản của Spa.`,
      confirmText: `Xác nhận ${formatVnd(a.deposit_required)}`,
      tone: 'gold',
      onRun: async () => {
        await apiFetch(`/appointments/${a.id}/confirm-deposit`, {
          method: 'POST',
          body: JSON.stringify({
            method: 'VIETQR',
            note: isExpiredRevive
              ? 'Xác nhận cọc đến muộn sau khi lịch hết hạn giữ chỗ'
              : 'Lễ tân đối chiếu chuyển khoản thành công'
          })
        });
        showToast(
          isExpiredRevive
            ? `Đã khôi phục và xác nhận cọc cho ${a.booking_code}`
            : `Đã xác nhận cọc cho ${a.booking_code}`,
          'success'
        );
      }
    });
  }

  function askMarkNoShow(a) {
    setConfirmDialog({
      title: `Đánh dấu Không đến (No-show) — ${a.booking_code}`,
      description: `Khách: ${a.customer_name} (${a.service_name} lúc ${minutesToTime(a.start_minute)} ngày ${a.appointment_date}).\nLưu ý: Theo quy tắc BR-03, lịch sẽ đóng ở trạng thái Không đến và không hoàn cọc (${formatVnd(a.deposit_paid)}).`,
      confirmText: 'Xác nhận Không đến',
      tone: 'danger',
      onRun: async () => {
        await apiFetch(`/appointments/${a.id}/no-show`, { method: 'POST', body: '{}' });
        showToast(`Đã đánh dấu Không đến cho ${a.booking_code}`, 'success');
      }
    });
  }

  function askCollectRemaining(a) {
    setConfirmDialog({
      title: `Thu phần thanh toán còn lại — ${a.booking_code}`,
      description: `Khách: ${a.customer_name} • Dịch vụ: ${a.service_name}\nSố tiền thu tại quầy: ${formatVnd(a.remaining_amount)}.`,
      confirmText: `Xác nhận đã thu ${formatVnd(a.remaining_amount)}`,
      tone: 'primary',
      onRun: async () => {
        await apiFetch(`/appointments/${a.id}/collect-payment`, {
          method: 'POST',
          body: JSON.stringify({ method: 'CASH' })
        });
        showToast(`Đã thu đủ ${formatVnd(a.remaining_amount)} cho ${a.booking_code}`, 'success');
      }
    });
  }

  function askCancelAppointment(a, isReported) {
    setConfirmDialog({
      title: `Hủy lịch hẹn ${a.booking_code}`,
      description: `Khách: ${a.customer_name} (${a.service_name}). Hệ thống sẽ tự tính mức hoàn cọc theo đúng mốc giờ BR-03.`,
      confirmText: 'Xác nhận hủy lịch',
      tone: 'danger',
      inputLabel: 'Lý do hủy lịch',
      inputPlaceholder: 'Nhập lý do hủy...',
      inputRequired: true,
      defaultValue: isReported
        ? 'Lễ tân đối chiếu sao kê chưa nhận được chuyển khoản cọc'
        : 'Lễ tân hủy theo yêu cầu khách',
      onRun: async (reason) => {
        await apiFetch(`/appointments/${a.id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: reason.trim() })
        });
        showToast(`Đã hủy lịch ${a.booking_code}`, 'success');
      }
    });
  }

  function askConfirmInstallment(cp, inst) {
    setConfirmDialog({
      title: `Xác nhận thu Đợt ${inst.installment_no} — Gói ${cp.package_code}`,
      description: `Khách: ${cp.customer_name} (${cp.package_name})\nSố tiền Đợt ${inst.installment_no} (${inst.percent}%): ${formatVnd(inst.amount)}.`,
      confirmText: `Đã thu ${formatVnd(inst.amount)}`,
      tone: 'gold',
      onRun: async () => {
        await apiFetch(`/packages/installments/${inst.id}/confirm`, {
          method: 'POST',
          body: JSON.stringify({ method: 'VIETQR' })
        });
        showToast(`Đã xác nhận thu Đợt ${inst.installment_no} gói ${cp.package_code}!`, 'success');
      }
    });
  }

  function askTerminatePackage(cp) {
    setConfirmDialog({
      title: `Dừng gói liệu trình ${cp.package_code}`,
      description:
        `Khách: ${cp.customer_name} (${cp.package_name})\n` +
        `• Toàn bộ lịch hẹn sắp tới chưa thực hiện của gói sẽ bị HỦY tự động.\n` +
        `• Các đợt đóng còn chờ sẽ chuyển sang ĐÃ HỦY.\n` +
        `• Chỉ tính các buổi thực sự đã làm theo giá lẻ, khoản hoàn/bù sẽ ghi vào bảng Thanh toán.`,
      confirmText: 'Xác nhận dừng & Tất toán gói',
      tone: 'danger',
      onRun: async () => {
        const res = await apiFetch(`/packages/enrollments/${cp.id}/terminate`, { method: 'POST' });
        const s = res.settlement;
        showToast(
          `Đã tất toán gói ${s.packageCode}: Đã dùng ${s.usedSessions} buổi (${formatVnd(s.usedRetailValue)}), hủy ${s.cancelledAppointmentsCount || 0} lịch chưa làm. ${
            s.refundToCustomer > 0
              ? `Đã ghi hoàn khách ${formatVnd(s.refundToCustomer)}`
              : s.extraDueFromCustomer > 0
                ? `Đã ghi thu bù ${formatVnd(s.extraDueFromCustomer)}`
                : 'Đã cân bằng'
          }`,
          'info'
        );
      }
    });
  }

  async function triggerReminderSweep() {
    if (busyKey) return;
    setBusyKey('sweep');
    try {
      const res = await apiFetch('/notifications/sweep-reminders', { method: 'POST' });
      showToast(`Đã quét ${res.checked} lịch hẹn xác nhận, gửi ${res.sentCount} thông báo nhắc lịch 24h/2h.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  const reportedCount = appointments.filter((a) => a.status === 'HOLD' && a.deposit_reported_at).length;
  const sortedAppointments = [...appointments].sort((x, y) => {
    const xReported = x.status === 'HOLD' && x.deposit_reported_at ? 1 : 0;
    const yReported = y.status === 'HOLD' && y.deposit_reported_at ? 1 : 0;
    return yReported - xReported;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332]">Cổng Lễ tân — Tiếp đón & Thu ngân</h1>
          <p className="text-xs sm:text-sm text-[#4F5952]">
            Đối chiếu cọc QR theo mã, Check-in khách, thu phần còn lại và quản lý đợt đóng gói liệu trình (không xem doanh thu tổng hợp theo FR-13).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => loadData({ noCache: true, showSpinner: true })}
            className="px-3.5 py-2 rounded-xl border border-[#E6DCCD] text-[#1B4332] text-xs font-semibold hover:bg-[#F3ECE1] inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Làm mới
          </button>
          <button
            disabled={busyKey === 'sweep'}
            onClick={triggerReminderSweep}
            className="px-4 py-2 rounded-xl border border-[#1B4332] text-[#1B4332] text-xs font-semibold hover:bg-[#E6F0EA] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <BellRing className="w-4 h-4" /> Quét nhắc lịch 24h & 2h
          </button>
        </div>
      </div>

      <div className="flex gap-2 mb-6">
        <button
          onClick={() => setTab('appointments')}
          className={`px-4 py-2 rounded-xl text-sm font-medium ${tab === 'appointments' ? 'bg-[#1B4332] text-white' : 'bg-[#F3ECE1] text-[#1B4332]'}`}
        >
          Quản lý Lịch hẹn ({appointments.length})
        </button>
        <button
          onClick={() => setTab('packages')}
          className={`px-4 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-1.5 ${tab === 'packages' ? 'bg-[#1B4332] text-white' : 'bg-[#F3ECE1] text-[#1B4332]'}`}
        >
          <Package className="w-4 h-4" /> Gói liệu trình & Đợt đóng ({enrollments.length})
        </button>
      </div>

      {tab === 'appointments' ? (
        <>
          <div className="lotus-card p-4 mb-5 flex flex-wrap gap-3 items-center">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-3" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadData({ noCache: true, showSpinner: true })}
                placeholder="Tìm mã lịch (SV-...), tên khách, SĐT..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="HOLD">Giữ chỗ / Chờ đối chiếu cọc</option>
              <option value="EXPIRED">Hết hạn giữ chỗ (có thể cọc đến muộn)</option>
              <option value="CONFIRMED">Đã xác nhận (chờ check-in)</option>
              <option value="CHECKED_IN">Đã check-in</option>
              <option value="IN_PROGRESS">Đang thực hiện</option>
              <option value="COMPLETED">Hoàn thành</option>
              <option value="CUSTOMER_CONFIRMED">Khách đã xác nhận (chờ thu tiền)</option>
              <option value="PAID">Đã thanh toán</option>
              <option value="CANCELLED">Đã hủy</option>
              <option value="NO_SHOW">Không đến</option>
            </select>
            <button
              onClick={() => loadData({ noCache: true, showSpinner: true })}
              className="btn-primary px-4 py-2 rounded-xl text-sm font-medium"
            >
              Tìm kiếm
            </button>
          </div>

          {reportedCount > 0 && (
            <div className="mb-4 p-3.5 rounded-xl bg-sky-50 border border-sky-300 text-sky-900 text-xs sm:text-sm flex items-center gap-2 font-medium">
              <BellRing className="w-4 h-4 text-sky-700 shrink-0" />
              <span>
                Có <strong>{reportedCount}</strong> lịch hẹn khách đã báo chuyển khoản đang chờ đối chiếu sao kê và xác nhận cọc.
              </span>
            </div>
          )}

          {loading ? (
            <div className="lotus-card p-10 text-center text-sm text-[#4F5952]">Đang tải danh sách lịch hẹn...</div>
          ) : sortedAppointments.length === 0 ? (
            <div className="lotus-card p-10 text-center text-sm text-[#4F5952]">Không có lịch hẹn nào khớp bộ lọc.</div>
          ) : (
            <div className="space-y-3">
              {sortedAppointments.map((a) => {
                const isReported = a.status === 'HOLD' && Boolean(a.deposit_reported_at);
                const rowBusy = busyKey === `checkin-${a.id}`;
                return (
                  <div
                    key={a.id}
                    className={`lotus-card p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                      isReported ? 'border-sky-400 bg-sky-50/40 ring-1 ring-sky-200' : ''
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#A87E43]">{a.booking_code}</span>
                        {isReported ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-300">
                            <CheckCircle className="w-3.5 h-3.5" /> Đã báo CK — Chờ đối chiếu
                          </span>
                        ) : (
                          <StatusBadge status={a.status} />
                        )}
                        <span className="text-xs text-[#4F5952]">{a.appointment_date} • {minutesToTime(a.start_minute)}–{minutesToTime(a.end_minute)}</span>
                      </div>
                      <div className="font-bold text-[#1B4332]">
                        {a.customer_name} ({a.customer_phone}) — <span className="font-medium">{a.service_name}</span>
                      </div>
                      <div className="text-xs text-[#4F5952] flex flex-wrap gap-x-4">
                        <span>KTV: <strong>{a.technician_name || 'Đang phân công'}</strong></span>
                        <span>Phòng: <strong>{a.room_name}</strong></span>
                        <span>Tổng: <strong>{formatVnd(a.total_amount)}</strong></span>
                        <span>Đã cọc: <strong>{formatVnd(a.deposit_paid)}</strong></span>
                        <span>Còn lại: <strong className="text-amber-700">{formatVnd(a.remaining_amount)}</strong></span>
                      </div>
                      {isReported && (
                        <div className="text-xs text-sky-900 bg-sky-100/70 border border-sky-200 rounded-lg px-2.5 py-1.5 inline-block">
                          Khách báo chuyển khoản lúc <strong>{a.deposit_reported_at}</strong> • Nội dung CK cần dò: <strong className="font-mono">COC {a.booking_code}</strong> (đã gia hạn giữ chỗ 30 phút để đối chiếu)
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2 shrink-0">
                      {a.status === 'EXPIRED' && a.deposit_required > 0 && (
                        <button
                          disabled={Boolean(busyKey)}
                          onClick={() => askConfirmDeposit(a, true)}
                          className="btn-gold px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle className="w-3.5 h-3.5" /> Cọc đến muộn — Khôi phục ({formatVnd(a.deposit_required)})
                        </button>
                      )}
                      {a.status === 'HOLD' && (
                        <button
                          disabled={Boolean(busyKey)}
                          onClick={() => askConfirmDeposit(a, false)}
                          className="btn-gold px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle className="w-3.5 h-3.5" /> Xác nhận đã nhận cọc ({formatVnd(a.deposit_required)})
                        </button>
                      )}
                      {a.status === 'CONFIRMED' && (
                        <>
                          <button
                            disabled={Boolean(busyKey)}
                            onClick={() =>
                              runDirectAction(`checkin-${a.id}`, a.id, 'check-in', {}, `Đã check-in khách ${a.customer_name}`)
                            }
                            className="btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <UserCheck className="w-3.5 h-3.5" /> {rowBusy ? 'Đang check-in...' : 'Check-in'}
                          </button>
                          <button
                            disabled={Boolean(busyKey)}
                            onClick={() => askMarkNoShow(a)}
                            className="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-800 text-xs font-medium hover:bg-rose-50 inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <UserX className="w-3.5 h-3.5" /> Không đến
                          </button>
                        </>
                      )}
                      {['COMPLETED', 'CUSTOMER_CONFIRMED'].includes(a.status) && a.remaining_amount > 0 && (
                        <button
                          disabled={Boolean(busyKey)}
                          onClick={() => askCollectRemaining(a)}
                          className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <DollarSign className="w-3.5 h-3.5" /> Thu phần còn lại ({formatVnd(a.remaining_amount)})
                        </button>
                      )}
                      {['HOLD', 'CONFIRMED'].includes(a.status) && (
                        <button
                          disabled={Boolean(busyKey)}
                          onClick={() => askCancelAppointment(a, isReported)}
                          className="px-2.5 py-1.5 rounded-lg border border-stone-300 text-stone-700 text-xs hover:bg-stone-100 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" /> {isReported ? 'Chưa nhận tiền / Hủy' : 'Hủy'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {enrollments.map((cp) => {
            const isGiftPkg = cp.total_price <= 0 || String(cp.package_code || '').startsWith('GIFT-');
            return (
              <div key={cp.id} className="lotus-card p-5 space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <span className="font-mono text-xs font-bold text-[#A87E43]">{cp.package_code}</span>
                    <h3 className="font-bold text-[#1B4332]">{cp.package_name}</h3>
                    <div className="text-xs text-[#4F5952]">
                      Khách: <strong>{cp.customer_name}</strong> ({cp.customer_phone}) • Còn {cp.remaining_sessions}/{cp.total_sessions} buổi
                    </div>
                  </div>
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#E6F0EA] text-[#1B4332] font-semibold">
                    {cp.status}
                  </span>
                </div>

                <div className="space-y-2 bg-[#FAF6F0] p-3 rounded-xl border border-[#E6DCCD] text-xs">
                  {cp.installments.map((inst) => (
                    <div key={inst.id} className="flex items-center justify-between gap-2">
                      <span>
                        Đợt {inst.installment_no} ({inst.percent}% • trước buổi {inst.due_before_session}):{' '}
                        <strong>{formatVnd(inst.amount)}</strong>
                      </span>
                      {inst.status === 'PAID' ? (
                        <span className="text-emerald-700 font-semibold">Đã thu</span>
                      ) : inst.status === 'CANCELLED' ? (
                        <span className="text-stone-500 line-through">Đã hủy (dừng gói)</span>
                      ) : cp.status === 'ACTIVE' ? (
                        <button
                          disabled={Boolean(busyKey)}
                          onClick={() => askConfirmInstallment(cp, inst)}
                          className="btn-gold px-2.5 py-1 rounded-lg text-[11px] font-semibold disabled:opacity-50"
                        >
                          Xác nhận thu
                        </button>
                      ) : (
                        <span className="text-stone-400">Chưa thu</span>
                      )}
                    </div>
                  ))}
                </div>

                {/* B-03: Ẩn thao tác dừng gói tính tiền trên gói buổi tặng bảo hành 0đ (GIFT-...) */}
                {cp.status === 'ACTIVE' && !isGiftPkg && (
                  <button
                    disabled={Boolean(busyKey)}
                    onClick={() => askTerminatePackage(cp)}
                    className="text-xs text-rose-700 underline hover:text-rose-900 disabled:opacity-50"
                  >
                    Dừng gói giữa chừng & Tính hoàn/bù theo giá lẻ (Bảng 1.4)
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        description={confirmDialog?.description}
        confirmText={confirmDialog?.confirmText}
        tone={confirmDialog?.tone}
        inputLabel={confirmDialog?.inputLabel}
        inputPlaceholder={confirmDialog?.inputPlaceholder}
        inputRequired={confirmDialog?.inputRequired}
        defaultValue={confirmDialog?.defaultValue}
        loading={busyKey === 'dialog'}
        onConfirm={handleConfirmSubmit}
        onClose={() => !busyKey && setConfirmDialog(null)}
      />
    </div>
  );
}
