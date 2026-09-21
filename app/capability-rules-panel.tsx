'use client';

/**
 * What the system can and cannot decide, stated to the operator in the UI.
 *
 * Lifted out of app/page.tsx unchanged. This panel is the visible half of
 * lib/ai/behavior-capabilities.ts: the behaviours listed as "không khả dụng"
 * are the ones that fail closed there, and the closing sentence is the promise
 * that no alert is ever produced for them. Edit this list only when a model
 * actually ships or is actually withdrawn — a chip here that the engine cannot
 * back is a lie to the person watching the screen.
 *
 * The crowd threshold is read from `DEFAULT_DECISION_OPTIONS`, the same object
 * the live loop passes to `evaluateFrame`. Not a copy of it, and not a constant
 * that happens to hold the same number: the chip shows the value that fires the
 * alert, or it shows nothing at all.
 *
 * Presentational: no hooks, no state, no props.
 */

import { DEFAULT_DECISION_OPTIONS } from '../lib/ai/decision-engine.ts';

export default function CapabilityRulesPanel() {
  return (
    <div className="rules-panel">
      <div className="rules-heading"><div><p className="eyebrow">QUY TẮC THỰC TẾ</p><h2>Khả năng hiện tại</h2></div><span>TRẠNG THÁI THẬT</span></div>
      <div className="rule-chips">
        <span>Ngồi cầm điện thoại</span><span>Dao · detector riêng</span>
        <span>Đấm / tát / bạo lực · không khả dụng</span><span>Cầm vũ khí · không khả dụng</span>
        <span>Che mặt · chưa có detector</span><span>Đông người ≥ {DEFAULT_DECISION_OPTIONS.crowdPersonThreshold}</span>
        <span>Camera bị che / lóa</span><span>Xâm nhập vùng cấm</span><span>Vùng mù CSI</span><span>Mất camera</span>
      </div>
      <p>Hệ thống không tạo cảnh báo cho hành vi chưa có model production hợp lệ.</p>
    </div>
  );
}
