import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, ShieldAlert, CheckCircle2, ArrowRight, RotateCcw, Star, Clock, Info } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { CONTRAINDICATIONS, GOALS, SKIN_TYPES, formatVnd, labelFor } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';

const BUDGET_OPTIONS = [
  { label: 'Dưới 400.000đ', value: 400000 },
  { label: 'Tối đa 700.000đ', value: 700000 },
  { label: 'Tối đa 1.000.000đ', value: 1000000 },
  { label: 'Không giới hạn ngân sách', value: null }
];

const DURATION_OPTIONS = [
  { label: 'Nhanh gọn (≤ 45 phút)', value: 45 },
  { label: 'Tiêu chuẩn (≤ 60 phút)', value: 60 },
  { label: 'Chuyên sâu thư giãn (≤ 90 phút)', value: 90 }
];

export default function ConsultationPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [step, setStep] = useState(1);
  const [skinType, setSkinType] = useState('');
  const [goals, setGoals] = useState([]);
  const [specialConditions, setSpecialConditions] = useState([]);
  const [noSpecialConditions, setNoSpecialConditions] = useState(false);
  const [profileMedications, setProfileMedications] = useState('');
  const [maxBudget, setMaxBudget] = useState(undefined);
  const [maxDuration, setMaxDuration] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  // B-09: Tự động nạp hồ sơ sức khỏe đã lưu của khách (loại da, mang thai, Retinol) để đồng bộ 100% với Đặt lịch
  useEffect(() => {
    if (!user) return;
    apiFetch('/profiles/me')
      .then((d) => {
        const p = d.profile;
        if (!p) return;
        if (p.skin_type) setSkinType((prev) => prev || p.skin_type);
        setProfileMedications(p.medications || '');
        const preConds = [];
        if (p.is_pregnant) preConds.push('pregnant');
        if (/retinol|tretinoin|isotretinoin|adapalene|accutane/i.test(p.medications || '')) {
          preConds.push('retinol');
        }
        if (preConds.length > 0) {
          setSpecialConditions((prev) => (prev.length ? prev : preConds));
        }
      })
      .catch(() => {});
  }, [user]);

  function toggleGoal(val) {
    setGoals((prev) =>
      prev.includes(val) ? prev.filter((g) => g !== val) : prev.length < 3 ? [...prev, val] : prev
    );
  }

  function toggleCondition(val) {
    setNoSpecialConditions(false);
    setSpecialConditions((prev) =>
      prev.includes(val) ? prev.filter((c) => c !== val) : [...prev, val]
    );
  }

  function toggleNoCondition() {
    setSpecialConditions([]);
    setNoSpecialConditions((prev) => !prev);
  }

  const canProceed =
    (step === 1 && Boolean(skinType)) ||
    (step === 2 && goals.length > 0) ||
    (step === 3 && (specialConditions.length > 0 || noSpecialConditions)) ||
    (step === 4 && maxBudget !== undefined) ||
    (step === 5 && maxDuration !== null);

  function handleNextStep() {
    if (!canProceed) {
      if (step === 3) {
        showToast('Vui lòng chọn tình trạng đặc biệt hoặc tích xác nhận không có tình trạng nào.', 'error');
      } else {
        showToast('Vui lòng chọn câu trả lời trước khi tiếp tục.', 'error');
      }
      return;
    }
    setStep((s) => s + 1);
  }

  async function submitConsultation() {
    if (!canProceed) {
      showToast('Vui lòng chọn quỹ thời gian trước khi xem gợi ý.', 'error');
      return;
    }
    setLoading(true);
    try {
      const data = await apiFetch('/consultation/recommend', {
        method: 'POST',
        body: JSON.stringify({
          skinType,
          goals,
          specialConditions,
          explicitNoSpecialConditions: noSpecialConditions,
          medications: noSpecialConditions ? '' : profileMedications,
          maxBudget,
          maxDuration
        })
      });
      setResult(data);
      setStep(6);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  function handleBookRecommended(svc) {
    const prefill = {
      serviceId: svc.id,
      skinType,
      specialConditions,
      isPregnant: specialConditions.includes('pregnant'),
      healthNotes: specialConditions.length
        ? `Tình trạng khai báo khi tư vấn: ${specialConditions.map((c) => labelFor(CONTRAINDICATIONS, c)).join(', ')}`
        : ''
    };
    sessionStorage.setItem('senviet_booking_prefill', JSON.stringify(prefill));
    navigate(`/book?serviceId=${svc.id}`);
  }

  function resetWizard() {
    setResult(null);
    setSkinType('');
    setGoals([]);
    setSpecialConditions([]);
    setNoSpecialConditions(false);
    setMaxBudget(undefined);
    setMaxDuration(null);
    setStep(1);
  }

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
      <div className="text-center mb-8">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E6F0EA] text-[#1B4332] text-xs font-semibold">
          <Sparkles className="w-3.5 h-3.5 text-[#C59B5F]" />
          Tư vấn dịch vụ tự động (FR-01)
        </span>
        <h1 className="text-3xl font-bold text-[#1B4332] mt-2">
          Tìm liệu trình phù hợp nhất cho bạn
        </h1>
        <p className="text-sm text-[#4F5952] mt-1">
          5 câu hỏi ngắn trong dưới 2 phút — tự động loại bỏ dịch vụ chống chỉ định.
        </p>
      </div>

      {step <= 5 && (
        <div className="lotus-card p-6 sm:p-8">
          <div className="flex items-center justify-between text-xs text-[#4F5952] mb-2">
            <span>Câu hỏi {step} / 5</span>
            <span>{step * 20}%</span>
          </div>
          <div className="w-full h-2 bg-[#F3ECE1] rounded-full overflow-hidden mb-6">
            <div
              className="h-full bg-[#1B4332] transition-all duration-300"
              style={{ width: `${step * 20}%` }}
            />
          </div>

          {step === 1 && (
            <div>
              <h2 className="text-xl font-bold text-[#1B4332] mb-4">1. Loại da hiện tại của bạn là gì?</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {SKIN_TYPES.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    onClick={() => setSkinType(s.value)}
                    className={`p-4 rounded-xl border text-left transition ${
                      skinType === s.value
                        ? 'bg-[#E6F0EA] border-[#1B4332] text-[#1B4332] font-semibold'
                        : 'bg-[#FAF6F0] border-[#E6DCCD] hover:border-[#C59B5F]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <h2 className="text-xl font-bold text-[#1B4332] mb-1">2. Mục tiêu chăm sóc bạn mong muốn?</h2>
              <p className="text-xs text-[#4F5952] mb-4">Chọn ít nhất 1 và tối đa 3 mục tiêu ưu tiên nhất.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {GOALS.map((g) => {
                  const selected = goals.includes(g.value);
                  return (
                    <button
                      key={g.value}
                      type="button"
                      onClick={() => toggleGoal(g.value)}
                      className={`p-3.5 rounded-xl border text-left text-sm transition flex items-center justify-between ${
                        selected
                          ? 'bg-[#E6F0EA] border-[#1B4332] text-[#1B4332] font-semibold'
                          : 'bg-[#FAF6F0] border-[#E6DCCD] hover:border-[#C59B5F]'
                      }`}
                    >
                      <span>{g.label}</span>
                      {selected && <CheckCircle2 className="w-4 h-4 text-[#1B4332]" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === 3 && (
            <div>
              <h2 className="text-xl font-bold text-[#1B4332] mb-1">3. Bạn có tình trạng đặc biệt nào dưới đây không?</h2>
              <p className="text-xs text-[#4F5952] mb-4">
                Bắt buộc chọn rõ ít nhất một mục hoặc xác nhận không có tình trạng đặc biệt để hệ thống lọc chống chỉ định chính xác (BR-06).
              </p>
              <div className="space-y-2.5">
                {CONTRAINDICATIONS.map((c) => {
                  const checked = specialConditions.includes(c.value);
                  return (
                    <label
                      key={c.value}
                      className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer text-sm ${
                        checked ? 'bg-amber-50 border-amber-400 text-amber-950 font-medium' : 'bg-[#FAF6F0] border-[#E6DCCD]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCondition(c.value)}
                        className="w-4 h-4 accent-[#1B4332]"
                      />
                      <span>{c.label}</span>
                    </label>
                  );
                })}

                <label
                  className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer text-sm mt-3 ${
                    noSpecialConditions
                      ? 'bg-[#E6F0EA] border-[#1B4332] text-[#1B4332] font-semibold'
                      : 'bg-white border-dashed border-[#2D6A4F]/50 text-[#1B4332]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={noSpecialConditions}
                    onChange={toggleNoCondition}
                    className="w-4 h-4 accent-[#1B4332]"
                  />
                  <span>Tôi xác nhận KHÔNG có tình trạng đặc biệt nào ở trên</span>
                </label>
              </div>
            </div>
          )}

          {step === 4 && (
            <div>
              <h2 className="text-xl font-bold text-[#1B4332] mb-4">4. Ngân sách dự kiến cho buổi dịch vụ?</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {BUDGET_OPTIONS.map((b) => (
                  <button
                    key={String(b.value)}
                    type="button"
                    onClick={() => setMaxBudget(b.value)}
                    className={`p-4 rounded-xl border text-left text-sm transition ${
                      maxBudget === b.value
                        ? 'bg-[#E6F0EA] border-[#1B4332] text-[#1B4332] font-semibold'
                        : 'bg-[#FAF6F0] border-[#E6DCCD] hover:border-[#C59B5F]'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 5 && (
            <div>
              <h2 className="text-xl font-bold text-[#1B4332] mb-4">5. Quỹ thời gian bạn có thể dành cho buổi làm?</h2>
              <div className="space-y-3">
                {DURATION_OPTIONS.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => setMaxDuration(d.value)}
                    className={`w-full p-4 rounded-xl border text-left text-sm transition ${
                      maxDuration === d.value
                        ? 'bg-[#E6F0EA] border-[#1B4332] text-[#1B4332] font-semibold'
                        : 'bg-[#FAF6F0] border-[#E6DCCD] hover:border-[#C59B5F]'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-between mt-8 pt-4 border-t border-stone-200">
            <button
              type="button"
              disabled={step === 1}
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="px-4 py-2 rounded-xl border border-[#E6DCCD] text-sm font-medium text-[#1B4332] disabled:opacity-40"
            >
              Quay lại
            </button>

            {step < 5 ? (
              <button
                type="button"
                disabled={!canProceed}
                onClick={handleNextStep}
                className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                Tiếp theo <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={loading || !canProceed}
                onClick={submitConsultation}
                className="btn-gold px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                {loading ? 'Đang phân tích...' : 'Xem gợi ý dịch vụ'}
              </button>
            )}
          </div>
        </div>
      )}

      {step === 6 && result && (
        <div className="space-y-5">
          {result.excludedNotice && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-sm flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Đã lọc dịch vụ chống chỉ định (BR-06)</div>
                <p className="text-xs mt-0.5">{result.excludedNotice}</p>
              </div>
            </div>
          )}

          <div className="space-y-4">
            {result.recommendations.length === 0 ? (
              <div className="lotus-card p-8 text-center">
                <p className="text-sm text-[#4F5952]">
                  Hiện chưa có dịch vụ phù hợp tuyệt đối với toàn bộ tình trạng đã khai báo. Vui lòng liên hệ lễ tân để được KTV tư vấn trực tiếp.
                </p>
              </div>
            ) : (
              result.recommendations.map((svc, idx) => (
                <div key={svc.id} className="lotus-card p-6 border-l-4 border-l-[#1B4332]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#1B4332] text-[#FAF6F0]">
                          Gợi ý #{idx + 1} • Phù hợp {svc.matchScore}%
                        </span>
                        <span className="text-xs text-[#4F5952] inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5" /> {svc.duration_minutes} phút
                        </span>
                      </div>
                      <h3 className="text-xl font-bold text-[#1B4332]">{svc.name}</h3>
                    </div>
                    <div className="text-right">
                      <div className="text-xl font-bold text-[#1B4332]">{formatVnd(svc.price)}</div>
                      <div className="text-xs text-[#A87E43] inline-flex items-center gap-1">
                        <Star className="w-3.5 h-3.5 fill-[#C59B5F] text-[#C59B5F]" />
                        {svc.ratingDisplay}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-[#4F5952] mt-2 leading-relaxed">{svc.description}</p>

                  <div className="mt-3 p-3 rounded-xl bg-[#FAF6F0] border border-[#E6DCCD]">
                    <div className="text-xs font-semibold text-[#1B4332] mb-1">Lý do hệ thống gợi ý cho bạn:</div>
                    <ul className="text-xs text-[#4F5952] space-y-1">
                      {svc.reasons.map((r, i) => (
                        <li key={i} className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#2D6A4F] shrink-0" />
                          <span>{r}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-4 flex justify-end">
                    <button
                      onClick={() => handleBookRecommended(svc)}
                      className="btn-primary px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2"
                    >
                      Đặt lịch dịch vụ này <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="p-4 rounded-xl bg-[#F3ECE1] border border-[#C59B5F]/50 text-xs text-[#4F5952] flex items-start gap-2.5">
            <Info className="w-4 h-4 text-[#A87E43] shrink-0 mt-0.5" />
            <span>{result.disclaimer}</span>
          </div>

          <div className="text-center">
            <button
              onClick={resetWizard}
              className="px-4 py-2 rounded-xl border border-[#1B4332] text-[#1B4332] text-sm font-medium inline-flex items-center gap-1.5 hover:bg-[#E6F0EA]"
            >
              <RotateCcw className="w-4 h-4" /> Làm lại bộ câu hỏi tư vấn
            </button>
          </div>
        </div>
      )}
    </div>
  );
}