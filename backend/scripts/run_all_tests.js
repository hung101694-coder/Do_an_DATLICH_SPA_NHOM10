import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');

const suites = [
  'scripts/poc_test.js',
  'scripts/p0_3_4_test.js',
  'scripts/fix_report_test.js',
  'scripts/health_leak_test.js',
  'scripts/audit_26_fixes_test.js'
];

console.log(`Chạy tổng cộng ${suites.length} bộ kiểm thử tự động Sen Việt Spa...\n`);

for (const scriptRel of suites) {
  console.log(`------------------------------------------------------------`);
  console.log(`▶ Đang chạy: ${scriptRel}`);
  console.log(`------------------------------------------------------------`);
  const res = spawnSync(process.execPath, [scriptRel], {
    cwd: backendDir,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'test' }
  });
  if (res.status !== 0) {
    console.error(`\n✗ Thất bại tại bộ kiểm thử: ${scriptRel} (exit code ${res.status})`);
    process.exit(res.status || 1);
  }
}

console.log(`\n============================================================`);
console.log(`✓ TẤT CẢ ${suites.length}/${suites.length} BỘ KIỂM THỬ ĐỀU XANH SẠCH 100%!`);
console.log(`============================================================`);
