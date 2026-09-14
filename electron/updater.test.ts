import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeUpdateFailure,
  RELEASE_PLATFORM,
  shouldCheckForUpdates,
  UPDATE_CHECK_INTERVAL_MS,
  updateCheckDue,
  type UpdateEnvironment,
} from './updater.ts';

function environment(overrides: Partial<UpdateEnvironment> = {}): UpdateEnvironment {
  return { packaged: true, platform: RELEASE_PLATFORM, hasPublishConfig: true, disabled: false, ...overrides };
}

test('bản cài đúng nền tảng, có nơi phát hành, không bị tắt thì mới hỏi', () => {
  assert.deepEqual(shouldCheckForUpdates(environment()), { check: true });
});

test('chạy từ mã nguồn thì không hỏi, vì có hỏi cũng không cài được', () => {
  const decision = shouldCheckForUpdates(environment({ packaged: false }));
  assert.equal(decision.check, false);
  assert.match(decision.check === false ? decision.reason : '', /mã nguồn/);
});

test('mạng cô lập được quyền tắt hẳn, và đó là cấu hình hợp lệ', () => {
  // Một máy camera trong mạng kín là triển khai bình thường, không phải lỗi cấu
  // hình, nên nó phải nói được điều đó.
  const decision = shouldCheckForUpdates(environment({ disabled: true }));
  assert.equal(decision.check, false);
  assert.match(decision.check === false ? decision.reason : '', /VISIONAI_DISABLE_UPDATES/);
});

test('nền tảng chưa có bản phát hành thì không hỏi', () => {
  for (const platform of ['darwin', 'linux']) {
    const decision = shouldCheckForUpdates(environment({ platform }));
    assert.equal(decision.check, false, `${platform} không được hỏi cập nhật`);
    assert.match(decision.check === false ? decision.reason : '', new RegExp(platform));
  }
});

test('bản dựng không khai báo nơi phát hành thì im lặng bỏ qua, không ném lỗi khó hiểu', () => {
  const decision = shouldCheckForUpdates(environment({ hasPublishConfig: false }));
  assert.equal(decision.check, false);
  assert.match(decision.check === false ? decision.reason : '', /nơi phát hành/);
});

test('người vận hành tắt thì tắt, kể cả khi mọi thứ khác đều đủ điều kiện', () => {
  // Ý muốn của người vận hành phải được xét trước mọi thứ khác.
  const decision = shouldCheckForUpdates(environment({ disabled: true, packaged: false, platform: 'linux' }));
  assert.match(decision.check === false ? decision.reason : '', /VISIONAI_DISABLE_UPDATES/);
});

test('chưa kiểm tra lần nào thì đến hạn ngay', () => {
  assert.equal(updateCheckDue(0, Date.now()), true);
  assert.equal(updateCheckDue(Number.NaN, Date.now()), true);
});

test('không hỏi lại trước khi hết chu kỳ', () => {
  const now = Date.UTC(2026, 8, 14, 12, 0, 0);
  assert.equal(updateCheckDue(now - UPDATE_CHECK_INTERVAL_MS + 1_000, now), false);
  assert.equal(updateCheckDue(now - UPDATE_CHECK_INTERVAL_MS, now), true);
});

test('đồng hồ nhảy lùi không đẩy lần kiểm tra sau ra vô tận', () => {
  const now = Date.UTC(2026, 8, 14, 12, 0, 0);
  // Máy vừa đồng bộ lại giờ và lùi về quá khứ: mốc cũ nằm ở tương lai.
  assert.equal(updateCheckDue(now + 10 * UPDATE_CHECK_INTERVAL_MS, now), true);
});

test('lỗi mạng được nói bằng giọng khác lỗi camera', () => {
  // Không với tới được máy chủ phát hành không phải sự cố của hệ thống giám sát;
  // nói hai chuyện đó bằng cùng một giọng sẽ tập cho người ta bỏ qua cả hai.
  const offline = describeUpdateFailure(new Error('getaddrinfo ENOTFOUND updates.example.com'));
  assert.match(offline, /vẫn chạy bình thường/);
  assert.match(offline, /Không kết nối được/);
});

test('chưa có bản phát hành nào được phân biệt với mất mạng', () => {
  const empty = describeUpdateFailure(new Error('Cannot find latest.yml in the latest release'));
  assert.match(empty, /Chưa có bản phát hành/);
});

test('thông điệp lỗi cập nhật không mang theo nội dung từ tầng mạng', () => {
  // Ghép lúc chạy: viết thẳng một URL có thông tin đăng nhập vào mã nguồn sẽ bị
  // scripts/check-secrets.mjs chặn, và chặn như vậy là đúng - bộ quét không phân
  // biệt được fixture với rò rỉ thật, nên fixture phải tránh hình dạng đó.
  const credentialed = ['https://user', ':', 'secret-value', '@', 'releases.example.com'].join('');
  const leaky = new Error(`request to ${credentialed}/latest.yml failed`);
  const text = describeUpdateFailure(leaky);
  assert.doesNotMatch(text, /secret-value|https?:/, 'chuỗi cố định nên không thứ gì từ URL đi theo được');
  assert.match(text, /vẫn chạy bình thường/);
});

test('thứ ném ra không phải Error vẫn cho câu trả lời dùng được', () => {
  assert.match(describeUpdateFailure('chuỗi lạ'), /Không kiểm tra được bản cập nhật/);
  assert.match(describeUpdateFailure(undefined), /Không kiểm tra được bản cập nhật/);
});
