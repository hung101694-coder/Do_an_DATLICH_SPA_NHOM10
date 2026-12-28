import React, { useEffect, useState } from 'react';
import { Clock, Copy, CheckCircle, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { formatVnd } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';

export default function QrDepositModal({ appointment, qrData, onClose, onReported }) {
  const { showToast } = useToast();
  const [secondsLeft, setSecondsLeft] = useState(900);
  const [reporting, setReporting] = useState(false);
  // B-05: Ưu tiên ảnh VietQR chuẩn EMVCo để quét được thật bằng app ngân hàng; tự fallback về localQrDataUrl nếu ngoại tuyến
  const [qrSrc, setQrSrc] = useState(() => qrData?.vietQrUrl || qrData?.localQrDataUrl || '');

  const isReported = Boolean(appointment?.deposit_reported_at);

  useEffect(() => {
    setQrSrc(qrData?.vietQrUrl || qrData?.localQrDataUrl || '');
  }, [qrData?.vietQrUrl, qrData?.localQrDataUrl]);

  useEffect(() => {
    if (isReported) return;
    let target = null;
    if (typeof qrData?.holdRemainingSeconds === 'number' && Number.isFinite(qrData.holdRemainingSeconds)) {
      target = Date.now() + Math.max(0, qrData.holdRemainingSeconds) * 1000;
    } else if (appointment?.hold_expires_at) {
      target = new Date(appointment.hold_expires_at.replace(' ', 'T')).getTime();
    }
    if (!target || Number.isNaN(target)) return;

    const tick = () => {
      const diff = Math.max(0, Math.floor((target - Date.now()) / 1000));
      setSecondsLeft(diff);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [appointment?.hold_expires_at, qrData?.holdRemainingSeconds, isReported]);

  if (!appointment || !qrData) return null;

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');

  // D-02: Hỗ trợ sao chép ngay cả khi truy cập qua HTTP không có Secure Context
  const copyText = async (text, label) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(`Đã sao chép ${label}: ${text}`, 'success');
    } catch {
      showToast(`Nội dung ${label}: ${text}`, 'info');
    }
  };

  async function handleReportDeposit() {
    setReporting(true);
    try {
      const res = await apiFetch(`/appointments/${appointment.id}/report-deposit`, {
        method: 'POST'
      });
      showToast('Đã gửi thông báo chuyển khoản cho lễ tân đối chiếu (giữ chỗ thêm 30 phút)!', 'success');
      onReported?.(res.appointment);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setReporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[#FAF6F0] border border-[#E6DCCD] rounded-2xl max-w-md w-full p-6 shadow-2xl relative max-h-[92vh] overflow-y-auto">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-stone-500 hover:text-stone-800 p-1"
          aria-label="Đóng"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="text-center mb-4">
          {isReported ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-sky-100 text-sky-800 border border-sky-300 mb-2">
              <CheckCircle className="w-3.5 h-3.5" />
              Đã báo chuyển khoản — Chờ lễ tân đối chiếu
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 mb-2">
              <Clock className="w-3.5 h-3.5" />
              Giữ chỗ còn: {mins}:{secs}
            </span>
          )}
          <h3 className="text-xl font-bold text-[#1B4332]">Thanh toán cọc giữ chỗ</h3>
          <p className="text-xs text-[#4F5952] mt-1">
            Mã lịch hẹn: <strong className="text-[#1B4332]">{appointment.booking_code}</strong>
          </p>
        </div>

        <div className="bg-white rounded-xl p-4 border border-[#E6DCCD] flex flex-col items-center">
          <img
            src={qrSrc}
            onError={() => {
              if (qrData.localQrDataUrl && qrSrc !== qrData.localQrDataUrl) {
                setQrSrc(qrData.localQrDataUrl);
              }
            }}
            alt="Mã QR chuyển khoản Sen Việt Spa"
            className="w-52 h-52 object-contain rounded-lg border border-stone-200 bg-white"
          />
          <p className="text-xs text-stone-500 mt-2 text-center">
            Quét mã VietQR ({qrData.bankId} — {qrData.accountNo}) hoặc chuyển khoản đúng nội dung bên dưới
          </p>
        </div>

        <div className="mt-4 space-y-2 text-sm bg-white rounded-xl p-4 border border-[#E6DCCD]">
          <div className="flex justify-between">
            <span className="text-[#4F5952]">Tổng giá dịch vụ:</span>
            <span className="font-medium">{formatVnd(appointment.total_amount)}</span>
          </div>
          <div className="flex justify-between text-base font-bold text-[#1B4332]">
            <span>Số tiền cần chuyển ngay:</span>
            <span>{formatVnd(qrData.amount)}</span>
          </div>
          <div className="flex justify-between text-xs text-[#4F5952]">
            <span>Phần còn lại thu tại quầy sau buổi làm:</span>
            <span>{formatVnd(Math.max(0, appointment.total_amount - qrData.amount))}</span>
          </div>
          <hr className="border-stone-200 my-2" />
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs text-[#4F5952]">Nội dung chuyển khoản bắt buộc</div>
              <div className="font-mono font-bold text-[#1B4332]">{qrData.transferContent}</div>
            </div>
            <button
              type="button"
              onClick={() => copyText(qrData.transferContent, 'nội dung CK')}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-[#E6DCCD] hover:bg-[#F3ECE1] inline-flex items-center gap-1"
            >
              <Copy className="w-3.5 h-3.5" /> Sao chép
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2">
          {isReported ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-2.5 px-4 rounded-xl border border-[#1B4332] text-[#1B4332] font-medium text-sm hover:bg-[#E6F0EA] inline-flex items-center justify-center gap-2"
              >
                Đóng
              </button>
              <p className="text-xs text-center text-sky-800">
                Đã ghi nhận báo chuyển khoản lúc {appointment.deposit_reported_at}. Lịch được giữ đến {appointment.hold_expires_at?.slice(11, 16)} để lễ tân đối chiếu. Nếu quá giờ mà chưa được xác nhận, vui lòng liên hệ lễ tân.
              </p>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={reporting || secondsLeft === 0}
                onClick={handleReportDeposit}
                className="w-full py-2.5 px-4 rounded-xl bg-[#1B4332] text-[#FAF6F0] font-medium text-sm hover:bg-[#2D6A4F] disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                <CheckCircle className="w-4 h-4" />
                {reporting ? 'Đang gửi thông báo...' : 'Tôi đã chuyển khoản — Chờ lễ tân đối chiếu'}
              </button>
              <p className="text-xs text-center text-[#4F5952]">
                {secondsLeft === 0
                  ? 'Đã hết thời gian giữ chỗ. Nếu bạn đã chuyển khoản, vui lòng liên hệ lễ tân để được hỗ trợ khôi phục.'
                  : 'Bấm nút trên sau khi chuyển khoản để gia hạn giữ chỗ thêm 30 phút và báo ngay cho lễ tân đối chiếu.'}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
