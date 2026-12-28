import React, { useEffect, useState } from 'react';
import { BarChart3, Settings, Users, Sparkles, MessageSquare, ShieldAlert, ClipboardList, Plus, EyeOff, Eye, Send, RefreshCw, X } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { apiFetch } from '../lib/api.js';
import { COMPLAINT_STATUS_META, CONTRAINDICATIONS, GOALS, RESOLUTION_LABELS, ROLE_META, SKIN_TYPES, formatVnd, getDateOffsetStr, getTodayDateStr } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import ConfirmModal from '../components/ConfirmModal.jsx';

export default function AdminPortalPage() {
  const { user: currentUser } = useAuth();
  const { showToast } = useToast();
  const [tab, setTab] = useState('dashboard');

  const [dashboard, setDashboard] = useState(null);
  const [revenueRange, setRevenueRange] = useState('14d');
  const [services, setServices] = useState([]);
  const [settings, setSettings] = useState(null);
  const [users, setUsers] = useState([]);
  const [technicians, setTechnicians] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  const [serviceModal, setServiceModal] = useState(null);
  const [hideModal, setHideModal] = useState(null);
  const [hideReason, setHideReason] = useState('');
  const [warrantyModal, setWarrantyModal] = useState(null);
  const [warrantyDate, setWarrantyDate] = useState(getDateOffsetStr(1));
  const [warrantyMinute, setWarrantyMinute] = useState(null);
  const [warrantySlots, setWarrantySlots] = useState([]);
  const [loadingWarrantySlots, setLoadingWarrantySlots] = useState(false);
  const [newUser, setNewUser] = useState({ full_name: '', email: '', phone: '', role: 'TECHNICIAN', specialty: '' });
  const [busyKey, setBusyKey] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);

  function loadDashboard(range = revenueRange, noCache = false) {
    apiFetch(`/admin/dashboard?range=${range}`, { noCache }).then(setDashboard).catch(() => {});
  }
  function loadAll({ noCache = false } = {}) {
    loadDashboard(revenueRange, noCache);
    apiFetch('/services?includeInactive=true', { noCache }).then((d) => setServices(d.services || [])).catch(() => {});
    apiFetch('/admin/settings', { noCache }).then((d) => setSettings(d.settings)).catch(() => {});
    apiFetch('/admin/users', { noCache }).then((d) => setUsers(d.users || [])).catch(() => {});
    apiFetch('/admin/technicians', { noCache }).then((d) => setTechnicians(d.technicians || [])).catch(() => {});
    apiFetch('/admin/rooms', { noCache }).then((d) => setRooms(d.rooms || [])).catch(() => {});
    apiFetch('/reviews', { noCache }).then((d) => setReviews(d.reviews || [])).catch(() => {});
    apiFetch('/complaints', { noCache }).then((d) => setComplaints(d.complaints || [])).catch(() => {});
    apiFetch('/admin/audit-logs', { noCache }).then((d) => setAuditLogs(d.logs || [])).catch(() => {});
  }

  useEffect(() => {
    loadAll();
  }, []);

  // U-03: Nạp khung giờ trống thực tế của dịch vụ & KTV khi mở modal đặt lịch bảo hành
  useEffect(() => {
    if (!warrantyModal || !warrantyDate) return;
    setLoadingWarrantySlots(true);
    setWarrantyMinute(null);
    const qs = new URLSearchParams({
      serviceId: String(warrantyModal.service_id),
      date: warrantyDate
    });
    if (warrantyModal.inspector_technician_id) {
      qs.set('technicianId', String(warrantyModal.inspector_technician_id));
    }
    apiFetch(`/appointments/slots?${qs.toString()}`)
      .then((d) => {
        const list = d.slots || [];
        setWarrantySlots(list);
        if (list.length > 0) setWarrantyMinute(list[0].startMinute);
      })
      .catch(() => setWarrantySlots([]))
      .finally(() => setLoadingWarrantySlots(false));
  }, [warrantyModal, warrantyDate]);

  async function saveSettings(e) {
    e.preventDefault();
    try {
      const { telegram_bot_token, ...editableSettings } = settings;
      const res = await apiFetch('/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(editableSettings)
      });
      setSettings(res.settings);
      showToast('Đã lưu cấu hình luật tư vấn & chính sách spa!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function testTelegram() {
    try {
      const res = await apiFetch('/admin/settings/test-telegram', { method: 'POST' });
      if (res.sent) showToast('Đã gửi tin nhắn kiểm tra tới Telegram nhóm nội bộ!', 'success');
      else showToast(res.reason || 'Chưa cấu hình Telegram Bot Token / Chat ID', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function saveService(e) {
    e.preventDefault();
    try {
      if (serviceModal.id) {
        await apiFetch(`/services/${serviceModal.id}`, { method: 'PUT', body: JSON.stringify(serviceModal) });
        showToast('Đã cập nhật dịch vụ!', 'success');
      } else {
        await apiFetch('/services', { method: 'POST', body: JSON.stringify(serviceModal) });
        showToast('Đã thêm dịch vụ mới!', 'success');
      }
      setServiceModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function toggleHideReview(rv, hide) {
    if (hide) {
      setHideReason('');
      setHideModal(rv);
      return;
    }
    try {
      await apiFetch(`/reviews/${rv.id}/moderate`, {
        method: 'PATCH',
        body: JSON.stringify({ isHidden: false })
      });
      showToast('Đã hiển thị lại đánh giá', 'success');
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function confirmHideReview(e) {
    e.preventDefault();
    try {
      await apiFetch(`/reviews/${hideModal.id}/moderate`, {
        method: 'PATCH',
        body: JSON.stringify({ isHidden: true, hiddenReason: hideReason })
      });
      showToast('Đã ẩn nhận xét vi phạm & ghi nhật ký (FR-09)', 'success');
      setHideModal(null);
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function assignInspector(complaintId, techId) {
    if (!techId) return;
    try {
      await apiFetch(`/complaints/${complaintId}/assign-inspector`, {
        method: 'PATCH',
        body: JSON.stringify({ inspectorTechnicianId: Number(techId) })
      });
      showToast('Đã phân công KTV kiểm tra độc lập (BR-09)!', 'success');
      loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // U-02: Dùng ConfirmModal chuẩn thay cho window.prompt thô và chống bấm đúp
  function approveComplaint(complaintId, resolutionType) {
    if (resolutionType === 'PARTIAL_REFUND') {
      setConfirmDialog({
        title: 'Duyệt hoàn tiền một phần (PARTIAL_REFUND)',
        description: 'Khoản hoàn tiền sẽ được ghi trực tiếp vào bảng Thanh toán và không được vượt quá tổng tiền thực thu của lịch hẹn gốc.',
        confirmText: 'Duyệt & Ghi hoàn tiền',
        tone: 'gold',
        inputLabel: 'Số tiền hoàn lại cho khách (VNĐ)',
        inputType: 'number',
        inputPlaceholder: 'VD: 100000',
        inputRequired: true,
        defaultValue: '100000',
        onRun: async (rawVal) => {
          const extraCost = Number(rawVal);
          if (!Number.isFinite(extraCost) || extraCost <= 0) {
            throw new Error('Số tiền hoàn phải lớn hơn 0');
          }
          await apiFetch(`/complaints/${complaintId}/approve`, {
            method: 'PATCH',
            body: JSON.stringify({
              resolutionType,
              resolutionNote: `Hoàn tiền một phần ${formatVnd(extraCost)}`,
              extraCost
            })
          });
          showToast(`Đã duyệt hoàn tiền ${formatVnd(extraCost)}!`, 'success');
        }
      });
      return;
    }

    if (resolutionType === 'REJECT') {
      setConfirmDialog({
        title: 'Từ chối phiếu khiếu nại',
        description: 'Vui lòng nhập rõ lý do từ chối dựa trên kết quả kiểm tra độc lập của KTV.',
        confirmText: 'Xác nhận từ chối',
        tone: 'danger',
        inputLabel: 'Lý do từ chối khiếu nại',
        inputType: 'textarea',
        inputPlaceholder: 'Nhập lý do phản hồi cho khách hàng...',
        inputRequired: true,
        defaultValue: '',
        onRun: async (reason) => {
          await apiFetch(`/complaints/${complaintId}/approve`, {
            method: 'PATCH',
            body: JSON.stringify({
              resolutionType,
              resolutionNote: reason.trim(),
              extraCost: 0
            })
          });
          showToast('Đã từ chối phiếu khiếu nại & gửi phản hồi cho khách.', 'info');
        }
      });
      return;
    }

    setConfirmDialog({
      title:
        resolutionType === 'GIFT_SESSION'
          ? 'Duyệt tặng 1 buổi dịch vụ miễn phí (0đ)'
          : 'Duyệt làm lại miễn phí (REDO_FREE)',
      description:
        resolutionType === 'GIFT_SESSION'
          ? 'Hệ thống sẽ tự động cấp 1 gói buổi tặng 0đ (hạn 6 tháng) vào tài khoản khách hàng.'
          : 'Sau khi duyệt, Quản lý hoặc Lễ tân sẽ xếp lịch bảo hành 0đ cho khách.',
      confirmText: 'Xác nhận duyệt phương án',
      tone: 'primary',
      onRun: async () => {
        const res = await apiFetch(`/complaints/${complaintId}/approve`, {
          method: 'PATCH',
          body: JSON.stringify({
            resolutionType,
            resolutionNote: `Quản lý duyệt phương án ${RESOLUTION_LABELS[resolutionType]}`,
            extraCost: 0
          })
        });
        if (resolutionType === 'GIFT_SESSION' && res.giftPackage?.package_code) {
          showToast(`Đã duyệt tặng 1 buổi 0đ (Mã gói: ${res.giftPackage.package_code})!`, 'success');
        } else {
          showToast('Đã duyệt phương án xử lý khiếu nại!', 'success');
        }
      }
    });
  }

  async function createWarrantyBooking(e) {
    e.preventDefault();
    if (warrantyMinute === null || busyKey) return;
    setBusyKey('warranty');
    try {
      const res = await apiFetch(`/complaints/${warrantyModal.id}/warranty-booking`, {
        method: 'POST',
        body: JSON.stringify({
          date: warrantyDate,
          startMinute: Number(warrantyMinute),
          technicianId: warrantyModal.inspector_technician_id
        })
      });
      showToast(`Đã tạo lịch bảo hành 0đ: ${res.warrantyAppointment.booking_code}`, 'success');
      setWarrantyModal(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function createUser(e) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey('createUser');
    try {
      await apiFetch('/admin/users', { method: 'POST', body: JSON.stringify(newUser) });
      showToast('Đã tạo tài khoản nhân sự mới (Mật khẩu mặc định: 123456)', 'success');
      setNewUser({ full_name: '', email: '', phone: '', role: 'TECHNICIAN', specialty: '' });
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  function updateUserRole(u, role, isActive) {
    if (u.id === currentUser?.id) {
      showToast('Không thể tự khóa hoặc đổi vai trò tài khoản Admin đang đăng nhập', 'error');
      return;
    }
    setConfirmDialog({
      title: `Cập nhật tài khoản ${u.full_name}`,
      description: `Vai trò mới: ${ROLE_META[role]?.label || role}\nTrạng thái: ${isActive ? 'Hoạt động' : 'Tạm khóa đăng nhập'}`,
      confirmText: 'Xác nhận cập nhật',
      tone: isActive ? 'primary' : 'danger',
      onRun: async () => {
        await apiFetch(`/admin/users/${u.id}`, {
          method: 'PUT',
          body: JSON.stringify({ role, is_active: isActive })
        });
        showToast(`Đã cập nhật tài khoản ${u.full_name}`, 'success');
      }
    });
  }

  async function handleConfirmDialogSubmit(inputVal) {
    if (!confirmDialog || busyKey) return;
    setBusyKey('dialog');
    try {
      await confirmDialog.onRun(inputVal);
      setConfirmDialog(null);
      loadAll({ noCache: true });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyKey(null);
    }
  }

  const tabs = [
    { key: 'dashboard', label: 'Dashboard', icon: BarChart3 },
    { key: 'services', label: 'Dịch vụ', icon: Sparkles },
    { key: 'settings', label: 'Luật & Chính sách', icon: Settings },
    { key: 'reviews', label: 'Kiểm duyệt Đánh giá', icon: MessageSquare },
    { key: 'complaints', label: 'Khiếu nại & Bảo hành', icon: ShieldAlert },
    { key: 'resources', label: 'Nhân sự & Phòng', icon: Users },
    { key: 'audit', label: 'Nhật ký (NFR-04)', icon: ClipboardList }
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332]">Quản trị Chủ Spa (Admin)</h1>
          <p className="text-xs sm:text-sm text-[#4F5952]">
            Toàn quyền điều hành: Dashboard doanh thu, cấu hình luật tư vấn, phân quyền, kiểm duyệt đánh giá và xử lý khiếu nại.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadAll({ noCache: true })}
          className="px-3.5 py-2 rounded-xl border border-[#E6DCCD] text-[#1B4332] text-xs font-semibold hover:bg-[#F3ECE1] inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Làm mới dữ liệu
        </button>
      </div>

      <div className="flex flex-wrap gap-2 mb-6 border-b border-[#E6DCCD] pb-3">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition ${
                tab === t.key ? 'bg-[#1B4332] text-[#FAF6F0]' : 'bg-[#F3ECE1] text-[#1B4332] hover:bg-[#E6DCCD]'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 1. DASHBOARD */}
      {tab === 'dashboard' && dashboard && (
        <div className="space-y-6">
          {dashboard.lowReviews?.length > 0 && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-sm">Cảnh báo đánh giá dưới 3 sao ({dashboard.lowReviews.length})</div>
                {dashboard.lowReviews.slice(0, 3).map((lr) => (
                  <div key={lr.id} className="mt-1">
                    • <strong>{lr.booking_code}</strong> ({lr.service_name}): {lr.rating}★ — “{lr.comment}”
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lotus-card p-5">
              <div className="text-xs text-[#4F5952]">Doanh thu ròng từ trước đến nay</div>
              <div className="text-2xl font-bold text-[#1B4332] mt-1">{formatVnd(dashboard.kpis.netRevenue)}</div>
              <div className="text-[11px] text-emerald-700 mt-1">Tổng thu {formatVnd(dashboard.kpis.grossInflow)}</div>
            </div>
            <div className="lotus-card p-5">
              <div className="text-xs text-[#4F5952]">Tổng lịch hẹn</div>
              <div className="text-2xl font-bold text-[#1B4332] mt-1">{dashboard.kpis.totalAppointments}</div>
              <div className="text-[11px] text-[#4F5952] mt-1">Đã thanh toán: {dashboard.kpis.paidAppointments}</div>
            </div>
            <div className="lotus-card p-5">
              <div className="text-xs text-[#4F5952]">Tỷ lệ Không đến (No-show)</div>
              <div className="text-2xl font-bold text-amber-700 mt-1">{dashboard.kpis.noShowRate}%</div>
              <div className="text-[11px] text-[#4F5952] mt-1">{dashboard.kpis.noShowCount} lịch không đến</div>
            </div>
            <div className="lotus-card p-5">
              <div className="text-xs text-[#4F5952]">Điểm đánh giá trung bình</div>
              <div className="text-2xl font-bold text-[#A87E43] mt-1">{dashboard.kpis.avgRating} / 5★</div>
              <div className="text-[11px] text-[#4F5952] mt-1">Từ {dashboard.kpis.totalReviews} lượt đánh giá</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 lotus-card p-5">
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h3 className="font-bold text-[#1B4332]">
                  {revenueRange === '12m' ? 'Dòng tiền ròng theo tháng (thu − hoàn)' : 'Dòng tiền ròng theo ngày (thu − hoàn)'}
                </h3>
                <select
                  value={revenueRange}
                  onChange={(e) => {
                    setRevenueRange(e.target.value);
                    loadDashboard(e.target.value);
                  }}
                  className="px-3 py-1.5 text-xs rounded-lg border border-[#E6DCCD] bg-[#FAF6F0]"
                >
                  <option value="14d">14 ngày gần nhất</option>
                  <option value="30d">30 ngày gần nhất</option>
                  <option value="90d">90 ngày gần nhất</option>
                  <option value="12m">12 tháng gần nhất</option>
                </select>
              </div>
              <div className="text-xs text-[#4F5952] mb-2">
                Tổng trong khoảng đang xem: <strong>{formatVnd(dashboard.periodNetRevenue ?? 0)}</strong>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dashboard.dailyRevenue}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E6DCCD" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(val) => formatVnd(val)} />
                    <Bar dataKey="inflow" name="Thu" fill="#1B4332" radius={[6, 6, 0, 0]} />
<Bar dataKey="refunded" name="Hoàn" fill="#B45309" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 lotus-card p-5">
              <h3 className="font-bold text-[#1B4332] mb-3">Hiệu suất Kỹ thuật viên</h3>
              <div className="space-y-2.5 text-xs">
                {dashboard.ktvPerformance.map((k) => (
                  <div key={k.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E6DCCD]">
                    <div>
                      <div className="font-bold text-[#1B4332]">{k.full_name}</div>
                      <div className="text-[11px] text-[#4F5952]">{k.specialty}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold">{k.total_sessions} buổi</div>
                      <div className="text-[#A87E43]">{k.avg_rating ? `${k.avg_rating}★` : 'Chưa có'}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. SERVICES */}
      {tab === 'services' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              onClick={() =>
                setServiceModal({
                  code: `SV-${services.length + 1}`,
                  name: '',
                  category: 'Chăm sóc da mặt',
                  description: '',
                  benefits: '',
                  duration_minutes: 60,
                  price: 500000,
                  room_type: 'SINGLE',
                  suitable_skin_types: ['oily', 'normal'],
                  target_goals: ['hydration'],
                  contraindications: []
                })
              }
              className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm dịch vụ mới
            </button>
          </div>

          <div className="lotus-card overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F3ECE1] text-[#1B4332]">
                <tr>
                  <th className="p-3">Mã</th>
                  <th className="p-3">Tên dịch vụ</th>
                  <th className="p-3">Nhóm</th>
                  <th className="p-3">Thời lượng</th>
                  <th className="p-3">Giá</th>
                  <th className="p-3">Đánh giá</th>
                  <th className="p-3">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {services.map((s) => (
                  <tr key={s.id} className={!s.is_active ? 'opacity-50' : ''}>
                    <td className="p-3 font-mono font-bold">{s.code}</td>
                    <td className="p-3 font-semibold text-[#1B4332]">{s.name}</td>
                    <td className="p-3">{s.category}</td>
                    <td className="p-3">{s.duration_minutes}p</td>
                    <td className="p-3 font-bold">{formatVnd(s.price)}</td>
                    <td className="p-3">{s.ratingDisplay}</td>
                    <td className="p-3">
                      <button
                        onClick={() => setServiceModal({ ...s })}
                        className="text-[#2D6A4F] font-semibold hover:underline"
                      >
                        Chỉnh sửa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. SETTINGS (FR-02 + BR-01..BR-10) */}
      {tab === 'settings' && settings && (
        <form onSubmit={saveSettings} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="lotus-card p-6 space-y-4">
            <h3 className="font-bold text-lg text-[#1B4332]">Chính sách Cọc, Giữ chỗ & Hủy lịch</h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Ngưỡng bắt buộc cọc (VNĐ)</label>
                <input type="number" value={settings.deposit_threshold} onChange={(e) => setSettings({ ...settings, deposit_threshold: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Tỷ lệ cọc (%)</label>
                <input type="number" value={settings.deposit_percent} onChange={(e) => setSettings({ ...settings, deposit_percent: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Thời gian giữ chỗ (phút)</label>
                <input type="number" value={settings.hold_minutes} onChange={(e) => setSettings({ ...settings, hold_minutes: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Thời gian dọn phòng (phút)</label>
                <input type="number" value={settings.cleanup_minutes} onChange={(e) => setSettings({ ...settings, cleanup_minutes: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Hoàn 100% trước (giờ)</label>
                <input type="number" value={settings.cancel_full_refund_hours} onChange={(e) => setSettings({ ...settings, cancel_full_refund_hours: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Hoàn 50% từ (giờ)</label>
                <input type="number" value={settings.cancel_half_refund_hours} onChange={(e) => setSettings({ ...settings, cancel_half_refund_hours: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Số đánh giá tối thiểu (BR-08)</label>
                <input type="number" value={settings.min_reviews_for_ranking} onChange={(e) => setSettings({ ...settings, min_reviews_for_ranking: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
            </div>

            <h3 className="font-bold text-base text-[#1B4332] pt-2">Trọng số chấm điểm tư vấn (FR-02)</h3>
            <div className="grid grid-cols-3 gap-2 text-xs">
              {Object.entries(settings.consultation_weights || {}).map(([k, v]) => (
                <div key={k}>
                  <label className="font-semibold block mb-1">{k}</label>
                  <input
                    type="number"
                    value={v}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        consultation_weights: { ...settings.consultation_weights, [k]: Number(e.target.value) }
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="lotus-card p-6 space-y-4">
            <h3 className="font-bold text-lg text-[#1B4332]">Tài khoản VietQR & Telegram Bot (FR-12)</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">Mã ngân hàng VietQR</label>
                <input type="text" value={settings.vietqr_bank_id || ''} onChange={(e) => setSettings({ ...settings, vietqr_bank_id: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Số tài khoản nhận cọc</label>
                <input type="text" value={settings.vietqr_account_no || ''} onChange={(e) => setSettings({ ...settings, vietqr_account_no: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Telegram Bot Token (chỉ cấu hình trong Backend .env)</label>
                <input type="text" value={settings.telegram_bot_token || 'Chưa cấu hình'} readOnly className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#F1EEE8] text-[#68736B]" />
                <p className="text-[11px] text-[#68736B]">Vì lý do bảo mật, token không được lưu trong cơ sở dữ liệu hoặc chỉnh sửa tại đây. Hãy đặt TELEGRAM_BOT_TOKEN trong file backend/.env rồi khởi động lại Backend.</p>
              </div>
              <div>
                <label className="font-semibold block mb-1">Telegram Chat ID nhóm nội bộ</label>
                <input type="text" value={settings.telegram_chat_id || ''} onChange={(e) => setSettings({ ...settings, telegram_chat_id: e.target.value })} placeholder="-100..." className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-[#FAF6F0]" />
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-3">
              <button type="submit" className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold">
                Lưu toàn bộ cấu hình
              </button>
              <button type="button" onClick={testTelegram} className="px-4 py-2.5 rounded-xl border border-[#1B4332] text-[#1B4332] text-xs font-semibold inline-flex items-center gap-1.5">
                <Send className="w-3.5 h-3.5" /> Test gửi Telegram
              </button>
            </div>
          </div>
        </form>
      )}

      {/* 4. REVIEWS MODERATION */}
      {tab === 'reviews' && (
        <div className="space-y-3">
          {reviews.map((r) => (
            <div key={r.id} className={`lotus-card p-4 flex flex-wrap justify-between items-center gap-4 ${r.is_hidden ? 'opacity-60 bg-stone-50' : ''}`}>
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-[#A87E43]">{r.booking_code}</span>
                  <span className="font-bold text-[#1B4332]">{r.service_name}</span>
                  <span className={`font-bold ${r.rating < 3 ? 'text-rose-600' : 'text-[#A87E43]'}`}>
                    {'★'.repeat(r.rating)} ({r.rating}/5)
                  </span>
                  {r.is_hidden ? <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px]">Đã ẩn: {r.hidden_reason}</span> : null}
                </div>
                <p className="text-sm text-[#1F2421]">“{r.comment}”</p>
                <div className="text-[11px] text-[#4F5952]">Khách: {r.customer_name} • KTV: {r.technician_name}</div>
              </div>
              <button
                onClick={() => toggleHideReview(r, !r.is_hidden)}
                className="px-3 py-1.5 rounded-lg border border-[#E6DCCD] text-xs font-medium inline-flex items-center gap-1 hover:bg-[#F3ECE1]"
              >
                {r.is_hidden ? <><Eye className="w-3.5 h-3.5" /> Hiện lại</> : <><EyeOff className="w-3.5 h-3.5" /> Ẩn nhận xét</>}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 5. COMPLAINTS & WARRANTY (Phase 2) */}
      {tab === 'complaints' && (
        <div className="space-y-4">
          {complaints.map((c) => (
            <div key={c.id} className="lotus-card p-5 space-y-3">
              <div className="flex flex-wrap justify-between items-center gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-[#A87E43]">{c.ticket_code}</span>
                  <span className={`text-xs px-2.5 py-0.5 rounded-full font-medium ${COMPLAINT_STATUS_META[c.status]?.bg}`}>
                    {COMPLAINT_STATUS_META[c.status]?.label}
                  </span>
                  <span className="text-xs text-[#4F5952]">Lịch gốc: {c.booking_code} • KTV gốc: <strong>{c.original_technician_name}</strong></span>
                </div>
              </div>
              <p className="text-sm text-[#1F2421]">{c.description}</p>
              {c.inspection_notes && (
                <div className="text-xs bg-[#FAF6F0] p-2.5 rounded-lg border border-[#E6DCCD]">
                  Kết quả kiểm tra ({c.inspector_technician_name}): {c.inspection_notes}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-100">
                {c.status === 'OPEN' && (
                  <select
                    defaultValue=""
                    onChange={(e) => assignInspector(c.id, e.target.value)}
                    className="px-3 py-1.5 text-xs rounded-lg border border-[#E6DCCD] bg-[#FAF6F0]"
                  >
                    <option value="">Chọn KTV kiểm tra độc lập (BR-09)...</option>
                    {technicians.map((t) => (
                      <option key={t.id} value={t.id} disabled={t.id === c.original_technician_id}>
                        {t.full_name} {t.id === c.original_technician_id ? '(KTV buổi gốc - bị chặn)' : ''}
                      </option>
                    ))}
                  </select>
                )}

                {c.status === 'INSPECTING' && !c.inspection_notes?.trim() && (
                  <span className="text-xs text-amber-700">
                    Đang chờ KTV kiểm tra ({c.inspector_technician_name}) ghi nhận kết quả trước khi duyệt.
                  </span>
                )}

                {c.status === 'INSPECTING' && Boolean(c.inspection_notes?.trim()) && (
                  <>
                    <button onClick={() => approveComplaint(c.id, 'REDO_FREE')} className="btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold">
                      Duyệt: Làm lại 0đ
                    </button>
                    <button onClick={() => approveComplaint(c.id, 'GIFT_SESSION')} className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 text-xs font-semibold">
                      Duyệt: Tặng 1 buổi 0đ
                    </button>
                    <button onClick={() => approveComplaint(c.id, 'PARTIAL_REFUND')} className="btn-gold px-3 py-1.5 rounded-lg text-xs font-semibold">
                      Duyệt: Hoàn tiền 1 phần
                    </button>
                    <button onClick={() => approveComplaint(c.id, 'REJECT')} className="px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 text-xs">
                      Từ chối
                    </button>
                  </>
                )}

                {c.status === 'APPROVED' && c.resolution_type === 'REDO_FREE' && (
                  <button onClick={() => setWarrantyModal(c)} className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold">
                    Tạo lịch Bảo hành (0đ)
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 6. USERS, KTV & ROOMS */}
      {tab === 'resources' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 lotus-card p-5 space-y-4">
            <h3 className="font-bold text-lg text-[#1B4332]">Tài khoản & Phân quyền (FR-13)</h3>
            <form onSubmit={createUser} className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-[#FAF6F0] p-3 rounded-xl border border-[#E6DCCD] text-xs">
              <input required placeholder="Họ tên" value={newUser.full_name} onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })} className="px-2.5 py-1.5 rounded-lg border border-[#E6DCCD] bg-white" />
              <input required type="email" placeholder="Email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} className="px-2.5 py-1.5 rounded-lg border border-[#E6DCCD] bg-white" />
              <input required placeholder="SĐT" value={newUser.phone} onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })} className="px-2.5 py-1.5 rounded-lg border border-[#E6DCCD] bg-white" />
              <select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })} className="px-2.5 py-1.5 rounded-lg border border-[#E6DCCD] bg-white">
                <option value="RECEPTIONIST">Lễ tân</option>
                <option value="TECHNICIAN">Kỹ thuật viên</option>
                <option value="ADMIN">Admin</option>
                <option value="CUSTOMER">Khách hàng</option>
              </select>
              <input placeholder="Chuyên môn" value={newUser.specialty} onChange={(e) => setNewUser({ ...newUser, specialty: e.target.value })} className="px-2.5 py-1.5 rounded-lg border border-[#E6DCCD] bg-white" />
              <button type="submit" className="btn-primary rounded-lg px-3 py-1.5 font-semibold">+ Tạo tài khoản</button>
            </form>

            <div className="space-y-2 max-h-96 overflow-y-auto text-xs">
              {users.map((u) => {
                const isSelf = u.id === currentUser?.id;
                return (
                  <div key={u.id} className="flex items-center justify-between p-2.5 rounded-xl bg-white border border-[#E6DCCD]">
                    <div>
                      <div className="font-bold text-[#1B4332]">
                        {u.full_name}
                        {isSelf && (
                          <span className="ml-1.5 text-[10px] px-2 py-0.5 rounded-full bg-[#E6F0EA] text-[#1B4332]">
                            Bạn
                          </span>
                        )}
                      </div>
                      <div className="text-[#4F5952]">{u.email} • {u.phone}</div>
                    </div>
                    {/* S-06: Khóa thao tác tự hạ quyền hoặc tự khóa tài khoản Admin đang đăng nhập */}
                    <div className="flex items-center gap-2">
                      <select
                        disabled={isSelf || Boolean(busyKey)}
                        value={u.role}
                        onChange={(e) => updateUserRole(u, e.target.value, Boolean(u.is_active))}
                        className="px-2 py-1 rounded-lg border border-[#E6DCCD] bg-[#FAF6F0] disabled:opacity-50"
                      >
                        {Object.entries(ROLE_META).map(([k, v]) => (
                          <option key={k} value={k}>{v.label}</option>
                        ))}
                      </select>
                      <button
                        disabled={isSelf || Boolean(busyKey)}
                        onClick={() => updateUserRole(u, u.role, !u.is_active)}
                        className={`px-2.5 py-1 rounded-lg font-medium disabled:opacity-50 ${
                          u.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {u.is_active ? 'Hoạt động' : 'Đã khóa'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-5 lotus-card p-5 space-y-4">
            <h3 className="font-bold text-lg text-[#1B4332]">Danh sách 5 Phòng Spa</h3>
            <div className="space-y-2 text-xs">
              {rooms.map((r) => (
                <div key={r.id} className="flex items-center justify-between p-3 rounded-xl bg-[#FAF6F0] border border-[#E6DCCD]">
                  <div>
                    <div className="font-bold text-[#1B4332]">{r.code} — {r.name}</div>
                    <div className="text-[#4F5952]">Loại phòng: {r.room_type === 'DOUBLE' ? 'Phòng đôi (2 giường)' : 'Phòng đơn (1 giường)'}</div>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">
                    {r.is_active ? 'Sẵn sàng' : 'Bảo trì'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 7. AUDIT LOGS */}
      {tab === 'audit' && (
        <div className="lotus-card overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F3ECE1] text-[#1B4332]">
              <tr>
                <th className="p-3">Thời gian</th>
                <th className="p-3">Người thực hiện</th>
                <th className="p-3">Vai trò</th>
                <th className="p-3">Hành động</th>
                <th className="p-3">Đối tượng</th>
                <th className="p-3">Chi tiết</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {auditLogs.map((l) => (
                <tr key={l.id}>
                  <td className="p-3 whitespace-nowrap text-stone-500">{l.created_at}</td>
                  <td className="p-3 font-medium text-[#1B4332]">{l.actor_name}</td>
                  <td className="p-3">{l.actor_role}</td>
                  <td className="p-3 font-mono font-semibold">{l.action}</td>
                  <td className="p-3">{l.entity_type} #{l.entity_id}</td>
                  <td className="p-3 text-stone-500 max-w-xs truncate">{l.detail_json}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Service Edit Modal */}
      {serviceModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={saveService} className="bg-[#FAF6F0] rounded-2xl max-w-lg w-full p-6 border border-[#E6DCCD] relative max-h-[90vh] overflow-y-auto space-y-3 text-xs">
            <button type="button" onClick={() => setServiceModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-lg font-bold text-[#1B4332]">{serviceModal.id ? 'Chỉnh sửa dịch vụ' : 'Thêm dịch vụ mới'}</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-semibold block mb-1">Mã dịch vụ</label>
                <input required disabled={Boolean(serviceModal.id)} value={serviceModal.code} onChange={(e) => setServiceModal({ ...serviceModal, code: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Nhóm</label>
                <input required value={serviceModal.category} onChange={(e) => setServiceModal({ ...serviceModal, category: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
              </div>
              <div className="col-span-2">
                <label className="font-semibold block mb-1">Tên dịch vụ</label>
                <input required value={serviceModal.name} onChange={(e) => setServiceModal({ ...serviceModal, name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Thời lượng (phút)</label>
                <input required type="number" value={serviceModal.duration_minutes} onChange={(e) => setServiceModal({ ...serviceModal, duration_minutes: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Giá (VNĐ)</label>
                <input required type="number" value={serviceModal.price} onChange={(e) => setServiceModal({ ...serviceModal, price: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
              </div>
            </div>
            <div>
              <label className="font-semibold block mb-1">Mô tả</label>
              <textarea rows={2} value={serviceModal.description} onChange={(e) => setServiceModal({ ...serviceModal, description: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-[#E6DCCD] bg-white" />
            </div>
            <div>
              <label className="font-semibold block mb-1">Chống chỉ định</label>
              <div className="flex flex-wrap gap-2">
                {CONTRAINDICATIONS.map((c) => {
                  const has = serviceModal.contraindications?.includes(c.value);
                  return (
                    <label key={c.value} className="inline-flex items-center gap-1 bg-white px-2 py-1 rounded border border-[#E6DCCD]">
                      <input
                        type="checkbox"
                        checked={has}
                        onChange={() =>
                          setServiceModal({
                            ...serviceModal,
                            contraindications: has
                              ? serviceModal.contraindications.filter((x) => x !== c.value)
                              : [...(serviceModal.contraindications || []), c.value]
                          })
                        }
                      />
                      {c.value}
                    </label>
                  );
                })}
              </div>
            </div>
            <button type="submit" className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold">
              Lưu dịch vụ
            </button>
          </form>
        </div>
      )}

      {/* Hide Review Reason Modal */}
      {hideModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={confirmHideReview} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" onClick={() => setHideModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-lg font-bold text-[#1B4332]">Ẩn nhận xét vi phạm (FR-09)</h3>
            <p className="text-xs text-[#4F5952]">Bắt buộc nhập lý do ẩn nhận xét để lưu nhật ký kiểm duyệt.</p>
            <input
              required
              value={hideReason}
              onChange={(e) => setHideReason(e.target.value)}
              placeholder="VD: Ngôn từ không phù hợp / spam..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            <button type="submit" className="w-full py-2.5 rounded-xl bg-rose-700 text-white text-sm font-semibold">
              Xác nhận ẩn & Ghi nhật ký
            </button>
          </form>
        </div>
      )}

      {/* Warranty Booking Modal — U-03: Nạp khung giờ trống thực tế từ /appointments/slots */}
      {warrantyModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={createWarrantyBooking} className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] relative space-y-4">
            <button type="button" disabled={busyKey === 'warranty'} onClick={() => setWarrantyModal(null)} className="absolute top-4 right-4 text-stone-500">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-lg font-bold text-[#1B4332]">Tạo lịch Bảo hành 0đ ({warrantyModal.ticket_code})</h3>
            <p className="text-xs text-[#4F5952]">
              Dịch vụ: <strong>{warrantyModal.service_name}</strong> • KTV thực hiện: <strong>{warrantyModal.inspector_technician_name}</strong>
            </p>
            <input
              type="date"
              min={getTodayDateStr()}
              value={warrantyDate}
              onChange={(e) => setWarrantyDate(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
            />
            {loadingWarrantySlots ? (
              <div className="py-4 text-center text-xs text-[#4F5952]">Đang kiểm tra khung giờ trống của KTV & phòng...</div>
            ) : warrantySlots.length === 0 ? (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 text-center">
                Ngày {warrantyDate} KTV này không còn khung giờ hoặc phòng trống hợp lệ. Vui lòng chọn ngày khác.
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                {warrantySlots.map((sl) => (
                  <button
                    key={sl.startMinute}
                    type="button"
                    onClick={() => setWarrantyMinute(sl.startMinute)}
                    className={`py-2 px-2 rounded-lg text-xs font-semibold border ${
                      warrantyMinute === sl.startMinute
                        ? 'bg-[#1B4332] text-white border-[#1B4332]'
                        : 'bg-white border-[#E6DCCD] hover:border-[#C59B5F]'
                    }`}
                  >
                    {sl.startTime}
                  </button>
                ))}
              </div>
            )}
            <button
              type="submit"
              disabled={warrantyMinute === null || loadingWarrantySlots || busyKey === 'warranty'}
              className="btn-primary w-full py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50"
            >
              {busyKey === 'warranty' ? 'Đang xếp lịch...' : 'Xếp lịch bảo hành miễn phí'}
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
        inputLabel={confirmDialog?.inputLabel}
        inputType={confirmDialog?.inputType}
        inputPlaceholder={confirmDialog?.inputPlaceholder}
        inputRequired={confirmDialog?.inputRequired}
        defaultValue={confirmDialog?.defaultValue}
        loading={busyKey === 'dialog'}
        onConfirm={handleConfirmDialogSubmit}
        onClose={() => !busyKey && setConfirmDialog(null)}
      />
    </div>
  );
}
