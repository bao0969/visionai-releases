// Fixed categories only: event payloads may contain signed media URLs.
export function createHlsDiagnostics() {
  return { fragments: 0, lastFragmentAt: null as number | null,
    fatal: 0, nonfatal: 0, network: 0, media: 0, other: 0 };
}
export function recordHlsIssue(state: ReturnType<typeof createHlsDiagnostics>, issue: { fatal?: boolean; type?: string }) {
  if (issue.fatal) state.fatal += 1;
  else state.nonfatal += 1;
  if (issue.type === 'networkError') state.network += 1;
  else if (issue.type === 'mediaError') state.media += 1;
  else state.other += 1;
}
export function describeHlsDiagnostics(state: ReturnType<typeof createHlsDiagnostics>, now: number) {
  const age = state.lastFragmentAt === null ? 'chưa có' : `${Math.max(0, (now - state.lastFragmentAt) / 1000).toFixed(1)}s`;
  return `HLS đoạn ${state.fragments} · đoạn cuối ${age} · lỗi fatal ${state.fatal}/nonfatal ${state.nonfatal} (network ${state.network},media ${state.media},khác ${state.other})`;
}
