import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

/**
 * U-02: Hộp thoại xác nhận dùng chung cho toàn bộ thao tác nhạy cảm (Hủy, Không đến, Thu tiền,
 * Duyệt/Từ chối khiếu nại, Dừng gói, Khóa tài khoản) — thay thế window.confirm / window.prompt
 * và khóa nút chống bấm đúp khi đang chờ mạng.
 */
export default function ConfirmModal({
  open,
  title,
  description,
  confirmText = 'Xác nhận',
  cancelText = 'Hủy bỏ',
  tone = 'primary', // primary | gold | danger
  loading = false,
  inputLabel = '',
  inputType = 'text',
  inputPlaceholder = '',
  inputRequired = false,
  defaultValue = '',
  onConfirm,
  onClose
}) {
  const [value, setValue] = useState(defaultValue);

  useEffect(() => {
    if (open) {
      setValue(defaultValue ?? '');
    }
  }, [open, defaultValue]);

  if (!open) return null;

  const toneBtnClass =
    tone === 'danger'
      ? 'bg-rose-700 hover:bg-rose-800 text-white'
      : tone === 'gold'
        ? 'btn-gold'
        : 'btn-primary';

  function handleSubmit(e) {
    e.preventDefault();
    if (loading) return;
    if (inputLabel && inputRequired && !String(value || '').trim()) return;
    onConfirm?.(value);
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="bg-[#FAF6F0] rounded-2xl max-w-md w-full p-6 border border-[#E6DCCD] shadow-2xl relative space-y-4"
      >
        <button
          type="button"
          disabled={loading}
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-500 hover:text-stone-800 disabled:opacity-40"
          aria-label="Đóng"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-start gap-3 pr-6">
          {tone === 'danger' && (
            <div className="p-2 rounded-xl bg-rose-100 text-rose-700 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
          )}
          <div>
            <h3 className={`text-lg font-bold ${tone === 'danger' ? 'text-rose-800' : 'text-[#1B4332]'}`}>
              {title}
            </h3>
            {description && (
              <p className="text-xs text-[#4F5952] mt-1.5 whitespace-pre-line leading-relaxed">{description}</p>
            )}
          </div>
        </div>

        {inputLabel && (
          <div>
            <label className="block text-xs font-semibold text-[#1B4332] mb-1">
              {inputLabel} {inputRequired && <span className="text-rose-600">*</span>}
            </label>
            {inputType === 'textarea' ? (
              <textarea
                rows={3}
                required={inputRequired}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={inputPlaceholder}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
              />
            ) : (
              <input
                type={inputType}
                required={inputRequired}
                min={inputType === 'number' ? 1 : undefined}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={inputPlaceholder}
                className="w-full px-3 py-2 text-sm rounded-xl border border-[#E6DCCD] bg-white"
              />
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-[#E6DCCD] bg-white text-xs font-semibold text-[#4F5952] hover:bg-stone-50 disabled:opacity-40"
          >
            {cancelText}
          </button>
          <button
            type="submit"
            disabled={loading || (Boolean(inputLabel) && inputRequired && !String(value || '').trim())}
            className={`px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50 ${toneBtnClass}`}
          >
            {loading ? 'Đang xử lý...' : confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
