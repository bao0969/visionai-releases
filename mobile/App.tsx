import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { randomUUID } from 'expo-crypto';
import { VideoView, useVideoPlayer } from 'expo-video';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { GATEWAY_TOKEN, loadConfig, normalizeGatewayUrl, request, saveConfig, viewToken, type Camera, type Capabilities, type CommandResult, type GatewayConfig } from './api';

function CameraVideo({ url, onError }: { url: string; onError: (message: string) => void }) {
  const player = useVideoPlayer({ uri: url, contentType: 'hls' }, (video) => video.play());
  useEffect(() => {
    const listener = player.addListener('statusChange', ({ status, error }) => {
      if (status === 'error') onError(error?.message || 'Không phát được video. Hãy tải lại luồng.');
    });
    return () => listener.remove();
  }, [player, onError]);
  return <VideoView player={player} style={styles.video} contentFit="contain" nativeControls />;
}

export default function App() {
  const [address, setAddress] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [config, setConfig] = useState<GatewayConfig | null>(null);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [ptzEnabled, setPtzEnabled] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [phase, setPhase] = useState('Chưa kết nối');
  const [heard, setHeard] = useState('');
  const [lastAction, setLastAction] = useState('');
  const [error, setError] = useState('');
  const [recognizing, setRecognizing] = useState(false);
  const utteranceId = useRef('');
  const sent = useRef(false);
  const starting = useRef(false);
  const activeCamera = useRef('');
  const activeConfig = useRef<GatewayConfig | null>(null);
  /** Bumped by every view request and every camera/connection change; only the
   * newest request may put its view on screen. */
  const viewGeneration = useRef(0);

  useEffect(() => {
    void loadConfig().then((saved) => { if (saved) { setAddress(saved.url); setAccessToken(saved.token); } });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        ExpoSpeechRecognitionModule.abort(); utteranceId.current = ''; sent.current = true;
        starting.current = false; setRecognizing(false);
      }
    });
    return () => { subscription.remove(); ExpoSpeechRecognitionModule.abort(); };
  }, []);

  useSpeechRecognitionEvent('start', () => { starting.current = false; setRecognizing(true); setPhase('Đang nghe'); });
  useSpeechRecognitionEvent('end', () => { starting.current = false; setRecognizing(false); setPhase((current) => current === 'Đang nghe' || current === 'Đang nhận dạng' ? 'Sẵn sàng' : current); });
  useSpeechRecognitionEvent('error', (event) => {
    starting.current = false;
    setRecognizing(false); setPhase('Lỗi');
    setError(event.error === 'no-speech' ? 'Không nghe thấy giọng nói. Hãy thử lại.' : `Nhận dạng giọng nói lỗi: ${event.message || event.error}`);
  });
  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results[0]?.transcript?.trim() || '';
    if (!transcript) return;
    setHeard(transcript);
    if (!event.isFinal || sent.current || !utteranceId.current) return;
    sent.current = true;
    setPhase('Đang điều khiển');
    void sendCommand(transcript, utteranceId.current, activeConfig.current, activeCamera.current);
  });

  async function connect(candidate: GatewayConfig) {
    setError(''); setPhase('Đang kết nối');
    try {
      const normalized = { url: normalizeGatewayUrl(candidate.url), token: candidate.token.trim() };
      if (!GATEWAY_TOKEN.test(normalized.token)) throw new Error('Mã truy cập phải dài ít nhất 32 ký tự.');
      const response = await request<{ cameras: Camera[]; voice_ai_enabled: boolean; voice_ptz_enabled: boolean }>(normalized, '/api/cameras');
      await saveConfig(normalized);
      setVideoUrl(''); setCapabilities(null);
      setConfig(normalized); activeConfig.current = normalized;
      setCameras(response.cameras); setVoiceEnabled(response.voice_ai_enabled); setPtzEnabled(response.voice_ptz_enabled);
      setCameraId(response.cameras[0]?.id || ''); setPhase('Sẵn sàng');
      if (!response.cameras.length) setError('Chưa có camera nào được cấp quyền xem trên điện thoại.');
    } catch (reason) { setPhase('Lỗi'); setError(reason instanceof Error ? reason.message : 'Không kết nối được máy VisionAI.'); }
  }

  /** Opens a view of `camera` and shows it only if that camera and connection are
   * still the selected ones when it arrives. Otherwise nothing will play it, and
   * on the PC it is an FFmpeg process holding one of four slots, so it is closed.
   * The reload button used to show a late answer for camera A under camera B,
   * while commands went to B; checking the camera alone still let an older
   * reload of A (A, then B, then A again) replace the newer view. */
  function openView(target: GatewayConfig, camera: string) {
    const generation = ++viewGeneration.current;
    const current = () => generation === viewGeneration.current
      && activeCamera.current === camera && activeConfig.current === target;
    void request<{ url: string }>(target, `/api/cameras/${camera}/view`, { method: 'POST' }).then((stream) => {
      if (current()) { setVideoUrl(`${target.url}${stream.url}`); return; }
      const token = viewToken(stream.url);
      if (token) void request(target, `/api/views/${token}`, { method: 'DELETE' }).catch(() => {});
    }).catch((reason) => { if (current()) setError(reason instanceof Error ? reason.message : 'Không mở được camera.'); });
  }

  useEffect(() => {
    activeCamera.current = cameraId;
    ExpoSpeechRecognitionModule.abort();
    utteranceId.current = ''; sent.current = false;
    if (!config || !cameraId) return;
    let live = true;
    // Independent requests: a failed capability check used to discard a view
    // that had opened, leaving it running on the PC until the idle reaper.
    openView(config, cameraId);
    void request<Capabilities>(config, `/api/cameras/${cameraId}/capabilities`)
      .then((ptz) => { if (live) setCapabilities(ptz); })
      .catch((reason) => { if (live) setError(reason instanceof Error ? reason.message : 'Không kiểm tra được PTZ.'); });
    return () => { live = false; viewGeneration.current += 1; };
  }, [cameraId, config]);

  // A view lives exactly as long as its URL is the one on screen: switching
  // camera, reloading, reconnecting or leaving the app closes it on the PC.
  // Before, "Kết nối lại" left the old view running until the gateway's 45 s
  // idle reaper, and a few reconnects hit its four-view limit.
  useEffect(() => {
    if (!config || !videoUrl) return;
    const token = viewToken(videoUrl);
    if (!token) return;
    const timer = setInterval(() => {
      void request(config, `/api/views/${token}/renew`, { method: 'POST' }).catch(() => setError('Phiên xem hết hạn. Hãy tải lại video.'));
    }, 10 * 60_000);
    return () => {
      clearInterval(timer);
      void request(config, `/api/views/${token}`, { method: 'DELETE' }).catch(() => {});
    };
  }, [config, videoUrl]);

  async function sendCommand(transcript: string, id: string, target: GatewayConfig | null, selectedCamera: string) {
    if (!target || !selectedCamera) return;
    setError('');
    try {
      const result = await request<CommandResult>(target, `/api/cameras/${selectedCamera}/command`, { method: 'POST', body: { transcript, utterance_id: id } });
      if (!result.ok) throw new Error(result.error || 'Camera không thực hiện được lệnh.');
      setLastAction(`${result.intent || 'PTZ'} · Đã gửi tới ONVIF`); setPhase('Sẵn sàng');
    } catch (reason) { setPhase('Lỗi'); setError(reason instanceof Error ? reason.message : 'Không thực hiện được lệnh.'); }
  }

  async function toggleSpeech() {
    if (recognizing) { setPhase('Đang nhận dạng'); ExpoSpeechRecognitionModule.stop(); return; }
    if (starting.current) return;
    if (!config || !cameraId || !ptzEnabled || !capabilities?.ptz) return;
    starting.current = true;
    setError(''); setHeard(''); setLastAction('');
    try {
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) throw new Error('Điện thoại chưa cấp quyền microphone và nhận dạng giọng nói.');
      sent.current = false; utteranceId.current = randomUUID();
      activeCamera.current = cameraId; activeConfig.current = config;
      ExpoSpeechRecognitionModule.start({ lang: 'vi-VN', interimResults: true, continuous: false });
    } catch (reason) { starting.current = false; setPhase('Lỗi'); setError(reason instanceof Error ? reason.message : 'Không mở được microphone.'); }
  }

  function manual(transcript: string) {
    if (recognizing || starting.current) {
      ExpoSpeechRecognitionModule.abort();
      utteranceId.current = '';
      sent.current = true;
      starting.current = false;
      setRecognizing(false);
    }
    setPhase('Đang điều khiển'); void sendCommand(transcript, randomUUID(), config, cameraId);
  }
  const selected = cameras.find((camera) => camera.id === cameraId);
  const canMove = Boolean(voiceEnabled && ptzEnabled && selected?.mobile_ptz_enabled && capabilities?.ptz);
  return <SafeAreaView style={styles.safe}><StatusBar style="light" /><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text style={styles.eyebrow}>VISIONAI · MOBILE</Text><Text style={styles.title}>Camera trong tầm tay</Text>
    <Text style={styles.hint}>Xem trực tiếp và điều khiển PTZ bằng giọng nói trên điện thoại.</Text>
    <View style={styles.card}><Text style={styles.heading}>Kết nối máy VisionAI</Text>
      <TextInput style={styles.input} value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://visionai.example.com:7443" placeholderTextColor="#7b8c9d" />
      <TextInput style={styles.input} value={accessToken} onChangeText={setAccessToken} autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="Mã truy cập mobile" placeholderTextColor="#7b8c9d" />
      <Button label={config ? 'Kết nối lại' : 'Kết nối'} onPress={() => void connect({ url: address, token: accessToken })} primary />
      <Text style={styles.hint}>HTTPS đáng tin cậy là bắt buộc. Mã được lưu trong kho bảo mật của điện thoại.</Text>
    </View>
    {cameras.length > 0 && <View style={styles.card}><Text style={styles.heading}>Camera</Text>
      <ScrollView horizontal style={{ maxHeight: 44 }}>{cameras.map((camera) => <Pressable key={camera.id} style={[styles.tab, cameraId === camera.id && styles.selected]} onPress={() => { if (camera.id !== cameraId) { setVideoUrl(''); setCapabilities(null); setCameraId(camera.id); } }}><Text style={styles.buttonText}>{camera.name}</Text></Pressable>)}</ScrollView>
      <Text style={styles.hint}>{selected?.source.toUpperCase()} · {capabilities?.ptz ? 'PTZ sẵn sàng' : capabilities?.reason || 'Đang kiểm tra PTZ'}</Text>
      {videoUrl ? <CameraVideo key={videoUrl} url={videoUrl} onError={setError} /> : <View style={styles.video}><Text style={styles.hint}>Đang mở luồng camera…</Text></View>}
      <Button label="Tải lại video" onPress={() => {
        setVideoUrl('');
        if (config) openView(config, cameraId);
      }} />
    </View>}
    {selected && <View style={styles.card}><Text style={styles.heading}>Điều khiển bằng giọng nói</Text>
      <Text style={styles.hint}>Nhấn để nói, nhấn lần nữa để kết thúc. Ví dụ “AI quay sang trái”, “phóng to”, “dừng lại”.</Text>
      <Button label={recognizing ? '■ Kết thúc câu nói' : '● Nhấn để nói'} disabled={!canMove} onPress={() => void toggleSpeech()} primary />
      <Text style={styles.status}>Trạng thái: {phase}</Text><Text style={styles.body}>Nghe được: {heard || '—'}</Text><Text style={styles.body}>Lệnh cuối: {lastAction || '—'}</Text>
      {!ptzEnabled && <Text style={styles.warning}>VOICE_PTZ_ENABLED đang tắt trên máy VisionAI.</Text>}
      {!voiceEnabled && <Text style={styles.warning}>VOICE_AI_ENABLED đang tắt trên máy VisionAI.</Text>}
      {!selected.mobile_ptz_enabled && <Text style={styles.warning}>Camera chưa được cấp quyền PTZ từ điện thoại.</Text>}
      {selected.source === 'rtsp' && !capabilities?.ptz && <Text style={styles.warning}>Camera RTSP chỉ xem được video. Hãy thêm camera qua ONVIF trên VisionAI Desktop để điều khiển PTZ.</Text>}
    </View>}
    {selected && <View style={styles.card}><Text style={styles.heading}>Điều khiển thủ công</Text><View style={styles.controls}>
      <Button label="← Trái" disabled={!canMove || !capabilities?.pan} onPress={() => manual('quay trái')} />
      <Button label="Phải →" disabled={!canMove || !capabilities?.pan} onPress={() => manual('quay phải')} />
      <Button label="↑ Lên" disabled={!canMove || !capabilities?.tilt} onPress={() => manual('nhìn lên')} />
      <Button label="↓ Xuống" disabled={!canMove || !capabilities?.tilt} onPress={() => manual('nhìn xuống')} />
      <Button label="＋ Zoom" disabled={!canMove || !capabilities?.zoom} onPress={() => manual('phóng to')} />
      <Button label="－ Zoom" disabled={!canMove || !capabilities?.zoom} onPress={() => manual('thu nhỏ')} />
      <Button label="■ STOP" disabled={!capabilities?.stop} onPress={() => manual('dừng lại')} />
    </View></View>}
    {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
  </ScrollView></SafeAreaView>;
}

function Button({ label, onPress, disabled, primary }: { label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  return <Pressable disabled={disabled} style={[styles.button, primary && styles.primary, disabled && styles.disabled]} onPress={onPress}><Text style={[styles.buttonText, primary && { color: '#05131a' }]}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#08111e' }, content: { padding: 20, paddingBottom: 60, gap: 16 },
  eyebrow: { color: '#53d7ca', fontWeight: '700', letterSpacing: 2, marginTop: 18 },
  title: { color: '#f4f8ff', fontWeight: '800', fontSize: 30 }, heading: { color: '#f4f8ff', fontWeight: '700', fontSize: 18 },
  hint: { color: '#9badbf', lineHeight: 20 }, body: { color: '#e3ecf5' }, status: { color: '#52d7c9', fontWeight: '700' },
  card: { backgroundColor: '#111e2d', borderColor: '#263749', borderWidth: 1, borderRadius: 18, padding: 16, gap: 12 },
  input: { backgroundColor: '#0b1725', borderColor: '#314457', borderWidth: 1, color: '#fff', borderRadius: 10, padding: 13 },
  button: { backgroundColor: '#203b50', borderRadius: 10, paddingVertical: 13, paddingHorizontal: 16, alignItems: 'center' },
  primary: { backgroundColor: '#33c7b8' }, buttonText: { color: '#fff', fontWeight: '800' }, disabled: { opacity: 0.35 },
  tab: { backgroundColor: '#203145', borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10, marginRight: 8 }, selected: { backgroundColor: '#157e76' },
  video: { height: 230, backgroundColor: '#02070d', borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, warning: { color: '#ffc77c', lineHeight: 21 },
  error: { color: '#ffd3d3', backgroundColor: '#53272a', padding: 14, borderRadius: 10 },
});
