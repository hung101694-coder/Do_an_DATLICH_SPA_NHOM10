-- Sen Việt Spa Database Schema (SQLite / node:sqlite)

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'RECEPTIONIST', 'TECHNICIAN', 'ADMIN')),
  is_active INTEGER NOT NULL DEFAULT 1,
  specialty TEXT DEFAULT '',
  avatar_color TEXT DEFAULT '#2D6A4F',
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS customer_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  skin_type TEXT DEFAULT 'normal',
  allergies TEXT DEFAULT '',
  is_pregnant INTEGER NOT NULL DEFAULT 0,
  medications TEXT DEFAULT '',
  health_notes TEXT DEFAULT '',
  consent_given INTEGER NOT NULL DEFAULT 0,
  consent_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  benefits TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL,
  price INTEGER NOT NULL,
  room_type TEXT NOT NULL DEFAULT 'SINGLE' CHECK (room_type IN ('SINGLE', 'DOUBLE')),
  suitable_skin_types TEXT NOT NULL DEFAULT '[]',
  target_goals TEXT NOT NULL DEFAULT '[]',
  contraindications TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  avg_rating REAL NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  room_type TEXT NOT NULL DEFAULT 'SINGLE' CHECK (room_type IN ('SINGLE', 'DOUBLE')),
  capacity INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS technician_skills (
  technician_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  PRIMARY KEY (technician_id, service_id)
);

CREATE TABLE IF NOT EXISTS technician_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  technician_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (technician_id, day_of_week)
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS consultation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  answers_json TEXT NOT NULL,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  recommendations_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  total_sessions INTEGER NOT NULL,
  original_price INTEGER NOT NULL,
  package_price INTEGER NOT NULL,
  validity_months INTEGER NOT NULL DEFAULT 6,
  allow_installments INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customer_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_code TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE RESTRICT,
  payment_plan TEXT NOT NULL CHECK (payment_plan IN ('ONE_TIME', 'INSTALLMENT_3')),
  total_sessions INTEGER NOT NULL,
  remaining_sessions INTEGER NOT NULL,
  total_price INTEGER NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  purchased_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED', 'TERMINATED', 'EXPIRED'))
);

CREATE TABLE IF NOT EXISTS package_installments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_package_id INTEGER NOT NULL REFERENCES customer_packages(id) ON DELETE CASCADE,
  installment_no INTEGER NOT NULL,
  percent INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  due_before_session INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'CANCELLED')),
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_code TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  technician_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT,
  appointment_date TEXT NOT NULL,
  start_minute INTEGER NOT NULL,
  end_minute INTEGER NOT NULL,
  blocked_end_minute INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'HOLD',
    'EXPIRED',
    'CONFIRMED',
    'CHECKED_IN',
    'IN_PROGRESS',
    'COMPLETED',
    'CUSTOMER_CONFIRMED',
    'PAID',
    'CANCELLED',
    'NO_SHOW'
  )),
  appointment_type TEXT NOT NULL DEFAULT 'STANDARD' CHECK (appointment_type IN ('STANDARD', 'PACKAGE_SESSION', 'WARRANTY')),
  customer_package_id INTEGER REFERENCES customer_packages(id) ON DELETE SET NULL,
  complaint_id INTEGER,
  total_amount INTEGER NOT NULL,
  deposit_required INTEGER NOT NULL DEFAULT 0,
  deposit_paid INTEGER NOT NULL DEFAULT 0,
  remaining_amount INTEGER NOT NULL DEFAULT 0,
  refund_amount INTEGER NOT NULL DEFAULT 0,
  max_refund_cap INTEGER,
  payment_mode TEXT NOT NULL DEFAULT 'COUNTER' CHECK (payment_mode IN ('COUNTER', 'DEPOSIT_30', 'PREPAY_100', 'PACKAGE', 'WARRANTY')),
  deposit_reported_at TEXT,
  hold_expires_at TEXT,
  health_declaration_json TEXT NOT NULL DEFAULT '{}',
  ktv_safety_confirmed INTEGER NOT NULL DEFAULT 0,
  ktv_safety_note TEXT DEFAULT '',
  ktv_rejected_or_swapped TEXT DEFAULT '',
  ktv_session_notes TEXT DEFAULT '',
  cancel_reason TEXT DEFAULT '',
  cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cancelled_at TEXT,
  completed_at TEXT,
  customer_confirmed_at TEXT,
  paid_at TEXT,
  reminded_24h INTEGER NOT NULL DEFAULT 0,
  reminded_2h INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_appointments_date_status ON appointments(appointment_date, status);
CREATE INDEX IF NOT EXISTS idx_appointments_tech_date ON appointments(technician_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_room_date ON appointments(room_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_customer ON appointments(customer_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE CASCADE,
  customer_package_id INTEGER REFERENCES customer_packages(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'PREPAY', 'REMAINING', 'REFUND', 'PACKAGE_PAYMENT')),
  amount INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'VIETQR',
  reference_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED')),
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at TEXT,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  technician_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  is_hidden INTEGER NOT NULL DEFAULT 0,
  hidden_reason TEXT DEFAULT '',
  hidden_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  hidden_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
  customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH')),
  photo_url TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'INSPECTING', 'APPROVED', 'WARRANTY_BOOKED', 'RESOLVED', 'REJECTED')),
  original_technician_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  inspector_technician_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  inspection_notes TEXT DEFAULT '',
  resolution_type TEXT DEFAULT '' CHECK (resolution_type IN ('', 'REDO_FREE', 'GIFT_SESSION', 'PARTIAL_REFUND', 'REJECT')),
  resolution_note TEXT DEFAULT '',
  extra_cost INTEGER NOT NULL DEFAULT 0,
  warranty_appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  customer_confirmed INTEGER NOT NULL DEFAULT 0,
  customer_confirmed_at TEXT,
  first_responded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  CHECK (inspector_technician_id IS NULL OR inspector_technician_id <> original_technician_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'Hệ thống',
  actor_role TEXT NOT NULL DEFAULT 'SYSTEM',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL DEFAULT 'INTERNAL' CHECK (channel IN ('INTERNAL', 'TELEGRAM', 'CUSTOMER_REMINDER')),
  recipient_role TEXT NOT NULL DEFAULT 'ALL',
  recipient_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  booking_code TEXT DEFAULT '',
  telegram_sent INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- P-02: Bổ sung Index cho các bảng truy vấn tần suất cao (polling, thanh toán, đánh giá, khiếu nại, gói)
CREATE INDEX IF NOT EXISTS idx_appointments_pkg ON appointments(customer_package_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(recipient_user_id, is_read, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_role_read ON notifications(recipient_role, is_read, id DESC);
CREATE INDEX IF NOT EXISTS idx_payments_appt_status ON payments(appointment_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_pkg_status ON payments(customer_package_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_confirmed_at ON payments(status, confirmed_at);
CREATE INDEX IF NOT EXISTS idx_reviews_service_hidden ON reviews(service_id, is_hidden);
CREATE INDEX IF NOT EXISTS idx_reviews_tech_hidden ON reviews(technician_id, is_hidden);
CREATE INDEX IF NOT EXISTS idx_complaints_customer ON complaints(customer_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_inspector ON complaints(inspector_technician_id, status);
CREATE INDEX IF NOT EXISTS idx_complaints_appt ON complaints(appointment_id);
CREATE INDEX IF NOT EXISTS idx_pkg_installments_cp ON package_installments(customer_package_id, installment_no);
CREATE INDEX IF NOT EXISTS idx_customer_packages_cust ON customer_packages(customer_id, status);
