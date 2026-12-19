import React from 'react';

const HAPPY_PATH = [
  { key: 'HOLD', label: 'Giữ chỗ' },
  { key: 'CONFIRMED', label: 'Đã xác nhận' },
  { key: 'CHECKED_IN', label: 'Đã check-in' },
  { key: 'IN_PROGRESS', label: 'Đang thực hiện' },
  { key: 'COMPLETED', label: 'Hoàn thành' },
  { key: 'CUSTOMER_CONFIRMED', label: 'Khách xác nhận' },
  { key: 'PAID', label: 'Đã thanh toán' }
];

export default function LifecycleStepper({ status }) {
  if (['EXPIRED', 'CANCELLED', 'NO_SHOW'].includes(status)) {
    return (
      <div className="text-xs px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 inline-block">
        Trạng thái kết thúc đặc biệt: <strong>{status === 'EXPIRED' ? 'Hết hạn giữ chỗ' : status === 'CANCELLED' ? 'Đã hủy' : 'Không đến'}</strong>
      </div>
    );
  }

  const activeIdx = HAPPY_PATH.findIndex((s) => s.key === status);

  return (
    <div className="flex flex-wrap items-center gap-1.5 py-2">
      {HAPPY_PATH.map((step, idx) => {
        const done = idx < activeIdx;
        const current = idx === activeIdx;
        return (
          <React.Fragment key={step.key}>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full border ${
                current
                  ? 'bg-[#1B4332] text-[#FAF6F0] border-[#1B4332] font-semibold'
                  : done
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-stone-100 text-stone-400 border-stone-200'
              }`}
            >
              {step.label}
            </span>
            {idx < HAPPY_PATH.length - 1 && <span className="text-stone-300 text-xs">→</span>}
          </React.Fragment>
        );
      })}
    </div>
  );
}
