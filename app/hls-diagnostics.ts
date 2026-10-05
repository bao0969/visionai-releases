// Fixed categories only: event payloads may contain signed media URLs.
export function createHlsDiagnostics() {
  return { fragments: 0, lastFragmentAt: null as number | null,
    fatal: 0, nonfatal: 0, network: 0, media: 0, other: 0,
    stalled: 0, nudged: 0, seekHole: 0, append: 0, parsing: 0, detailOther: 0 };
}
export function recordHlsIssue(state: ReturnType<typeof createHlsDiagnostics>, issue: { fatal?: boolean; type?: string; details?: string }) {
  if (issue.fatal) state.fatal += 1;
  else state.nonfatal += 1;
  if (issue.type === 'networkError') state.network += 1;
  else if (issue.type === 'mediaError') state.media += 1;
  else state.other += 1;
  // Allowlist from hls.js 1.6.15 ErrorDetails; never retain raw details.
  switch (issue.details) {
    case 'bufferStalledError': state.stalled += 1; break;
    case 'bufferNudgeOnStall': state.nudged += 1; break;
    case 'bufferSeekOverHole': state.seekHole += 1; break;
    case 'bufferAppendError':
    case 'bufferAppendingError': state.append += 1; break;
    case 'fragParsingError': state.parsing += 1; break;
    default: state.detailOther += 1;
  }
}
export function describeHlsDiagnostics(state: ReturnType<typeof createHlsDiagnostics>, now: number) {
  const age = state.lastFragmentAt === null ? 'chưa có' : `${Math.max(0, (now - state.lastFragmentAt) / 1000).toFixed(1)}s`;
  return `HLS đoạn ${state.fragments} · đoạn cuối ${age} · lỗi fatal ${state.fatal}/nonfatal ${state.nonfatal} (network ${state.network},media ${state.media},khác ${state.other})`
    + ` · chi tiết stalled ${state.stalled},nudge ${state.nudged},hole ${state.seekHole},append ${state.append},parse ${state.parsing},khác ${state.detailOther}`;
}
