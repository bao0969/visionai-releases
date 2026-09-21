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
 * The crowd threshold is imported rather than typed into the markup, but be
 * aware of what it is: `app/behavior.ts` holds the constant this chip shows,
 * while the alert actually fires on
 * `DEFAULT_DECISION_OPTIONS.crowdPersonThreshold` in lib/ai/decision-engine.ts.
 * Both are 4 today and neither reads the other, so changing one alone would put
 * a number on screen that no longer matches the one that alerts.
 *
 * Presentational: no hooks, no state, no props.
 */

import { CROWD_PERSON_THRESHOLD } from './behavior';

export default function CapabilityRulesPanel() {
  return (
    <div className="rules-panel">
      <div className="rules-heading"><div><p className="eyebrow">QUY TẮC THỰC TẾ</p><h2>Khả năng hiện tại</h2></div><span>TRẠNG THÁI THẬT</span></div>
      <div className="rule-chips">
        <span>Ngồi cầm điện thoại</span><span>Dao · detector riêng</span>
        <span>Đấm / tát / bạo lực · không khả dụng</span><span>Cầm vũ khí · không khả dụng</span>
        <span>Che mặt · chưa có detector</span><span>Đông người ≥ {CROWD_PERSON_THRESHOLD}</span>
        <span>Camera bị che / lóa</span><span>Xâm nhập vùng cấm</span><span>Vùng mù CSI</span><span>Mất camera</span>
      </div>
      <p>Hệ thống không tạo cảnh báo cho hành vi chưa có model production hợp lệ.</p>
    </div>
  );
}
