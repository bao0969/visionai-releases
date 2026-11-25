/**
 * Prove a Turso database can actually run this application, before a deployment
 * depends on it.
 *
 * Two things are checked, in order, because they fail differently. First the
 * real migrations — imported from the stores, not copied, so this cannot drift
 * from what production runs. Then the SQL shapes the application relies on,
 * which are listed and tested in lib/db/sql-compat.ts.
 *
 * The reason to check at all is the failure mode. If something is unsupported,
 * nothing announces it: the first request after a deploy throws inside a lazy
 * initialiser, the endpoint answers 503, and the feature is simply gone until
 * somebody reads a log.
 *
 * Usage. The credentials stay on your machine and nothing here prints them:
 *
 *   TURSO_DATABASE_URL=libsql://your-db.turso.io \
 *   TURSO_AUTH_TOKEN=... \
 *   pnpm run doctor:turso
 *
 * Exit code 1 when anything the application needs does not work, so this can
 * gate a deployment rather than be read and forgotten.
 */

import { createDatabaseAdapter, type DatabaseAdapter } from '../lib/db/adapter.ts';
import { redactSecrets } from '../lib/redact.ts';
import { dropProbeTable, runCompatibilityChecks } from '../lib/db/sql-compat.ts';
import { migrateAlertHistory } from '../lib/alert-history/store.ts';
import { migrateVideoEvents } from '../lib/video-search/event-store.ts';
import { ensureLoginThrottleSchema } from '../lib/auth/login-throttle.ts';
import { ensureRateLimitSchema } from '../lib/http/shared-rate-limit.ts';
import { migrateVoiceStore } from '../lib/voice/voice-store.ts';
import { migrateKnownPeople } from '../lib/known-people/store.ts';
import { migrateMessengerStore } from '../lib/messenger/store.ts';

type Migration = Readonly<{ name: string; feature: string; run: (db: DatabaseAdapter) => Promise<void> }>;

const MIGRATIONS: readonly Migration[] = [
  { name: 'Lịch sử cảnh báo', feature: '/api/alerts', run: migrateAlertHistory },
  { name: 'Sự kiện video', feature: '/api/video-events/*, /api/video-search', run: migrateVideoEvents },
  { name: 'Chặn đăng nhập sai', feature: '/api/auth/login', run: ensureLoginThrottleSchema },
  { name: 'Giới hạn gửi Telegram', feature: '/api/alerts/notify', run: ensureRateLimitSchema },
  { name: 'Kho thoại', feature: 'Voice AI', run: migrateVoiceStore },
  { name: 'Người quen (khuôn mặt)', feature: '/api/known-people', run: migrateKnownPeople },
  { name: 'Ghép nối Messenger', feature: '/api/messenger', run: migrateMessengerStore },
];

/**
 * The adapter keeps third-party text out of its message on purpose — that
 * message is allowed to reach a response body — and puts the detail on `cause`.
 * Here the detail is the whole point: "Remote Turso query failed" cannot tell a
 * typo in the URL from a rejected token from an unsupported statement. It is
 * still passed through the redactor, because a terminal is something people
 * paste into issues.
 */
function explain(error: unknown, token: string | undefined): string {
  let full: string;
  if (error instanceof Error) {
    const cause = error.cause;
    const detail = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
    full = detail ? `${error.message} (${detail})` : error.message;
  } else if (typeof error === 'string') {
    full = error;
  } else {
    full = 'Lỗi Turso không xác định.';
  }
  return redactSecrets(full, [token, process.env.TURSO_DATABASE_URL]);
}

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

async function main() {
  const url = process.env.TURSO_DATABASE_URL?.trim();
  const token = process.env.TURSO_AUTH_TOKEN?.trim();
  if (!url || !token) {
    fail(
      'Chưa có TURSO_DATABASE_URL và TURSO_AUTH_TOKEN trong môi trường.\n'
      + '  Tạo database ở https://turso.tech rồi chạy lại, ví dụ:\n'
      + '    TURSO_DATABASE_URL=libsql://ten-db.turso.io TURSO_AUTH_TOKEN=... pnpm run doctor:turso',
    );
  }

  let database: DatabaseAdapter;
  try {
    // Only the two values the adapter reads are passed in, so this check cannot
    // accidentally be testing something the deployment will not have.
    database = createDatabaseAdapter({
      localFilename: ':memory:',
      environment: { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: token },
    });
  } catch (error) {
    fail(`Không khởi tạo được kết nối: ${explain(error, token)}`);
  }
  if (database.kind !== 'turso') {
    fail(`Đang dùng kho "${database.kind}" chứ không phải Turso. Kiểm tra lại hai biến môi trường.`);
  }

  // The host is worth showing and is not a secret; the token is neither printed
  // nor logged anywhere in this script.
  console.log(`Kiểm tra database Turso: ${new URL(url).host}\n`);

  let failures = 0;
  try {
    console.log('Migration (chạy đúng thứ production chạy):');
    for (const migration of MIGRATIONS) {
      try {
        await migration.run(database);
        console.log(`  ✓ ${migration.name}`);
      } catch (error) {
        failures += 1;
        console.log(`  ✖ ${migration.name}`);
        console.log(`      ảnh hưởng: ${migration.feature}`);
        console.log(`      lý do: ${explain(error, token)}`);
      }
    }

    console.log('\nCú pháp SQL mà ứng dụng phụ thuộc:');
    for (const result of await runCompatibilityChecks(database)) {
      if (result.ok) {
        console.log(`  ✓ ${result.check.name}`);
        continue;
      }
      failures += 1;
      console.log(`  ✖ ${result.check.name}`);
      console.log(`      ảnh hưởng: ${result.check.feature}`);
      console.log(`      lý do: ${explain(result.error, token)}`);
    }
  } finally {
    if (!await dropProbeTable(database)) {
      console.log('\n  (không xoá được bảng tạm visionai_doctor_probe; xoá tay cũng được, nó không ảnh hưởng gì)');
    }
    database.close();
  }

  if (failures) {
    console.error(`\n✖ ${failures} phép kiểm thất bại. Chưa nên trỏ production vào database này.\n`);
    process.exit(1);
  }
  console.log('\n✓ Tất cả đều đạt. Database này chạy được ứng dụng.');
  console.log('  Đặt đúng hai biến đó trong Vercel > Settings > Environment Variables rồi redeploy.');
  console.log('  Các bảng vừa tạo chính là bảng production sẽ dùng, không cần làm gì thêm.\n');
}

void main().catch((error: unknown) => {
  fail(explain(error, process.env.TURSO_AUTH_TOKEN?.trim()));
});
