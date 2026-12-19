# Hệ thống Tư vấn và Đặt lịch Sen Việt Spa (Nhóm 10)

Ứng dụng web đầy đủ cho đề tài **"Xây dựng hệ thống tư vấn và đặt lịch SPA tích hợp đánh giá tư vấn dịch vụ tự động"** (bao gồm cả **Phase 1 MVP** và **Phase 2: Gói liệu trình & Khiếu nại/Bảo hành**).

## Kiến trúc công nghệ
- **Frontend**: ReactJS (Vite) + TailwindCSS v4 + Lucide Icons + Recharts
- **Backend**: Node.js (Express) + JWT + `bcryptjs` + `qrcode` (VietQR + fallback QR nội bộ)
- **Cơ sở dữ liệu**: SQLite tích hợp sẵn trong Node.js (`node:sqlite` với WAL mode & `BEGIN IMMEDIATE` transaction chống trùng lịch đồng thời)

## Hướng dẫn cài đặt & chạy

1. Cài đặt thư viện:
```bash
npm run install:all
```

2. Chạy chế độ phát triển (Backend `:4000` + Frontend `:5173`):
```bash
npm run dev
```

3. Tạo lại dữ liệu mẫu (nếu cần):
```bash
npm run seed:reset
```

4. Chạy bộ kiểm thử PoC tự động (FR-01..FR-14, NFR-01..NFR-07, BR-01..BR-10, 100 concurrent holds):
```bash
npm run test:poc
```

5. Build production và chạy 1 server duy nhất:
```bash
npm run build
npm start
```

## Tài khoản Demo (Mật khẩu chung: `123456`)
- **Chủ spa (Admin)**: `admin@senvietspa.vn`
- **Lễ tân**: `letan1@senvietspa.vn` / `letan2@senvietspa.vn`
- **Kỹ thuật viên (KTV)**: `ktv1@senvietspa.vn` .. `ktv6@senvietspa.vn`
- **Khách hàng**: `khach@senvietspa.vn` .. `khach4@senvietspa.vn`
Trang thai: Da dua len GitHub de nhom cung lam viec.