import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { db, initSchema, withTransaction } from './index.js';

function localDateOffset(daysOffset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localDatetimeOffset(hoursOffset = 0) {
  const d = new Date(Date.now() + hoursOffset * 3600 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

export function resetDatabase() {
  const tables = [
    'notifications',
    'audit_logs',
    'complaints',
    'reviews',
    'payments',
    'appointments',
    'package_installments',
    'customer_packages',
    'packages',
    'consultation_logs',
    'technician_shifts',
    'technician_skills',
    'rooms',
    'services',
    'customer_profiles',
    'system_settings',
    'users'
  ];
  for (const t of tables) {
    db.exec(`DELETE FROM ${t};`);
    db.exec(`DELETE FROM sqlite_sequence WHERE name='${t}';`);
  }
}

export function ensureSeeded({ forceReset = false } = {}) {
  initSchema();

  if (forceReset) {
    resetDatabase();
  }

  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (existing.cnt > 0) {
    return { seeded: false, message: 'Database already populated' };
  }

  return withTransaction(() => {
    const passHash = bcrypt.hashSync('123456', 10);

    // 1. System Settings (BR-01 .. BR-10)
    const settings = [
      ['deposit_threshold', '500000', 'Ngưỡng giá trị lịch hẹn bắt buộc đặt cọc (VNĐ)'],
      ['deposit_percent', '30', 'Tỷ lệ phần trăm đặt cọc (%)'],
      ['hold_minutes', '15', 'Thời gian giữ chỗ tối đa trước khi cọc (phút)'],
      ['cleanup_minutes', '15', 'Thời gian dọn dẹp phòng sau mỗi buổi làm (phút)'],
      ['cancel_full_refund_hours', '24', 'Số giờ tối thiểu trước hẹn để hoàn 100% cọc'],
      ['cancel_half_refund_hours', '2', 'Số giờ tối thiểu trước hẹn để hoàn 50% cọc'],
      ['min_reviews_for_ranking', '5', 'Số đánh giá tối thiểu để tính điểm xếp hạng gợi ý (BR-08)'],
      ['review_window_days', '14', 'Số ngày được phép gửi đánh giá sau khi hoàn thành (BR-07)'],
      ['complaint_window_days', '7', 'Số ngày tối đa gửi khiếu nại sau buổi làm (BR-09)'],
      ['slot_step_minutes', '30', 'Bước nhảy hiển thị khung giờ trống (phút)'],
      [
        'consultation_weights',
        JSON.stringify({ skinType: 30, goal: 35, budget: 15, duration: 10, rating: 10 }),
        'Trọng số chấm điểm tư vấn tự động (tổng = 100)'
      ],
      ['vietqr_bank_id', 'MB', 'Mã ngân hàng VietQR (VD: MB, VCB, TCB)'],
      ['vietqr_account_no', '0987654321', 'Số tài khoản nhận cọc Sen Việt Spa'],
      ['vietqr_account_name', 'SEN VIET SPA', 'Tên chủ tài khoản nhận cọc'],
      ['telegram_bot_token', '', 'Telegram Bot Token nhận thông báo nội bộ (tùy chọn)'],
      ['telegram_chat_id', '', 'Telegram Chat ID nhóm lễ tân / quản lý (tùy chọn)']
    ];

    const insertSetting = db.prepare(
      'INSERT INTO system_settings (key, value, description) VALUES (?, ?, ?)'
    );
    for (const s of settings) insertSetting.run(...s);

    // 2. Users: 1 Admin, 2 Receptionists, 6 Technicians, 4 Customers
    const insertUser = db.prepare(`
      INSERT INTO users (full_name, email, phone, password_hash, role, is_active, specialty, avatar_color)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `);

    const adminId = insertUser.run('Nguyễn Văn A (Chủ Spa)', 'admin@senvietspa.vn', '0901000001', passHash, 'ADMIN', 'Quản lý & Phác đồ', '#1B4332').lastInsertRowid;
    const rec1Id = insertUser.run('Nguyễn Văn B', 'letan1@senvietspa.vn', '0901000002', passHash, 'RECEPTIONIST', 'Lễ tân ca sáng', '#2D6A4F').lastInsertRowid;
    const rec2Id = insertUser.run('Nguyễn Văn C', 'letan2@senvietspa.vn', '0901000003', passHash, 'RECEPTIONIST', 'Lễ tân ca chiều', '#40916C').lastInsertRowid;

    const ktvData = [
      ['Nguyễn Văn D', 'ktv1@senvietspa.vn', '0902000001', 'Chăm sóc da chuyên sâu & Trị mụn y khoa', '#1B4332'],
      ['Nguyễn Văn E', 'ktv2@senvietspa.vn', '0902000002', 'Phục hồi da nhạy cảm & Công nghệ cao', '#2D6A4F'],
      ['Nguyễn Văn F', 'ktv3@senvietspa.vn', '0902000003', 'Dưỡng sinh cổ truyền & Bấm huyệt', '#74512D'],
      ['Nguyễn Văn G', 'ktv4@senvietspa.vn', '0902000004', 'Gội đầu dưỡng sinh & Thư giãn body', '#3A5A40'],
      ['Nguyễn Văn H', 'ktv5@senvietspa.vn', '0902000005', 'Trẻ hóa nâng cơ & Peel sinh học', '#588157'],
      ['Nguyễn Văn I', 'ktv6@senvietspa.vn', '0902000006', 'Chăm sóc da dầu mụn & Thải độc', '#344E41']
    ];
    const ktvIds = ktvData.map((k) =>
      insertUser.run(k[0], k[1], k[2], passHash, 'TECHNICIAN', k[3], k[4]).lastInsertRowid
    );

    const custData = [
      ['Nguyễn Văn J', 'khach@senvietspa.vn', '0912345678', '#2D6A4F'],
      ['Nguyễn Văn K', 'khach2@senvietspa.vn', '0912345679', '#40916C'],
      ['Nguyễn Văn L', 'khach3@senvietspa.vn', '0912345680', '#74512D'],
      ['Nguyễn Văn M', 'khach4@senvietspa.vn', '0912345681', '#1B4332']
    ];
    const custIds = custData.map((c) =>
      insertUser.run(c[0], c[1], c[2], passHash, 'CUSTOMER', '', c[3]).lastInsertRowid
    );

    // 3. Customer Profiles
    const insertProfile = db.prepare(`
      INSERT INTO customer_profiles (user_id, skin_type, allergies, is_pregnant, medications, health_notes, consent_given, consent_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now', 'localtime'))
    `);
    insertProfile.run(custIds[0], 'oily', 'Không có dị ứng mỹ phẩm', 0, '', 'Da vùng chữ T dễ đổ dầu, muốn se khít lỗ chân lông');
    insertProfile.run(custIds[1], 'combination', 'Nhạy cảm nhẹ với hương liệu nồng', 0, '', 'Thường xuyên ngồi máy tính, đau mỏi cổ vai gáy');
    insertProfile.run(custIds[2], 'sensitive', 'Dị ứng BHA nồng độ cao', 1, 'Vitamin tổng hợp cho mẹ bầu', 'Đang mang thai tháng thứ 5, ưu tiên liệu trình thiên nhiên dịu nhẹ');
    insertProfile.run(custIds[3], 'dry', 'Không', 0, 'Đang dùng Retinol 0.5% buổi tối', 'Da khô thiếu ẩm mùa hanh khô');

    // 4. Rooms (5 rooms: 4 SINGLE + 1 DOUBLE per report 1.1)
    const insertRoom = db.prepare('INSERT INTO rooms (code, name, room_type, capacity, is_active) VALUES (?, ?, ?, ?, 1)');
    const roomIds = [
      insertRoom.run('P01', 'Phòng Sen Trắng', 'SINGLE', 1).lastInsertRowid,
      insertRoom.run('P02', 'Phòng Sen Hồng', 'SINGLE', 1).lastInsertRowid,
      insertRoom.run('P03', 'Phòng Trúc Xanh', 'SINGLE', 1).lastInsertRowid,
      insertRoom.run('P04', 'Phòng Thảo Mộc', 'SINGLE', 1).lastInsertRowid,
      insertRoom.run('P05', 'Phòng Liên Hoa Đôi', 'DOUBLE', 2).lastInsertRowid
    ];

    // 5. Services (18 Sen Việt Spa services)
    const services = [
      {
        code: 'SV-01',
        name: 'Chăm sóc da chuyên sâu',
        category: 'Chăm sóc da mặt',
        description: 'Làm sạch đa tầng, xông hơi thảo mộc, hút bã nhờn, đắp mặt nạ sen tươi và điện di tinh chất cấp ẩm sâu.',
        benefits: 'Da sáng mịn, thông thoáng lỗ chân lông, phục hồi độ ẩm cân bằng.',
        duration: 60,
        price: 800000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'normal'],
        goals: ['hydration', 'brightening', 'relaxation'],
        contraindications: ['open_wound', 'severe_allergy']
      },
      {
        code: 'SV-02',
        name: 'Trị mụn chuẩn y khoa Sen Việt',
        category: 'Trị liệu mụn',
        description: 'Làm sạch dịu nhẹ, sát khuẩn tia cực tím, lấy nhân mụn chuẩn vô khuẩn và ánh sáng sinh học xanh làm dịu sưng viêm.',
        benefits: 'Giảm mụn viêm, kiểm soát dầu thừa, hạn chế thâm sẹo sau mụn.',
        duration: 60,
        price: 550000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'combination'],
        goals: ['acne', 'oil_control'],
        contraindications: ['open_wound', 'pregnant']
      },
      {
        code: 'SV-03',
        name: 'Thanh lọc da dầu & Se khít lỗ chân lông',
        category: 'Trị liệu mụn',
        description: 'Thải độc than hoạt tính kết hợp mặt nạ đất sét trà xanh và massage dẫn lưu bạch huyết giảm bít tắc.',
        benefits: 'Kiềm dầu hiệu quả, giảm mụn đầu đen, da ráo mịn tự nhiên.',
        duration: 50,
        price: 450000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'combination'],
        goals: ['acne', 'oil_control', 'hydration'],
        contraindications: ['severe_allergy']
      },
      {
        code: 'SV-04',
        name: 'Làm sạch sâu & Cấp ẩm Sen Trắng',
        category: 'Chăm sóc da mặt',
        description: 'Liệu trình cơ bản làm sạch bụi mịn, tẩy tế bào chết dịu nhẹ từ cám gạo và đắp mặt nạ HA.',
        benefits: 'Cấp nước tức thì, phù hợp chăm sóc định kỳ hàng tuần.',
        duration: 45,
        price: 350000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'sensitive', 'normal'],
        goals: ['hydration', 'relaxation'],
        contraindications: []
      },
      {
        code: 'SV-05',
        name: 'Phục hồi da nhạy cảm & Dịu đỏ',
        category: 'Phục hồi & Trẻ hóa',
        description: 'Sử dụng chiết xuất rau má, B5 nguyên chất và mặt nạ yến mạch lạnh giúp làm dịu hàng rào bảo vệ da.',
        benefits: 'Giảm kích ứng, đỏ rát, an toàn cả cho làn da mỏng yếu hoặc mẹ bầu.',
        duration: 60,
        price: 680000,
        roomType: 'SINGLE',
        skinTypes: ['sensitive', 'dry', 'normal'],
        goals: ['recovery', 'hydration'],
        contraindications: []
      },
      {
        code: 'SV-06',
        name: 'Peel da sinh học tái tạo sáng mịn',
        category: 'Trị liệu mụn',
        description: 'Thay da sinh học nồng độ kiểm soát giúp mờ thâm mụn, đều màu da và cải thiện bề mặt sần sùi.',
        benefits: 'Sáng đều màu, hỗ trợ trị thâm mụn nhanh chóng.',
        duration: 45,
        price: 650000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'combination', 'normal'],
        goals: ['acne', 'brightening'],
        contraindications: ['pregnant', 'retinol', 'recent_peel', 'sensitive', 'open_wound']
      },
      {
        code: 'SV-07',
        name: 'Điện di Vitamin C sáng da mờ thâm',
        category: 'Chăm sóc da mặt',
        description: 'Đưa tinh chất Vitamin C tươi xuống trung bì bằng sóng siêu âm lạnh giúp làm sáng và chống oxy hóa.',
        benefits: 'Mờ thâm sau mụn, nâng tông da rạng rỡ tự nhiên.',
        duration: 50,
        price: 580000,
        roomType: 'SINGLE',
        skinTypes: ['normal', 'combination', 'oily', 'dry'],
        goals: ['brightening', 'acne'],
        contraindications: ['severe_allergy', 'open_wound']
      },
      {
        code: 'SV-08',
        name: 'Cấy tinh chất Collagen trẻ hóa nâng cơ',
        category: 'Phục hồi & Trẻ hóa',
        description: 'Liệu trình cao cấp bổ sung peptide, collagen thủy phân kết hợp đầu nâng cơ RF nhẹ nhàng.',
        benefits: 'Cải thiện độ đàn hồi, làm mờ nếp nhăn li ti, căng bóng tức thì.',
        duration: 75,
        price: 1250000,
        roomType: 'SINGLE',
        skinTypes: ['dry', 'normal', 'combination'],
        goals: ['anti_aging', 'brightening', 'hydration'],
        contraindications: ['pregnant', 'retinol', 'open_wound', 'recent_peel']
      },
      {
        code: 'SV-09',
        name: 'Gội đầu dưỡng sinh Thảo Mộc',
        category: 'Dưỡng sinh & Massage',
        description: 'Nước gội nấu từ bồ kết, vỏ bưởi, sả chanh kết hợp ấn huyệt đầu, cổ, vai giúp ngủ ngon và giảm căng thẳng.',
        benefits: 'Thư giãn sâu hệ thần kinh, tóc suôn mượt, giảm đau đầu.',
        duration: 45,
        price: 290000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'sensitive', 'normal'],
        goals: ['relaxation', 'pain_relief'],
        contraindications: []
      },
      {
        code: 'SV-10',
        name: 'Trị liệu Cổ Vai Gáy chuyên sâu',
        category: 'Dưỡng sinh & Massage',
        description: 'Khai thông kinh lạc vùng cổ vai gáy bằng tinh dầu ngải cứu ấm, giác hơi nhẹ và day ấn huyệt.',
        benefits: 'Giải tỏa bó cơ dân văn phòng, cải thiện tuần hoàn máu não.',
        duration: 60,
        price: 480000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'sensitive', 'normal'],
        goals: ['pain_relief', 'relaxation'],
        contraindications: ['pregnant', 'open_wound']
      },
      {
        code: 'SV-11',
        name: 'Massage đá nóng huyệt đạo toàn thân',
        category: 'Dưỡng sinh & Massage',
        description: 'Sử dụng đá bazan núi lửa giữ nhiệt kết hợp tinh dầu oải hương giúp làm ấm cơ thể và giải phóng mệt mỏi.',
        benefits: 'Phục hồi năng lượng, ngủ sâu giấc, giảm nhức mỏi toàn thân.',
        duration: 75,
        price: 750000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'normal'],
        goals: ['relaxation', 'pain_relief'],
        contraindications: ['pregnant', 'hypertension', 'open_wound']
      },
      {
        code: 'SV-12',
        name: 'Massage thư giãn Mẹ Bầu an toàn',
        category: 'Dưỡng sinh & Massage',
        description: 'Kỹ thuật massage nhẹ nhàng ở tư thế nghiêng nâng đỡ chuyên biệt cùng dầu hạnh nhân nguyên chất không hương liệu.',
        benefits: 'Giảm phù nề chân, đau lưng cho mẹ bầu từ tháng thứ 4 trở đi.',
        duration: 60,
        price: 620000,
        roomType: 'SINGLE',
        skinTypes: ['sensitive', 'dry', 'normal', 'combination', 'oily'],
        goals: ['relaxation', 'pain_relief'],
        contraindications: ['open_wound']
      },
      {
        code: 'SV-13',
        name: 'Dưỡng sinh cặp đôi Phòng Liên Hoa',
        category: 'Dưỡng sinh & Massage',
        description: 'Trải nghiệm thư giãn toàn thân bằng tinh dầu sen trắng và ngâm chân thảo dược trong phòng đôi riêng tư.',
        benefits: 'Không gian tĩnh lặng cho cặp đôi hoặc người thân cùng thư giãn.',
        duration: 90,
        price: 1450000,
        roomType: 'DOUBLE',
        skinTypes: ['oily', 'dry', 'combination', 'sensitive', 'normal'],
        goals: ['relaxation', 'pain_relief'],
        contraindications: ['hypertension']
      },
      {
        code: 'SV-14',
        name: 'Tẩy tế bào chết & Ủ dưỡng toàn thân Cám Gạo Sen',
        category: 'Chăm sóc cơ thể',
        description: 'Làm mịn da cơ thể bằng muối khoáng thiên nhiên, cám gạo non và ủ dưỡng sữa tươi.',
        benefits: 'Da cơ thể mềm mượt, sáng khỏe, thư giãn nhẹ nhàng.',
        duration: 60,
        price: 590000,
        roomType: 'SINGLE',
        skinTypes: ['dry', 'normal', 'combination'],
        goals: ['brightening', 'hydration', 'relaxation'],
        contraindications: ['open_wound', 'severe_allergy']
      },
      {
        code: 'SV-15',
        name: 'Xông hơi thảo dược & Đắp bùn khoáng thải độc',
        category: 'Chăm sóc cơ thể',
        description: 'Xông lá thuốc Dao đỏ kết hợp đắp bùn khoáng thiên nhiên giúp đào thải độc tố qua tuyến mồ hôi.',
        benefits: 'Cơ thể nhẹ nhõm, hỗ trợ giảm mụn lưng và giải cảm.',
        duration: 60,
        price: 520000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'combination', 'normal'],
        goals: ['relaxation', 'acne', 'pain_relief'],
        contraindications: ['pregnant', 'hypertension', 'open_wound']
      },
      {
        code: 'SV-16',
        name: 'Chăm sóc da khô thiếu ẩm Hydra-Silk',
        category: 'Phục hồi & Trẻ hóa',
        description: 'Khóa ẩm đa tầng bằng Ceramide, Hyaluronic Acid và mặt nạ lụa tơ tằm cấp ẩm suốt 72 giờ.',
        benefits: 'Chấm dứt bong tróc, mang lại bề mặt da căng mọng.',
        duration: 60,
        price: 690000,
        roomType: 'SINGLE',
        skinTypes: ['dry', 'sensitive', 'normal'],
        goals: ['hydration', 'recovery', 'anti_aging'],
        contraindications: ['severe_allergy']
      },
      {
        code: 'SV-17',
        name: 'Trị mụn lưng & Viêm nang lông Thảo Mộc',
        category: 'Chăm sóc cơ thể',
        description: 'Làm sạch vùng lưng, tẩy da chết BHA dịu nhẹ, sát khuẩn và đắp mặt nạ thảo mộc làm dịu.',
        benefits: 'Giảm mụn lưng, mờ vết thâm và mịn màng vùng da vai lưng.',
        duration: 50,
        price: 490000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'combination', 'normal'],
        goals: ['acne', 'brightening'],
        contraindications: ['pregnant', 'retinol', 'open_wound']
      },
      {
        code: 'SV-18',
        name: 'Chăm sóc mắt thâm quầng & Thư giãn thái dương',
        category: 'Chăm sóc da mặt',
        description: 'Massage ngọc bích lạnh vùng hốc mắt, đắp mặt nạ vàng 24K và ấn huyệt giảm mỏi mắt.',
        benefits: 'Giảm bọng mắt, mờ quầng thâm, nhẹ đầu cho người làm việc nhiều.',
        duration: 30,
        price: 260000,
        roomType: 'SINGLE',
        skinTypes: ['oily', 'dry', 'combination', 'sensitive', 'normal'],
        goals: ['anti_aging', 'relaxation', 'brightening'],
        contraindications: ['open_wound']
      }
    ];

    const insertService = db.prepare(`
      INSERT INTO services (
        code, name, category, description, benefits, duration_minutes, price,
        room_type, suitable_skin_types, target_goals, contraindications, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    const serviceIds = services.map((s) =>
      insertService.run(
        s.code,
        s.name,
        s.category,
        s.description,
        s.benefits,
        s.duration,
        s.price,
        s.roomType,
        JSON.stringify(s.skinTypes),
        JSON.stringify(s.goals),
        JSON.stringify(s.contraindications)
      ).lastInsertRowid
    );

    // 6. Technician Skills & Shifts (All 7 days 09:00-19:00 so demos work any day)
    const insertSkill = db.prepare('INSERT INTO technician_skills (technician_id, service_id) VALUES (?, ?)');
    for (const ktvId of ktvIds) {
      for (const svcId of serviceIds) {
        insertSkill.run(ktvId, svcId);
      }
    }

    const insertShift = db.prepare(`
      INSERT INTO technician_shifts (technician_id, day_of_week, start_time, end_time, is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    for (const ktvId of ktvIds) {
      for (let dow = 0; dow <= 6; dow++) {
        insertShift.run(ktvId, dow, '09:00', '19:00');
      }
    }

    // 7. Packages (Phase 2: 3 packages)
    const insertPkg = db.prepare(`
      INSERT INTO packages (code, name, description, service_id, total_sessions, original_price, package_price, validity_months, allow_installments, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 6, 1, 1)
    `);
    const pkg1Id = insertPkg.run(
      'PKG-ACNE6',
      'Liệu trình Trị Mụn Chuẩn Y Khoa (6 buổi)',
      'Trọn gói 6 buổi trị mụn chuẩn y khoa Sen Việt giúp kiểm soát dầu và phục hồi da sạch mụn bền vững.',
      serviceIds[1], // Trị mụn chuẩn y khoa
      6,
      3300000,
      2700000
    ).lastInsertRowid;

    const pkg2Id = insertPkg.run(
      'PKG-GLOW10',
      'Liệu trình Chăm sóc Da Chuyên Sâu (10 buổi)',
      'Tiết kiệm 20% khi đăng ký 10 buổi Chăm sóc da chuyên sâu định kỳ trong 6 tháng.',
      serviceIds[0], // Chăm sóc da chuyên sâu
      10,
      8000000,
      6400000
    ).lastInsertRowid;

    insertPkg.run(
      'PKG-NECK8',
      'Liệu trình Dưỡng Sinh Cổ Vai Gáy (8 buổi)',
      'Giải phóng đau mỏi cổ vai gáy chuyên sâu cho dân văn phòng với 8 buổi trị liệu.',
      serviceIds[9], // Trị liệu Cổ Vai Gáy
      8,
      3840000,
      3100000
    );

    // 8. Seed a Customer Package (INSTALLMENT_3: 40% paid, 30% due before session 4, 30% before session 7)
    const expires6m = localDateOffset(180);
    const cpId = db.prepare(`
      INSERT INTO customer_packages (
        package_code, customer_id, package_id, payment_plan, total_sessions, remaining_sessions,
        total_price, paid_amount, expires_at, status
      ) VALUES (?, ?, ?, 'INSTALLMENT_3', 10, 7, 6400000, 2560000, ?, 'ACTIVE')
    `).run('GOI-SV2026-01', custIds[0], pkg2Id, expires6m).lastInsertRowid;

    const insertInst = db.prepare(`
      INSERT INTO package_installments (customer_package_id, installment_no, percent, amount, due_before_session, status, confirmed_by, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertInst.run(cpId, 1, 40, 2560000, 1, 'PAID', rec1Id, localDatetimeOffset(-120));
    insertInst.run(cpId, 2, 30, 1920000, 4, 'PENDING', null, null);
    insertInst.run(cpId, 3, 30, 1920000, 7, 'PENDING', null, null);

    // Also 1 completed single-pay package for custIds[1]
    const cp2Id = db.prepare(`
      INSERT INTO customer_packages (
        package_code, customer_id, package_id, payment_plan, total_sessions, remaining_sessions,
        total_price, paid_amount, expires_at, status
      ) VALUES (?, ?, ?, 'ONE_TIME', 6, 4, 2700000, 2700000, ?, 'ACTIVE')
    `).run('GOI-SV2026-02', custIds[1], pkg1Id, expires6m).lastInsertRowid;
    insertInst.run(cp2Id, 1, 100, 2700000, 1, 'PAID', rec1Id, localDatetimeOffset(-240));

    // 9. Historical & Upcoming Appointments across lifecycle states
    const insertAppt = db.prepare(`
      INSERT INTO appointments (
        booking_code, customer_id, service_id, technician_id, room_id,
        appointment_date, start_minute, end_minute, blocked_end_minute, status,
        appointment_type, customer_package_id, total_amount, deposit_required, deposit_paid,
        remaining_amount, refund_amount, payment_mode, hold_expires_at,
        health_declaration_json, ktv_safety_confirmed, ktv_safety_note, ktv_session_notes,
        completed_at, customer_confirmed_at, paid_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertPayment = db.prepare(`
      INSERT INTO payments (appointment_id, customer_package_id, type, amount, method, reference_code, status, confirmed_by, confirmed_at, note)
      VALUES (?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, ?)
    `);

    const insertReview = db.prepare(`
      INSERT INTO reviews (appointment_id, customer_id, service_id, technician_id, rating, comment, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // Helper to seed past completed+paid appointment with review
    const pastReviews = [
      // SV-01 (Chăm sóc da chuyên sâu) -> 6 reviews (eligible for BR-08 ranking!)
      { svcIdx: 0, custIdx: 0, ktvIdx: 0, day: -12, start: 540, rating: 5, comment: 'Kỹ thuật viên Nguyễn Văn D làm rất nhẹ tay, da căng bóng mịn màng ngay sau buổi.' },
      { svcIdx: 0, custIdx: 1, ktvIdx: 1, day: -10, start: 600, rating: 5, comment: 'Không gian mùi sen dịu nhẹ rất thư giãn, sạch sẽ.' },
      { svcIdx: 0, custIdx: 2, ktvIdx: 0, day: -8, start: 660, rating: 4, comment: 'Dịch vụ tốt, điện di mát lạnh dễ chịu.' },
      { svcIdx: 0, custIdx: 3, ktvIdx: 4, day: -6, start: 720, rating: 5, comment: 'Rất hài lòng, sẽ quay lại mua gói 10 buổi.' },
      { svcIdx: 0, custIdx: 0, ktvIdx: 1, day: -4, start: 840, rating: 5, comment: 'Da giữ ẩm tốt cả tuần, lễ tân tư vấn nhiệt tình.' },
      { svcIdx: 0, custIdx: 3, ktvIdx: 0, day: -2, start: 900, rating: 5, comment: 'Xứng đáng 5 sao cho chất lượng và sự tận tâm.' },

      // SV-02 (Trị mụn chuẩn y khoa) -> 5 reviews (eligible for BR-08!)
      { svcIdx: 1, custIdx: 0, ktvIdx: 0, day: -11, start: 570, rating: 5, comment: 'Lấy nhân mụn không bị sưng đỏ, ánh sáng xanh rất êm.' },
      { svcIdx: 1, custIdx: 1, ktvIdx: 5, day: -9, start: 630, rating: 5, comment: 'Sau 2 ngày mụn viêm xẹp hẳn, rất ưng ý.' },
      { svcIdx: 1, custIdx: 3, ktvIdx: 0, day: -7, start: 750, rating: 4, comment: 'Quy trình vô khuẩn rõ ràng, yên tâm.' },
      { svcIdx: 1, custIdx: 0, ktvIdx: 5, day: -5, start: 810, rating: 5, comment: 'KTV dặn dò chăm sóc ở nhà kỹ càng.' },
      { svcIdx: 1, custIdx: 1, ktvIdx: 0, day: -3, start: 930, rating: 2, comment: 'Hôm nay phòng hơi lạnh một chút và chờ check-in mất 10 phút.' },

      // SV-03 (Thanh lọc da dầu) -> 5 reviews
      { svcIdx: 2, custIdx: 0, ktvIdx: 5, day: -13, start: 600, rating: 5, comment: 'Mặt nạ trà xanh rất thơm, da sạch dầu hẳn.' },
      { svcIdx: 2, custIdx: 1, ktvIdx: 0, day: -11, start: 780, rating: 5, comment: 'Giá hợp lý mà làm rất kỹ.' },
      { svcIdx: 2, custIdx: 3, ktvIdx: 5, day: -8, start: 840, rating: 4, comment: 'Lỗ chân lông nhìn thoáng hơn nhiều.' },
      { svcIdx: 2, custIdx: 0, ktvIdx: 1, day: -6, start: 540, rating: 5, comment: 'Thích hợp làm mỗi cuối tuần.' },
      { svcIdx: 2, custIdx: 1, ktvIdx: 5, day: -4, start: 960, rating: 5, comment: 'Rất sạch sẽ và chuyên nghiệp.' },

      // SV-09 (Gội đầu dưỡng sinh) -> 5 reviews
      { svcIdx: 8, custIdx: 2, ktvIdx: 3, day: -10, start: 540, rating: 5, comment: 'Nước bồ kết thơm tự nhiên, bấm huyệt đầu cực kỳ thư giãn.' },
      { svcIdx: 8, custIdx: 0, ktvIdx: 2, day: -9, start: 690, rating: 5, comment: 'Ngủ thiếp đi luôn vì quá êm.' },
      { svcIdx: 8, custIdx: 1, ktvIdx: 3, day: -6, start: 900, rating: 5, comment: 'Giá 290k rất đáng tiền.' },
      { svcIdx: 8, custIdx: 3, ktvIdx: 2, day: -3, start: 600, rating: 4, comment: 'Tóc mềm mượt, cổ vai đỡ mỏi nhiều.' },
      { svcIdx: 8, custIdx: 2, ktvIdx: 3, day: -1, start: 720, rating: 5, comment: 'Nhân viên nhẹ nhàng với mẹ bầu.' },

      // SV-05 (Phục hồi da nhạy cảm) -> ONLY 3 reviews (demonstrates BR-08 "Chưa đủ đánh giá"!)
      { svcIdx: 4, custIdx: 2, ktvIdx: 1, day: -7, start: 600, rating: 5, comment: 'Rất dịu nhẹ cho da nhạy cảm, không châm chích.' },
      { svcIdx: 4, custIdx: 3, ktvIdx: 1, day: -4, start: 660, rating: 5, comment: 'Da bớt ửng đỏ rõ rệt sau 1 buổi.' },
      { svcIdx: 4, custIdx: 2, ktvIdx: 4, day: -2, start: 780, rating: 5, comment: 'An toàn cho bà bầu.' },

      // SV-10 (Cổ vai gáy) -> ONLY 2 reviews (BR-08)
      { svcIdx: 9, custIdx: 1, ktvIdx: 2, day: -5, start: 540, rating: 5, comment: 'Đỡ đau mỏi cổ vai gáy ngay buổi đầu.' },
      { svcIdx: 9, custIdx: 3, ktvIdx: 2, day: -2, start: 630, rating: 4, comment: 'Ấn huyệt đúng điểm đau, rất thích.' }
    ];

    let seq = 1;
    let lowReviewApptCode = '';
    const seededPaidIds = [];

    for (const r of pastReviews) {
      const svc = services[r.svcIdx];
      const svcId = serviceIds[r.svcIdx];
      const custId = custIds[r.custIdx];
      const ktvId = ktvIds[r.ktvIdx];
      const roomId = roomIds[(seq - 1) % 4];
      const code = `SV-${localDateOffset(r.day).replace(/-/g, '').slice(2)}-${String(seq).padStart(3, '0')}`;
      const endMin = r.start + svc.duration;
      const blockEnd = endMin + 15;
      const depReq = svc.price >= 500000 ? Math.round(svc.price * 0.3) : 0;
      const rem = svc.price - depReq;
      const mode = depReq > 0 ? 'DEPOSIT_30' : 'COUNTER';
      const ts = localDatetimeOffset(r.day * 24);

      const apptId = insertAppt.run(
        code, custId, svcId, ktvId, roomId,
        localDateOffset(r.day), r.start, endMin, blockEnd, 'PAID',
        'STANDARD', null, svc.price, depReq, depReq,
        0, 0, mode, null,
        JSON.stringify({ skinType: 'normal', allergies: '', isPregnant: false, medications: '', consentGiven: true }),
        1, 'Đã xác nhận an toàn trước buổi', 'Thực hiện đúng phác đồ',
        ts, ts, ts, ts
      ).lastInsertRowid;

      if (depReq > 0) {
        insertPayment.run(apptId, null, 'DEPOSIT', depReq, 'VIETQR', code, rec1Id, ts, 'Cọc 30% qua VietQR');
      }
      insertPayment.run(apptId, null, 'REMAINING', rem, 'CASH', code, rec1Id, ts, 'Thanh toán phần còn lại tại quầy');
      insertReview.run(apptId, custId, svcId, ktvId, r.rating, r.comment, ts);

      if (r.rating < 3) lowReviewApptCode = code;
      seededPaidIds.push({ apptId, code, custId, svcId, ktvId });
      seq++;
    }

    // Recompute service avg_rating & review_count
    db.exec(`
      UPDATE services SET
        review_count = (SELECT COUNT(*) FROM reviews WHERE reviews.service_id = services.id AND reviews.is_hidden = 0),
        avg_rating = COALESCE((SELECT ROUND(AVG(rating), 2) FROM reviews WHERE reviews.service_id = services.id AND reviews.is_hidden = 0), 0)
    `);

    // Seed active today/tomorrow appointments for live demo across all roles!
    const today = localDateOffset(0);
    const tomorrow = localDateOffset(1);
    const future2 = localDateOffset(2);

    // 1) COMPLETED appointment for khach@senvietspa.vn waiting for Customer Confirm & Review!
    const completedSvc = services[0];
    const completedId = insertAppt.run(
      `SV-TODAY-101`, custIds[0], serviceIds[0], ktvIds[0], roomIds[0],
      today, 540, 600, 615, 'COMPLETED',
      'STANDARD', null, completedSvc.price, 240000, 240000,
      560000, 0, 'DEPOSIT_30', null,
      JSON.stringify({ skinType: 'oily', allergies: 'Không', isPregnant: false, medications: '', consentGiven: true }),
      1, 'Da dầu nhẹ vùng chữ T, đủ điều kiện thực hiện', 'Đã điện di HA & mặt nạ sen tươi',
      localDatetimeOffset(-1), null, null, localDatetimeOffset(-24)
    ).lastInsertRowid;
    insertPayment.run(completedId, null, 'DEPOSIT', 240000, 'VIETQR', 'SV-TODAY-101', rec1Id, localDatetimeOffset(-20), 'Đã nhận cọc 30%');

    // 2) CHECKED_IN appointment ready for KTV1 (ktv1@senvietspa.vn) to confirm safety & start!
    const checkedInId = insertAppt.run(
      `SV-TODAY-102`, custIds[3], serviceIds[5], ktvIds[0], roomIds[1],
      today, 630, 675, 690, 'CHECKED_IN',
      'STANDARD', null, services[5].price, 195000, 195000,
      455000, 0, 'DEPOSIT_30', null,
      JSON.stringify({ skinType: 'dry', allergies: 'Không', isPregnant: false, medications: 'Đang dùng Retinol 0.5%', consentGiven: true }),
      0, '', '',
      null, null, null, localDatetimeOffset(-18)
    ).lastInsertRowid;
    insertPayment.run(checkedInId, null, 'DEPOSIT', 195000, 'VIETQR', 'SV-TODAY-102', rec1Id, localDatetimeOffset(-15), 'Đã nhận cọc 30%');

    // 3) HOLD appointment awaiting Receptionist deposit confirmation (240.000đ)
    insertAppt.run(
      `SV-TODAY-103`, custIds[0], serviceIds[0], ktvIds[1], roomIds[2],
      tomorrow, 600, 660, 675, 'HOLD',
      'STANDARD', null, 800000, 240000, 0,
      800000, 0, 'DEPOSIT_30', localDatetimeOffset(0.25),
      JSON.stringify({ skinType: 'oily', allergies: 'Không', isPregnant: false, medications: '', consentGiven: true }),
      0, '', '',
      null, null, null, localDatetimeOffset(0)
    );

    // 4) CONFIRMED appointment for tomorrow ready for check-in / cancel demo
    const confId = insertAppt.run(
      `SV-TOMO-104`, custIds[0], serviceIds[2], ktvIds[5], roomIds[3],
      tomorrow, 840, 890, 905, 'CONFIRMED',
      'STANDARD', null, services[2].price, 0, 0,
      services[2].price, 0, 'COUNTER', null,
      JSON.stringify({ skinType: 'oily', allergies: 'Không', isPregnant: false, medications: '', consentGiven: true }),
      0, '', '',
      null, null, null, localDatetimeOffset(-3)
    ).lastInsertRowid;

    // 5) CONFIRMED high-value appointment >24h away (good for BR-03 cancel demo)
    const conf2Id = insertAppt.run(
      `SV-FUT-105`, custIds[2], serviceIds[11], ktvIds[3], roomIds[0],
      future2, 600, 660, 675, 'CONFIRMED',
      'STANDARD', null, services[11].price, 186000, 186000,
      434000, 0, 'DEPOSIT_30', null,
      JSON.stringify({ skinType: 'sensitive', allergies: 'BHA', isPregnant: true, medications: 'Vitamin bầu', consentGiven: true }),
      0, '', '',
      null, null, null, localDatetimeOffset(-5)
    ).lastInsertRowid;
    insertPayment.run(conf2Id, null, 'DEPOSIT', 186000, 'VIETQR', 'SV-FUT-105', rec2Id, localDatetimeOffset(-4), 'Đã nhận cọc 30%');

    // 6) Seed 1 sample Complaint (Phase 2) linked to one of custIds[0]'s recent paid appointments
    const targetPaid = seededPaidIds[0];
    db.prepare(`
      INSERT INTO complaints (
        ticket_code, appointment_id, customer_id, created_by, description, severity,
        status, original_technician_id, inspector_technician_id, first_responded_at, created_at
      ) VALUES (?, ?, ?, ?, ?, 'LOW', 'INSPECTING', ?, ?, ?, ?)
    `).run(
      'KN-2026-001',
      targetPaid.apptId,
      targetPaid.custId,
      targetPaid.custId,
      'Sau buổi chăm sóc da, vùng má hơi ửng nhẹ vào sáng hôm sau, mong spa kiểm tra lại giúp.',
      targetPaid.ktvId,
      ktvIds[1], // Different KTV per BR-09!
      localDatetimeOffset(-10),
      localDatetimeOffset(-12)
    );

    // 7) Seed Notifications (including <3 star alert for Admin + new booking alert for Receptionist)
    const insertNotif = db.prepare(`
      INSERT INTO notifications (channel, recipient_role, recipient_user_id, title, message, booking_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertNotif.run(
      'INTERNAL',
      'ADMIN',
      null,
      'Cảnh báo đánh giá thấp (2 sao)',
      `Lịch hẹn ${lowReviewApptCode} nhận đánh giá 2/5 sao cho dịch vụ Trị mụn chuẩn y khoa Sen Việt. Vui lòng kiểm tra và phản hồi.`,
      lowReviewApptCode,
      localDatetimeOffset(-70)
    );
    insertNotif.run(
      'INTERNAL',
      'RECEPTIONIST',
      null,
      'Có lịch giữ chỗ chờ xác nhận cọc',
      'Khách Nguyễn Văn J vừa giữ chỗ lịch SV-TODAY-103 (Chăm sóc da chuyên sâu - Cọc 240.000đ).',
      'SV-TODAY-103',
      localDatetimeOffset(0)
    );
    insertNotif.run(
      'CUSTOMER_REMINDER',
      'CUSTOMER',
      custIds[0],
      'Nhắc lịch hẹn sắp tới',
      `Bạn có lịch hẹn SV-TOMO-104 (Thanh lọc da dầu & Se khít lỗ chân lông) vào ngày ${tomorrow} lúc 14:00.`,
      'SV-TOMO-104',
      localDatetimeOffset(-1)
    );

    // 8) Seed Audit Logs
    const insertAudit = db.prepare(`
      INSERT INTO audit_logs (actor_id, actor_name, actor_role, action, entity_type, entity_id, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertAudit.run(adminId, 'Nguyễn Văn A (Chủ Spa)', 'ADMIN', 'SEED_SYSTEM', 'SYSTEM', 'INIT', JSON.stringify({ note: 'Khởi tạo dữ liệu mẫu Sen Việt Spa' }), localDatetimeOffset(-240));
    insertAudit.run(rec1Id, 'Nguyễn Văn B', 'RECEPTIONIST', 'CONFIRM_DEPOSIT', 'APPOINTMENT', 'SV-TODAY-101', JSON.stringify({ amount: 240000 }), localDatetimeOffset(-20));
    insertAudit.run(rec1Id, 'Nguyễn Văn B', 'RECEPTIONIST', 'CHECK_IN', 'APPOINTMENT', 'SV-TODAY-102', JSON.stringify({ status: 'CHECKED_IN' }), localDatetimeOffset(-1));

    return { seeded: true, message: 'Seeded Sen Việt Spa database successfully' };
  });
}

// Allow running directly: node src/db/seed.js [--reset]
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const forceReset = process.argv.includes('--reset');
  const res = ensureSeeded({ forceReset });
  console.log(res.message);
}
