import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPerfWindow,
  describeBudget,
  MIN_BUDGET_SAMPLES,
  PERF_STAGES,
  type CycleSample,
} from './budget.ts';

function sample(overrides: Partial<CycleSample> = {}): CycleSample {
  return {
    cycle: 100, capture: 5, quality: 2, inference: 60, decode: 10, decide: 3, draw: 8,
    ...overrides,
  };
}

function fill(window: ReturnType<typeof createPerfWindow>, count: number, overrides: Partial<CycleSample> = {}) {
  for (let index = 0; index < count; index += 1) window.push(sample(overrides));
}

test('chưa đủ mẫu thì không kết luận, vì p95 của vài mẫu không nói lên gì', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES - 1, { cycle: 5_000, inference: 4_000 });

  const verdict = window.evaluate();
  assert.equal(verdict.status, 'measuring');
  assert.deepEqual(verdict.breaches, [], 'chưa đủ mẫu thì không được tuyên bố vi phạm');
  assert.match(describeBudget(verdict), /Đang đo/);
});

test('một lần khựng không bị trung bình làm biến mất', () => {
  const window = createPerfWindow();
  // Đúng tình huống mà số trung bình che đi: rất nhiều chu kỳ nhanh, một lần
  // đứng hình hai giây - và cái người trực nhìn thấy chính là lần đứng hình đó.
  fill(window, 39, { cycle: 40 });
  window.push(sample({ cycle: 2_000 }));

  const stats = window.stats();
  assert.equal(stats.cycle.p50, 40, 'phân vị 50 vẫn phản ánh chu kỳ điển hình');
  assert.equal(stats.cycle.max, 2_000, 'lần khựng vẫn còn nguyên trong số liệu');
  // Trung bình của 39 chu kỳ 40ms và một chu kỳ 2000ms là 89ms - lọt ngân sách.
  const mean = (39 * 40 + 2_000) / 40;
  assert.ok(mean < 220, 'tiền đề của test: số trung bình sẽ báo là đạt');
});

test('kết luận nêu đích danh giai đoạn vượt ngân sách', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES + 10, { inference: 320 });

  const verdict = window.evaluate();
  assert.equal(verdict.status, 'over');
  assert.equal(verdict.breaches.length, 1);
  assert.equal(verdict.breaches[0].stage, 'inference');
  assert.equal(verdict.breaches[0].p95, 320);
  assert.equal(verdict.breaches[0].ceiling, 140);

  const text = describeBudget(verdict);
  // "Chậm" không hành động được; "suy luận p95 320ms > 140ms" thì có.
  assert.match(text, /Vượt ngân sách/);
  assert.match(text, /suy luận p95 320ms > 140ms/);
});

test('mọi giai đoạn đều được đo, kể cả giai đoạn không có trần', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES, { capture: 77 });

  const verdict = window.evaluate();
  assert.equal(verdict.status, 'within', 'giai đoạn không có trần thì không thể làm hỏng kết luận');
  assert.equal(verdict.stages.capture.p95, 77, 'nhưng vẫn phải được đo và báo ra');
  for (const stage of PERF_STAGES) {
    assert.ok(verdict.stages[stage].p95 >= verdict.stages[stage].p50, `${stage}: p95 phải >= p50`);
    assert.ok(verdict.stages[stage].max >= verdict.stages[stage].p95, `${stage}: max phải >= p95`);
  }
});

test('nhiều giai đoạn cùng vượt thì nêu đủ, không chỉ nêu một', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES, { inference: 300, draw: 90, cycle: 500 });

  const verdict = window.evaluate();
  const stages = verdict.breaches.map((breach) => breach.stage).sort();
  assert.deepEqual(stages, ['cycle', 'draw', 'inference']);
});

test('cửa sổ có giới hạn: máy hồi phục thì kết luận cũng hồi phục', () => {
  const window = createPerfWindow(40);
  fill(window, 40, { inference: 400 });
  assert.equal(window.evaluate().status, 'over');

  // Máy khỏe lại - trạng thái cũ phải trôi ra khỏi cửa sổ, nếu không thì một lúc
  // quá tải sẽ đánh dấu cả phiên làm việc là hỏng.
  fill(window, 40, { inference: 60 });
  assert.equal(window.samples(), 40, 'cửa sổ không được phình ra');
  assert.equal(window.evaluate().status, 'within');
});

test('cửa sổ chạy dài không phình bộ nhớ', () => {
  const window = createPerfWindow(120);
  for (let index = 0; index < 50_000; index += 1) window.push(sample({ cycle: index % 200 }));
  assert.equal(window.samples(), 120);
});

test('ngân sách tuỳ chỉnh được dùng thay cho mặc định', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES, { inference: 60 });
  assert.equal(window.evaluate().status, 'within');
  assert.equal(window.evaluate({ inference: 50 }).status, 'over');
});

test('reset đưa về trạng thái chưa đo', () => {
  const window = createPerfWindow();
  fill(window, MIN_BUDGET_SAMPLES);
  window.reset();
  assert.equal(window.samples(), 0);
  assert.equal(window.evaluate().status, 'measuring');
});

test('phân vị là giá trị đã đo thật, không phải nội suy', () => {
  const window = createPerfWindow();
  // Mỗi chu kỳ một giá trị riêng biệt; p50 và p95 phải là một trong số đó.
  for (let index = 1; index <= 100; index += 1) window.push(sample({ cycle: index }));
  const stats = window.stats();
  assert.ok(Number.isInteger(stats.cycle.p50), `p50 nội suy: ${stats.cycle.p50}`);
  assert.equal(stats.cycle.p50, 50);
  assert.equal(stats.cycle.p95, 95);
  assert.equal(stats.cycle.max, 100);
});
