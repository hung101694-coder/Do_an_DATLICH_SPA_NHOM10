// Nạp biến môi trường TRƯỚC mọi module khác (phải là import đầu tiên trong server.js).
// Ưu tiên backend/.env (không phụ thuộc thư mục đang chạy lệnh), sau đó mới tới .env ở thư mục hiện tại.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config(); // không ghi đè biến đã có

// Mặc định chạy theo múi giờ Việt Nam để khớp đồng hồ khách hàng & SQLite localtime trên VPS UTC
if (!process.env.TZ) {
  process.env.TZ = 'Asia/Ho_Chi_Minh';
}
