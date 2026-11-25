/** Text for the Messenger panel; separate so it can be unit tested. */

export const clock = (iso: string) => new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }).format(new Date(iso));

/** Messenger window as the operator needs it: can alerts reach me right now, and until when. */
export function describeWindow(status: Readonly<{ paired: boolean; windowEndsAt: string | null; recipientFrom: 'env' | 'pairing' | null }>, now = Date.now()): string {
  if (!status.paired) return 'Chưa có người nhận.';
  if (!status.windowEndsAt) {
    return status.recipientFrom === 'env'
      ? 'Người nhận đặt cố định trên máy chủ; không theo dõi được hạn 24 giờ.'
      : 'Chưa thấy tin nhắn nào của bạn tới Page.';
  }
  const left = Date.parse(status.windowEndsAt) - now;
  if (left <= 0) return 'Đã quá 24 giờ kể từ tin nhắn cuối của bạn tới Page: Messenger đang chặn cảnh báo. Nhắn Page một tin bất kỳ để nhận lại.';
  const hours = Math.floor(left / 3_600_000), minutes = Math.floor((left % 3_600_000) / 60_000);
  return `Nhận được cảnh báo đến ${clock(status.windowEndsAt)} (còn ${hours} giờ ${minutes} phút). Nhắn Page một tin bất kỳ để gia hạn thêm 24 giờ.`;
}

