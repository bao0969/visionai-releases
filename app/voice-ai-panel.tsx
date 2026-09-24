'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { desktopBridge, type DesktopCamera, type PtzCapabilities, type PtzPreset } from './desktop-camera';
import { MicrophoneVoiceCapture, type MicrophoneState } from './microphone-voice';
import { VoiceCommandGuard } from '@/lib/voice/command-guard';
import { VoiceCameraActionService, type VoicePtzAdapter, type VoicePtzIntent } from '@/lib/voice/voice-camera-action';
import { operatorMessage } from './inference-error';

const currentTime = () => Date.now();

type Settings = { camera_id: string; enabled: boolean; voice_ptz_enabled: boolean; activation_mode: 'disabled' | 'wake_phrase' | 'push_to_talk'; wake_phrase: string; language: string; stt_provider: string; tts_provider: string; voice: string };
type VadConfig = { speechStartThreshold: number; speechEndTimeoutMs: number; maxUtteranceSeconds: number; minUtteranceSeconds: number };
type SettingsResponse = { feature_enabled: boolean; ptz_feature_enabled: boolean; stt_ready?: boolean; vad_config?: VadConfig; settings: Settings; last_interaction?: { transcript: string; spoken_response: string } | null; error?: string };
const defaultVad: VadConfig = { speechStartThreshold: 0.025, speechEndTimeoutMs: 700, maxUtteranceSeconds: 15, minUtteranceSeconds: 0.25 };
function microphoneError(reason: unknown) {
  if (reason instanceof DOMException && reason.name === 'NotAllowedError') return 'Quyền microphone bị từ chối. Hãy cấp quyền trong Windows/Electron rồi thử lại.';
  if (reason instanceof DOMException && reason.name === 'NotFoundError') return 'Không tìm thấy microphone trên máy tính.';
  return operatorMessage(reason, 'Không mở được microphone.');
}

export default function VoiceAiPanel() {
  const [cameras, setCameras] = useState<DesktopCamera[]>([]);
  const [desktopAvailable, setDesktopAvailable] = useState(false);
  const [cameraId, setCameraId] = useState('default');
  const [featureEnabled, setFeatureEnabled] = useState(false);
  const [ptzFeatureEnabled, setPtzFeatureEnabled] = useState(false);
  const [sttReady, setSttReady] = useState(false);
  const [vadConfig, setVadConfig] = useState<VadConfig>(defaultVad);
  const [microphoneReady, setMicrophoneReady] = useState(false);
  const [microphoneFailure, setMicrophoneFailure] = useState('');
  const [microphoneState, setMicrophoneState] = useState<MicrophoneState | 'off'>('off');
  const capture = useRef<MicrophoneVoiceCapture | null>(null);
  const captureGeneration = useRef(0);
  const voiceInFlight = useRef(false);
  const queuedUtterance = useRef<{ wav: Uint8Array; triggered: boolean; generation: number } | null>(null);
  const commandGuard = useRef(new VoiceCommandGuard());
  const [settings, setSettings] = useState<Settings | null>(null);
  const [speakerStatus, setSpeakerStatus] = useState('Not tested');
  const [speakerNote, setSpeakerNote] = useState('');
  const [ptz, setPtz] = useState<PtzCapabilities | null>(null);
  const [presets, setPresets] = useState<PtzPreset[]>([]);
  const [transcript, setTranscript] = useState('AI hôm nay có bao nhiêu người?');
  const [lastHeard, setLastHeard] = useState('');
  const [response, setResponse] = useState('');
  const [lastIntent, setLastIntent] = useState('');
  const [sessionId, setSessionId] = useState<string>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const bridge = desktopBridge();
    queueMicrotask(() => setDesktopAvailable(Boolean(bridge)));
    if (!bridge) return;
    void bridge.listCameras().then((items) => { setCameras(items); if (items[0]) setCameraId(items[0].id); }).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    void fetch(`/api/voice/settings?camera_id=${encodeURIComponent(cameraId)}`, { credentials: 'same-origin' }).then(async (request) => {
      const data = await request.json() as SettingsResponse;
      if (!request.ok) throw new Error(data.error || 'Không đọc được cài đặt Voice AI.');
      if (!active) return;
      setFeatureEnabled(data.feature_enabled); setPtzFeatureEnabled(data.ptz_feature_enabled); setSettings(data.settings);
      setSttReady(Boolean(data.stt_ready)); setVadConfig(data.vad_config || defaultVad);
      setLastHeard(data.last_interaction?.transcript || ''); setResponse(data.last_interaction?.spoken_response || '');
    }).catch((reason) => { if (active) setError(operatorMessage(reason, 'Không đọc được cài đặt Voice AI.')); });
    return () => { active = false; };
  }, [cameraId]);

  useEffect(() => () => { captureGeneration.current += 1; queuedUtterance.current = null; if (capture.current) { void capture.current.stop(false); capture.current = null; } }, [cameraId, settings?.activation_mode, settings?.enabled, featureEnabled]);

  useEffect(() => {
    let active = true;
    const bridge = desktopBridge();
    if (!bridge || !cameras.some((camera) => camera.id === cameraId)) return;
    void bridge.getPtzCapabilities(cameraId).then(async (capabilities) => {
      if (!active) return;
      setPtz(capabilities);
      if (capabilities.presets) setPresets(await bridge.listPtzPresets(cameraId).catch(() => []));
      else setPresets([]);
    }).catch((reason) => { if (active) setError(operatorMessage(reason, 'Không đọc được capability PTZ.')); });
    return () => { active = false; };
  }, [cameraId, cameras]);

  async function update(patch: Partial<Settings>) {
    if (!settings || busy) return;
    if (patch.activation_mode !== undefined || patch.enabled === false) {
      captureGeneration.current += 1; queuedUtterance.current = null;
      const running = capture.current; capture.current = null;
      if (running) void running.stop(false);
      setMicrophoneState('off');
    }
    setBusy('settings'); setError('');
    try {
      const request = await fetch(`/api/voice/settings?camera_id=${encodeURIComponent(cameraId)}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      const data = await request.json() as SettingsResponse;
      if (!request.ok) throw new Error(data.error || 'Không lưu được cài đặt.');
      setSettings(data.settings);
    } catch (reason) { setError(operatorMessage(reason, 'Không lưu được cài đặt.')); }
    finally { setBusy(''); }
  }

  async function testMicrophone() {
    setBusy('microphone'); setError('');
    try {
      if (!desktopBridge() || !navigator.mediaDevices?.getUserMedia) throw new Error('Microphone chỉ khả dụng trên ứng dụng desktop VisionAI.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setMicrophoneReady(stream.getAudioTracks().some((track) => track.readyState === 'live'));
      setMicrophoneFailure('');
      stream.getTracks().forEach((track) => track.stop());
    } catch (reason) { const message = microphoneError(reason); setMicrophoneFailure(message); setError(message); }
    finally { setBusy(''); }
  }

  async function testSpeaker() {
    setBusy('speaker'); setError('');
    try {
      const request = await fetch(`/api/voice/speaker-test?camera_id=${encodeURIComponent(cameraId)}`, { method: 'POST', credentials: 'same-origin' });
      const data = await request.json() as { talkback_supported?: boolean; reason?: string; error?: string };
      if (!request.ok) throw new Error(data.error || 'Không kiểm tra được loa.');
      setSpeakerStatus(data.talkback_supported ? 'Ready' : 'Unsupported');
      setSpeakerNote(data.reason || '');
      if (!data.talkback_supported) setError(data.reason || 'Camera speaker chưa được hỗ trợ.');
    } catch (reason) { setError(operatorMessage(reason, 'Không kiểm tra được loa.')); }
    finally { setBusy(''); }
  }

  async function processTranscript(heard: string, triggered: boolean, generation = captureGeneration.current) {
    if (!heard.trim()) return;
    setBusy('query'); setError('');
    try {
      const request = await fetch('/api/voice/query', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ camera_id: cameraId, transcript: heard.trim(), session_id: sessionId, triggered }) });
      const data = await request.json() as { display_response?: string; session_id?: string; interaction_id?: string; reason?: string; error?: string;
        camera_action?: { intent: VoicePtzIntent; amount?: 'small' | 'medium' | 'large'; presetQuery?: string };
        ptz_permissions?: { globalEnabled: boolean; cameraEnabled: boolean } };
      if (!request.ok) throw new Error(data.error || 'Voice Agent không phản hồi.');
      if (generation !== captureGeneration.current) return;
      setLastHeard(heard.trim()); setSessionId(data.session_id || sessionId);
      if (!data.camera_action) { setLastIntent(''); setResponse(data.display_response || data.reason || 'Yêu cầu đã bị bỏ qua.'); }
      else {
        setLastIntent(data.camera_action.intent);
        const started = currentTime();
        const result = await executeCameraAction(data.camera_action, data.ptz_permissions);
        setResponse(result.display_response);
        if (!result.ok) setError(result.error || 'Không thực hiện được lệnh PTZ.');
        if (data.interaction_id) void fetch('/api/voice/action-audit', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ interaction_id: data.interaction_id, ok: result.ok, error: result.error, duration_ms: currentTime() - started }) });
      }
    } catch (reason) { setError(operatorMessage(reason, 'Voice Agent không phản hồi.')); }
    finally { setBusy(''); }
  }

  async function query(event: FormEvent) {
    event.preventDefault();
    if (!transcript.trim() || busy) return;
    await processTranscript(transcript, settings?.activation_mode === 'push_to_talk');
  }

  async function handleUtterance(wav: Uint8Array, triggered: boolean, generation: number) {
    if (generation !== captureGeneration.current) return;
    if (voiceInFlight.current) { queuedUtterance.current = { wav, triggered, generation }; return; }
    voiceInFlight.current = true;
    setBusy('transcribe'); setError('');
    try {
      const request = await fetch('/api/voice/transcribe', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'audio/wav', 'X-Voice-Language': settings?.language || 'vi' }, body: new Uint8Array(wav) });
      const data = await request.json() as { transcript?: string; error?: string };
      if (!request.ok) throw new Error(data.error || 'Không nhận dạng được giọng nói.');
      if (generation !== captureGeneration.current) return;
      const heard = data.transcript?.trim() || '';
      if (!heard) { setResponse('Không nhận dạng được lời nói. Hãy thử lại.'); return; }
      setLastHeard(heard);
      if (!commandGuard.current.accept(cameraId, heard, true)) return;
      await processTranscript(heard, triggered, generation);
    } catch (reason) { setError(operatorMessage(reason, 'Không nhận dạng được giọng nói.')); }
    finally {
      voiceInFlight.current = false; setBusy('');
      const queued = queuedUtterance.current; queuedUtterance.current = null;
      if (queued && queued.generation === captureGeneration.current) void handleUtterance(queued.wav, queued.triggered, queued.generation);
    }
  }

  async function toggleMicrophone() {
    if (capture.current) {
      const running = capture.current; capture.current = null;
      await running.stop(settings?.activation_mode === 'push_to_talk');
      setMicrophoneState('off');
      return;
    }
    if (!desktopBridge() || !featureEnabled || !settings?.enabled || !sttReady || settings.activation_mode === 'disabled') return;
    const mode = settings.activation_mode;
    const generation = captureGeneration.current;
    const running = new MicrophoneVoiceCapture({ vad: vadConfig,
      onState: setMicrophoneState,
      onError: (message) => { capture.current = null; setMicrophoneFailure(message); setError(message); },
      onUtterance: (wav) => { void handleUtterance(wav, mode === 'push_to_talk', generation); },
    });
    capture.current = running;
    try { await running.start(); setMicrophoneReady(true); setMicrophoneFailure(''); }
    catch (reason) { capture.current = null; setMicrophoneState('error'); const message = microphoneError(reason); setMicrophoneFailure(message); setError(message); }
  }

  async function executeCameraAction(action: { intent: VoicePtzIntent; amount?: 'small' | 'medium' | 'large'; presetQuery?: string }, permissions?: { globalEnabled: boolean; cameraEnabled: boolean }) {
    const bridge = desktopBridge();
    const adapter: VoicePtzAdapter | undefined = bridge ? {
      pan: (id, direction, amount) => bridge.panPtz({ cameraId: id, direction, amount }),
      tilt: (id, direction, amount) => bridge.tiltPtz({ cameraId: id, direction, amount }),
      stop: (id) => bridge.stopPtz(id),
      zoom: (id, direction, amount) => bridge.zoomPtz({ cameraId: id, direction, amount }),
      presets: (id) => bridge.listPtzPresets(id),
      gotoPreset: (id, presetId) => bridge.gotoPtzPreset({ cameraId: id, presetId }),
      gotoHome: (id) => bridge.gotoPtzHome(id),
    } : undefined;
    const capabilities = ptz || { ptz: false, pan: false, tilt: false, zoom: false, presets: false, stop: false,
      reason: bridge ? 'Chưa đọc được capability PTZ thật của camera.' : 'Điều khiển camera chỉ khả dụng trên ứng dụng desktop VisionAI.' };
    return new VoiceCameraActionService(adapter).execute(action.intent, action, { cameraId,
      permissions: permissions || { globalEnabled: false, cameraEnabled: false }, capabilities });
  }

  async function testPtz(kind: 'left' | 'right' | 'up' | 'down' | 'zoom_in' | 'zoom_out' | 'stop') {
    const bridge = desktopBridge();
    if (!bridge) { setError('Điều khiển camera chỉ khả dụng trên ứng dụng desktop VisionAI.'); return; }
    // STOP must always be allowed through even when PTZ permission is off —
    // it is a safety action, never a movement command. Every other diagnostic
    // button moves the camera, so it must honor the same global + per-camera
    // Voice PTZ permission gate that voice commands go through in
    // VoiceCameraActionService.execute(); otherwise this UI is a silent
    // bypass of that permission model.
    if (kind !== 'stop' && (!ptzFeatureEnabled || !settings?.voice_ptz_enabled)) {
      setError('Điều khiển PTZ bằng giọng nói chưa được cấp quyền cho camera này.');
      return;
    }
    setBusy(`ptz-${kind}`); setError('');
    try {
      const result = kind === 'stop' ? await bridge.stopPtz(cameraId)
        : kind === 'left' || kind === 'right' ? await bridge.panPtz({ cameraId, direction: kind, amount: 'small' })
        : kind === 'up' || kind === 'down' ? await bridge.tiltPtz({ cameraId, direction: kind, amount: 'small' })
        : await bridge.zoomPtz({ cameraId, direction: kind === 'zoom_in' ? 'in' : 'out', amount: 'small' });
      if (!result.ok) throw new Error(result.error || 'Camera không thực hiện được lệnh PTZ.');
      setResponse(kind === 'stop' ? 'Đã dừng camera.' : `PTZ test ${kind} thành công.`);
    } catch (reason) { setError(operatorMessage(reason, 'Không thực hiện được PTZ test.')); }
    finally { setBusy(''); }
  }

  const capability = (ready: boolean | undefined, tested: boolean) => !tested ? 'Not tested' : ready ? 'Ready' : 'Unsupported';
  return <section className="voice-ai-card">
    <div className="voice-ai-heading"><div><p className="eyebrow">TRỢ LÝ CAMERA · VOICE + PTZ</p><h2>Voice AI Assistant</h2></div><button type="button" className={settings?.enabled ? 'active' : ''} disabled={!featureEnabled || !settings || Boolean(busy)} onClick={() => void update({ enabled: !settings?.enabled })}>{settings?.enabled ? 'ĐANG BẬT' : featureEnabled ? 'ĐANG TẮT' : 'FLAG TẮT'}</button></div>
    <div className="voice-config-grid">
      <label>Camera<select value={cameraId} onChange={(event) => { captureGeneration.current += 1; const running = capture.current; capture.current = null; if (running) void running.stop(false); queuedUtterance.current = null; setMicrophoneState('off'); setCameraId(event.target.value); setSpeakerStatus('Not tested'); setSpeakerNote(''); setPtz(null); setPresets([]); setError(''); }}><option value="default">Camera mặc định</option>{cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select></label>
      <label>Kích hoạt<select value={settings?.activation_mode || 'wake_phrase'} disabled={!settings || Boolean(busy)} onChange={(event) => void update({ activation_mode: event.target.value as Settings['activation_mode'] })}><option value="wake_phrase">Wake phrase</option><option value="push_to_talk">Push to talk</option><option value="disabled">Disabled</option></select></label>
      <label>Cụm từ đánh thức<input value={settings?.wake_phrase || ''} disabled={!settings || Boolean(busy)} onChange={(event) => setSettings((current) => current ? { ...current, wake_phrase: event.target.value } : current)} onBlur={() => void update({ wake_phrase: settings?.wake_phrase || 'ai' })} /></label>
      <label>Ngôn ngữ<select value={settings?.language || 'vi'} disabled={!settings || Boolean(busy)} onChange={(event) => void update({ language: event.target.value })}><option value="vi">Tiếng Việt</option><option value="en">English</option></select></label>
    </div>
    <div className="voice-capabilities"><Status name="Microphone" value={microphoneFailure ? 'Error' : microphoneState === 'listening' || microphoneState === 'hearing' ? 'Listening' : microphoneReady ? 'Ready' : 'Not tested'} /><Status name="STT" value={sttReady ? busy === 'transcribe' ? 'Processing' : 'Configured' : 'Unavailable'} /><Status name="Agent" value={settings?.enabled ? 'Ready' : 'Not tested'} /><Status name="TTS" value="Unavailable" /><Status name="Camera Speaker" value={speakerStatus} /></div>
    {speakerNote && <p className="voice-probe-note">{speakerNote}</p>}
    <div className="voice-diagnostics"><button type="button" disabled={!desktopAvailable || !settings?.enabled || Boolean(busy)} onClick={() => void testMicrophone()}>{busy === 'microphone' ? 'Đang kiểm tra…' : 'Test Microphone máy tính'}</button><button type="button" disabled={!settings?.enabled || Boolean(busy)} onClick={() => void testSpeaker()}>{busy === 'speaker' ? 'Đang kiểm tra…' : 'Test Speaker camera'}</button><button type="button" disabled={(microphoneState === 'off' || microphoneState === 'error') && (!desktopAvailable || !settings?.enabled || !sttReady || settings.activation_mode === 'disabled' || Boolean(busy))} onClick={() => void toggleMicrophone()}>{microphoneState !== 'off' && microphoneState !== 'error' ? 'Dừng nghe' : settings?.activation_mode === 'push_to_talk' ? 'Bắt đầu nói' : 'Bắt đầu nghe wake phrase'}</button></div>
    <p className="voice-probe-note">Microphone: {microphoneState}. Âm thanh được gửi đến STT qua server; lệnh PTZ chỉ chạy trên desktop khi camera được cấp quyền.</p>
    <div className="voice-ptz-block">
      <div className="voice-ai-heading"><div><p className="eyebrow">VOICE PTZ</p><h3>Điều khiển chuyển động</h3></div><button type="button" className={settings?.voice_ptz_enabled ? 'active' : ''} disabled={!ptzFeatureEnabled || !settings || Boolean(busy)} onClick={() => void update({ voice_ptz_enabled: !settings?.voice_ptz_enabled })}>{settings?.voice_ptz_enabled ? 'ĐANG BẬT' : ptzFeatureEnabled ? 'ĐANG TẮT' : 'FLAG TẮT'}</button></div>
      <div className="voice-capabilities"><Status name="Pan" value={capability(ptz?.pan, Boolean(ptz))} /><Status name="Tilt" value={capability(ptz?.tilt, Boolean(ptz))} /><Status name="Zoom" value={capability(ptz?.zoom, Boolean(ptz))} /><Status name="Presets" value={capability(ptz?.presets, Boolean(ptz))} /></div>
      {ptz?.reason && <p className="voice-probe-note">{ptz.reason}</p>}
      {!desktopAvailable && <p className="voice-probe-note">Điều khiển PTZ chỉ khả dụng trong VisionAI Desktop.</p>}
      <div className="voice-diagnostics"><button type="button" disabled={!ptz?.pan || Boolean(busy)} onClick={() => void testPtz('left')}>Test Left</button><button type="button" disabled={!ptz?.pan || Boolean(busy)} onClick={() => void testPtz('right')}>Test Right</button><button type="button" disabled={!ptz?.tilt || Boolean(busy)} onClick={() => void testPtz('up')}>Test Up</button><button type="button" disabled={!ptz?.tilt || Boolean(busy)} onClick={() => void testPtz('down')}>Test Down</button><button type="button" disabled={!ptz?.zoom || Boolean(busy)} onClick={() => void testPtz('zoom_in')}>Zoom In</button><button type="button" disabled={!ptz?.zoom || Boolean(busy)} onClick={() => void testPtz('zoom_out')}>Zoom Out</button><button type="button" disabled={!ptz?.stop} onClick={() => void testPtz('stop')}>STOP</button></div>
      {presets.length > 0 && <p className="voice-probe-note">Preset: {presets.map((preset) => preset.name).join(', ')}</p>}
    </div>
    <form className="voice-text-fallback" onSubmit={query}><label>Nhập thay cho nói <span>kiểm tra luồng lệnh không dùng microphone</span><input value={transcript} maxLength={500} onChange={(event) => setTranscript(event.target.value)} placeholder="AI tìm người ở cổng hôm nay" /></label><button type="submit" disabled={!settings?.enabled || !transcript.trim() || Boolean(busy)}>{busy === 'query' ? 'Đang xử lý…' : 'Gửi truy vấn'}</button></form>
    {(lastHeard || response) && <div className="voice-last-interaction"><p><strong>Nghe gần nhất</strong>{lastHeard || '—'}</p><p><strong>Ý định</strong>{lastIntent || '—'}</p><p><strong>Kết quả</strong>{response || '—'}</p></div>}
    {error && <p className="voice-ai-error" role="alert">{error}</p>}
  </section>;
}

function Status({ name, value }: { name: string; value: string }) { return <div><span>{name}</span><strong className={value.toLowerCase().replace(' ', '-')}>{value}</strong></div>; }
