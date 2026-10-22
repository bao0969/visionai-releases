import { isMachineErrorText, operatorMessage } from './inference-error.ts';

/**
 * Errors thrown by VisionAI Desktop reach the page through Electron IPC, which
 * wraps them as "Error invoking remote method 'onvif:add': Error: <message>".
 * The main process already writes the message in Vietnamese and redacts camera
 * credentials, but it often ends with the ONVIF library's or FFmpeg's English
 * text after a colon. operatorMessage() then rejected the whole line, so a wrong
 * camera password read as "Không thêm được camera ONVIF." with no reason.
 */
const IPC_PREFIX = /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/;

/** The library text that says the camera refused the account, in any wording seen from ONVIF/RTSP devices. */
const REFUSED_LOGIN = /not\s*authori[sz]ed|unauthori[sz]ed|\b401\b|authority failure|wrong (user|password)|invalid (user|password|credentials)|sender not authorized|ter:NotAuthorized/i;
const UNREACHABLE = /ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|timed? ?out|socket hang up/i;

export function desktopErrorMessage(reason: unknown, fallback: string): string {
  const raw = reason instanceof Error ? reason.message.trim() : '';
  const message = raw.replace(IPC_PREFIX, '').trim();
  // "Không đăng nhập được camera ONVIF: <library text>": keep the sentence the
  // main process wrote, and say what the library text means when it is known.
  const colon = message.indexOf(': ');
  const lead = colon > 0 ? message.slice(0, colon) : '';
  const detail = colon > 0 ? message.slice(colon + 2) : message;
  const meaning = REFUSED_LOGIN.test(detail)
    ? 'Camera từ chối tài khoản hoặc mật khẩu.'
    : UNREACHABLE.test(detail)
      ? 'Không liên lạc được với camera qua mạng.'
      : '';
  const leadReadable = Boolean(lead) && !isMachineErrorText(lead);
  if (leadReadable && meaning) return `${lead}: ${meaning}`;
  if (message && !isMachineErrorText(message)) return message;
  if (leadReadable) return `${lead}.`;
  return meaning || operatorMessage(reason, fallback);
}
