export function formatVnd(amount) {
  const num = Number(amount || 0);
  return `${num.toLocaleString('vi-VN')}đ`;
}

export function minutesToTime(totalMin) {
  if (totalMin === null || totalMin === undefined) return '--:--';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getTodayDateStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getDateOffsetStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const ROLE_META = {
  CUSTOMER: { label: 'Khách hàng', home: '/portal/customer' },
  RECEPTIONIST: { label: 'Lễ tân', home: '/portal/reception' },
  TECHNICIAN: { label: 'Kỹ thuật viên', home: '/portal/technician' },
  ADMIN: { label: 'Chủ spa (Admin)', home: '/portal/admin' }
};

export const STATUS_META = {
  HOLD: { label: 'Giữ chỗ (15p)', bg: 'bg-amber-100 text-amber-800 border-amber-300' },
  EXPIRED: { label: 'Hết hạn giữ chỗ', bg: 'bg-stone-200 text-stone-700 border-stone-300' },
  CONFIRMED: { label: 'Đã xác nhận', bg: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  CHECKED_IN: { label: 'Đã check-in', bg: 'bg-sky-100 text-sky-800 border-sky-300' },
  IN_PROGRESS: { label: 'Đang thực hiện', bg: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
  COMPLETED: { label: 'Hoàn thành', bg: 'bg-teal-100 text-teal-800 border-teal-300' },
  CUSTOMER_CONFIRMED: { label: 'Khách đã xác nhận', bg: 'bg-lime-100 text-lime-800 border-lime-300' },
  PAID: { label: 'Đã thanh toán', bg: 'bg-[#1B4332] text-[#FAF6F0] border-[#1B4332]' },
  CANCELLED: { label: 'Đã hủy', bg: 'bg-rose-100 text-rose-800 border-rose-300' },
  NO_SHOW: { label: 'Không đến', bg: 'bg-red-100 text-red-900 border-red-300' }
};

export const SKIN_TYPES = [
  { value: 'oily', label: 'Da dầu' },
  { value: 'dry', label: 'Da khô' },
  { value: 'combination', label: 'Da hỗn hợp' },
  { value: 'sensitive', label: 'Da nhạy cảm' },
  { value: 'normal', label: 'Da thường' }
];

export const GOALS = [
  { value: 'acne', label: 'Giảm mụn & Thâm mụn' },
  { value: 'oil_control', label: 'Kiểm soát dầu & Se khít lỗ chân lông' },
  { value: 'hydration', label: 'Cấp ẩm chuyên sâu' },
  { value: 'brightening', label: 'Làm sáng & Đều màu da' },
  { value: 'recovery', label: 'Phục hồi & Làm dịu da nhạy cảm' },
  { value: 'anti_aging', label: 'Trẻ hóa & Nâng cơ' },
  { value: 'relaxation', label: 'Thư giãn & Giảm căng thẳng' },
  { value: 'pain_relief', label: 'Giảm đau mỏi cổ vai gáy / cơ thể' }
];

export const CONTRAINDICATIONS = [
  { value: 'pregnant', label: 'Đang mang thai hoặc nghi ngờ mang thai' },
  { value: 'retinol', label: 'Đang dùng Retinol / Tretinoin / BHA nồng độ cao' },
  { value: 'open_wound', label: 'Có vết thương hở hoặc viêm da cấp tính' },
  { value: 'severe_allergy', label: 'Tiền sử dị ứng nặng với mỹ phẩm / tinh dầu' },
  { value: 'recent_peel', label: 'Vừa peel da hoặc laser trong 14 ngày gần đây' },
  { value: 'hypertension', label: 'Huyết áp cao / Bệnh tim mạch' }
];

export const COMPLAINT_STATUS_META = {
  OPEN: { label: 'Mới tiếp nhận', bg: 'bg-amber-100 text-amber-800' },
  INSPECTING: { label: 'Đang kiểm tra (KTV độc lập)', bg: 'bg-sky-100 text-sky-800' },
  APPROVED: { label: 'Đã duyệt phương án', bg: 'bg-emerald-100 text-emerald-800' },
  WARRANTY_BOOKED: { label: 'Đã xếp lịch bảo hành', bg: 'bg-indigo-100 text-indigo-800' },
  RESOLVED: { label: 'Đã đóng (Khách xác nhận)', bg: 'bg-[#1B4332] text-[#FAF6F0]' },
  REJECTED: { label: 'Từ chối kèm lý do', bg: 'bg-rose-100 text-rose-800' }
};

export const RESOLUTION_LABELS = {
  REDO_FREE: 'Làm lại miễn phí (0đ)',
  GIFT_SESSION: 'Tặng buổi chăm sóc phục hồi',
  PARTIAL_REFUND: 'Hoàn tiền một phần',
  REJECT: 'Từ chối kèm lý do'
};

export function labelFor(list, value) {
  return list.find((i) => i.value === value)?.label || value;
}
