import { db } from '../db/index.js';
import { getAllSettings } from './settingsService.js';
import { findMatchedContraindications } from './schedulingService.js';

const SKIN_LABELS = {
  oily: 'da dầu',
  dry: 'da khô',
  combination: 'da hỗn hợp',
  sensitive: 'da nhạy cảm',
  normal: 'da thường'
};

const GOAL_LABELS = {
  acne: 'giảm mụn & thông thoáng lỗ chân lông',
  oil_control: 'kiểm soát dầu thừa',
  hydration: 'cấp ẩm chuyên sâu',
  brightening: 'sáng da & mờ thâm',
  recovery: 'phục hồi & làm dịu da',
  anti_aging: 'trẻ hóa & nâng cơ',
  relaxation: 'thư giãn giảm stress',
  pain_relief: 'giảm đau mỏi cổ vai gáy / cơ thể'
};

export function recommendServices(answers = {}, userId = null) {
  const settings = getAllSettings();
  const weights = settings.consultation_weights || {
    skinType: 30,
    goal: 35,
    budget: 15,
    duration: 10,
    rating: 10
  };
  const minReviews = settings.min_reviews_for_ranking ?? 5;

  // B-09: Nếu khách đã đăng nhập, nạp bổ sung hồ sơ sức khỏe đã lưu (medications, is_pregnant)
  // để đồng bộ quy tắc phát hiện chống chỉ định với bước Đặt lịch (VD: Retinol 0.5%).
  const storedProfile = userId
    ? db.prepare('SELECT skin_type, is_pregnant, medications FROM customer_profiles WHERE user_id = ?').get(userId)
    : null;

  const skinType = answers.skinType || storedProfile?.skin_type || 'normal';
  const goals = Array.isArray(answers.goals)
    ? answers.goals
    : answers.goal
      ? [answers.goal]
      : [];
  const specialConditions = Array.isArray(answers.specialConditions)
    ? [...answers.specialConditions]
    : [];
  const medications =
    answers.medications !== undefined ? String(answers.medications || '') : storedProfile?.medications || '';
  const isPregnant =
    answers.isPregnant !== undefined
      ? Boolean(answers.isPregnant)
      : specialConditions.includes('pregnant') || (!answers.explicitNoSpecialConditions && Boolean(storedProfile?.is_pregnant));

  const effectiveHealth = {
    skinType,
    specialConditions,
    isPregnant,
    medications
  };

  const maxBudget = answers.maxBudget ? Number(answers.maxBudget) : null;
  const maxDuration = answers.maxDuration ? Number(answers.maxDuration) : null;

  const allServices = db
    .prepare('SELECT * FROM services WHERE is_active = 1 ORDER BY id ASC')
    .all();

  let excludedCount = 0;
  const excludedServices = [];
  const scored = [];

  for (const svc of allServices) {
    const suitableSkin = JSON.parse(svc.suitable_skin_types || '[]');
    const targetGoals = JSON.parse(svc.target_goals || '[]');
    const contraindications = JSON.parse(svc.contraindications || '[]');

    // BR-06 Hard Exclusion dùng chung hàm findMatchedContraindications với Đặt lịch (B-09)
    const matchedContra = findMatchedContraindications(contraindications, effectiveHealth);

    if (matchedContra.length > 0) {
      excludedCount++;
      excludedServices.push({ id: svc.id, name: svc.name, matchedContra });
      continue;
    }

    let score = 0;
    const reasons = [];

    // 1. Skin Type match
    if (suitableSkin.includes(skinType)) {
      score += weights.skinType;
      reasons.push(`Phù hợp với ${SKIN_LABELS[skinType] || skinType}`);
    } else if (suitableSkin.length >= 4) {
      score += Math.round(weights.skinType * 0.45);
    }

    // 2. Goal match
    const matchedGoals = goals.filter((g) => targetGoals.includes(g));
    if (matchedGoals.length > 0) {
      const ratio = matchedGoals.length / Math.max(1, goals.length);
      score += Math.round(weights.goal * (0.6 + 0.4 * ratio));
      reasons.push(`Đáp ứng mục tiêu ${matchedGoals.map((g) => GOAL_LABELS[g] || g).join(', ')}`);
    } else if (goals.length === 0) {
      score += Math.round(weights.goal * 0.5);
    }

    // 3. Budget match
    if (!maxBudget || svc.price <= maxBudget) {
      score += weights.budget;
      if (maxBudget) {
        reasons.push(`Trong ngân sách tối đa ${maxBudget.toLocaleString('vi-VN')}đ`);
      }
    } else if (svc.price <= maxBudget * 1.15) {
      score += Math.round(weights.budget * 0.35);
    }

    // 4. Duration match
    if (!maxDuration || svc.duration_minutes <= maxDuration) {
      score += weights.duration;
      if (maxDuration) {
        reasons.push(`Thời lượng ${svc.duration_minutes} phút phù hợp quỹ thời gian`);
      }
    } else if (svc.duration_minutes <= maxDuration + 15) {
      score += Math.round(weights.duration * 0.4);
    }

    // 5. Rating weight ONLY when review_count >= min_reviews_for_ranking (BR-08)
    const ratingEligible = svc.review_count >= minReviews;
    if (ratingEligible && svc.avg_rating > 0) {
      const ratingPoints = Math.round((svc.avg_rating / 5) * weights.rating);
      score += ratingPoints;
      reasons.push(`Đánh giá cao ${svc.avg_rating}/5 sao (${svc.review_count} lượt)`);
    }

    if (goals[0] && targetGoals[0] === goals[0]) {
      score += 5;
    }

    scored.push({
      id: svc.id,
      code: svc.code,
      name: svc.name,
      category: svc.category,
      description: svc.description,
      benefits: svc.benefits,
      duration_minutes: svc.duration_minutes,
      price: svc.price,
      room_type: svc.room_type,
      suitable_skin_types: suitableSkin,
      target_goals: targetGoals,
      contraindications,
      avg_rating: svc.avg_rating,
      review_count: svc.review_count,
      ratingEligible,
      ratingDisplay: ratingEligible
        ? `${svc.avg_rating}/5 (${svc.review_count} đánh giá)`
        : 'Chưa đủ đánh giá',
      matchScore: Math.min(100, score),
      reasons
    });
  }

  scored.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    if (a.price !== b.price) return a.price - b.price;
    return a.id - b.id;
  });

  const recommendations = scored.slice(0, 3);

  // S-03: Chỉ lưu các trường tư vấn hợp lệ vào consultation_logs (tránh ghi payload rác)
  const sanitizedLogAnswers = {
    skinType,
    goals: goals.slice(0, 5),
    specialConditions: specialConditions.slice(0, 10),
    maxBudget,
    maxDuration
  };

  db.prepare(`
    INSERT INTO consultation_logs (user_id, answers_json, excluded_count, recommendations_json)
    VALUES (?, ?, ?, ?)
  `).run(userId, JSON.stringify(sanitizedLogAnswers), excludedCount, JSON.stringify(recommendations.map((r) => r.id)));

  return {
    recommendations,
    excludedCount,
    excludedNotice:
      excludedCount > 0
        ? `Hệ thống đã tự động ẩn ${excludedCount} dịch vụ không phù hợp/chống chỉ định với tình trạng bạn đã khai báo.`
        : null,
    disclaimer:
      'Lưu ý: Kết quả tư vấn tự động chỉ mang tính chất tham khảo dựa trên thông tin bạn tự khai báo, không thay thế việc kiểm tra trực tiếp của Kỹ thuật viên hay tư vấn y tế. KTV sẽ xác nhận lại tình trạng da/sức khỏe trước khi thực hiện.'
  };
}
