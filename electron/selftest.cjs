/**
 * Kiem thu cho tien trinh chinh. Phai chay duoi Electron chu khong phai Node
 * thuan, vi store.js dung app.getPath va safeStorage - hai thu chi ton tai khi
 * Electron da khoi dong. Chay bang: npm run selftest
 */
const { app } = require('electron');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Tro userData vao thu muc tam. Neu khong, bo test se ghi de danh sach camera
// that cua nguoi dang dung may.
const thuMucTam = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-selftest-'));
app.setPath('userData', thuMucTam);

const ketQua = [];
async function kiem(ten, fn) {
  try {
    await fn();
    ketQua.push({ ten, dat: true });
  } catch (loi) {
    ketQua.push({ ten, dat: false, loi: loi.message });
  }
}

const URL_MAU = 'rtsp://admin:MatKhauRatBiMat@192.168.1.108:554/cam/realmonitor?channel=1&subtype=1';

app.whenReady().then(async () => {
  const store = require('./dist/store.js');
  const rtsp = require('./dist/rtsp.js');
  const ffmpeg = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

  // ---- Kho camera ----

  await kiem('tu choi dia chi khong phai RTSP', () => {
    assert.throws(() => store.addCamera({ url: 'http://192.168.1.108/abc' }), /rtsp/i);
    assert.throws(() => store.addCamera({ url: 'khong-phai-url' }));
  });

  await kiem('them roi doc lai ra dung URL', () => {
    store.addCamera({ name: 'Cong truoc', url: URL_MAU });
    assert.equal(store.readCameras()[0].url, URL_MAU);
  });

  await kiem('mat khau khong nam dang thuong tren dia', () => {
    const noiDung = fs.readFileSync(path.join(thuMucTam, 'cameras.json'), 'utf8');
    assert.ok(!noiDung.includes('MatKhauRatBiMat'), 'mat khau bi ghi thang ra file');
    assert.ok(!noiDung.includes('192.168.1.108'), 'ca dia chi cung bi lo');
    assert.ok(noiDung.includes('encryptedUrl'));
  });

  await kiem('danh sach gui cho giao dien khong kem mat khau', () => {
    const chuoi = JSON.stringify(store.listCameras());
    assert.ok(!chuoi.includes('MatKhauRatBiMat'), 'mat khau ro ri sang giao dien');
    assert.ok(!chuoi.includes('admin'), 'ten dang nhap ro ri sang giao dien');
    assert.equal(store.listCameras()[0].url, undefined);
    // Van phai du de nhan ra camera nao la camera nao.
    assert.ok(store.listCameras()[0].address.includes('192.168.1.108'));
  });

  await kiem('thong tin ONVIF PTZ duoc ma hoa va khong ro ri sang giao dien', () => {
    store.deleteCamera(store.listCameras()[0].id);
    store.addCamera({ name: 'ONVIF PTZ', url: URL_MAU, source: 'onvif', onvifHost: '192.168.1.108', onvifPort: 8899,
      onvifUsername: 'ptz-admin', onvifPassword: 'PtzMatKhauBiMat' });
    const noiDung = fs.readFileSync(path.join(thuMucTam, 'cameras.json'), 'utf8');
    assert.ok(noiDung.includes('encryptedOnvif'));
    assert.ok(!noiDung.includes('PtzMatKhauBiMat'));
    assert.ok(!noiDung.includes('ptz-admin'));
    assert.equal(store.readCameras()[0].onvifPort, 8899);
    const summary = JSON.stringify(store.listCameras());
    assert.ok(!summary.includes('onvifPassword'));
    assert.ok(!summary.includes('PtzMatKhauBiMat'));
  });

  await kiem('tu choi them trung va xoa id khong ton tai', () => {
    assert.throws(() => store.addCamera({ url: URL_MAU }));
    assert.throws(() => store.deleteCamera('khong-ton-tai'));
    assert.equal(store.deleteCamera(store.listCameras()[0].id).length, 0);
  });

  await kiem('chuyen kho v1 dang thuong sang v2 ma hoa, giu nguyen du lieu', () => {
    const duongDan = path.join(thuMucTam, 'cameras.json');
    fs.writeFileSync(duongDan, JSON.stringify({
      version: 1,
      cameras: [{ id: 'cu-1', name: 'Cam cu', url: URL_MAU, transcode: false }],
    }));
    const sau = store.readCameras();
    assert.equal(sau.length, 1);
    assert.equal(sau[0].url, URL_MAU);
    assert.equal(sau[0].id, 'cu-1');
    assert.ok(!fs.readFileSync(duongDan, 'utf8').includes('MatKhauRatBiMat'));
  });

  await kiem('ban ghi hong khong keo theo cac camera con lai', () => {
    fs.writeFileSync(path.join(thuMucTam, 'cameras.json'), JSON.stringify({
      version: 1,
      cameras: [{ id: 'a', url: URL_MAU }, { id: 'b' }, { id: 'c', url: 'hong' }],
    }));
    assert.equal(store.readCameras().length, 1);
  });

  // ---- Thong bao loi ----

  await kiem('doc dung nguyen nhan tu log FFmpeg', () => {
    assert.match(rtsp.describeFailure('[rtsp @ 0] method DESCRIBE failed: 401 Unauthorized', 1), /mật khẩu/);
    assert.match(rtsp.describeFailure('method DESCRIBE failed: 404 Not Found', 1), /channel\/subtype/);
    assert.match(rtsp.describeFailure('Connection refused', 1), /RTSP đang tắt/);
    // Dong tom tat cuoi cung cua FFmpeg khong duoc dung lam thong bao.
    const that = '[tcp @ 0] Connection to tcp://x failed\nError opening input files: Error number -138 occurred';
    assert.match(rtsp.describeFailure(that, 1), /Kiểm tra địa chỉ IP/);
  });

  // ---- Bo co FFmpeg ----

  await kiem('FFmpeg chap nhan dung bo co dung khi phat that', async () => {
    // Giu nguyen moi co dau ra, chi thay dau vao RTSP bang nguon tu sinh.
    const co = rtsp.args('KHONG-DUNG', false);
    const dauVao = co.indexOf('-i');
    const dauRa = co.slice(dauVao + 2).filter((x) => x !== '-c:v' && x !== 'copy');
    const thu = ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-frames:v', 10,
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', ...dauRa];
    const ma = await new Promise((r) => {
      const p = spawn(ffmpeg, thu.map(String), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (c) => { err += c; });
      p.on('close', (code) => r({ code, err }));
    });
    assert.equal(ma.code, 0, `FFmpeg tu choi bo co: ${ma.err.trim()}`);
  });

  await kiem('chuyen ma camera 4K 10-bit ra H.264 8-bit toi da 1920 px', async () => {
    const co = rtsp.args('KHONG-DUNG', true);
    const dauRa = co.slice(co.indexOf('-i') + 2).map((x) => (x === 'pipe:1' ? path.join(thuMucTam, 'chuyen-ma.mp4') : x));
    const thu = ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=25,format=yuv420p10le', '-frames:v', 5, ...dauRa];
    const chay = (lenh) => new Promise((r) => {
      const p = spawn(ffmpeg, lenh.map(String), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (c) => { err += c; });
      p.on('close', (code) => r({ code, err }));
    });
    const ma = await chay(thu);
    assert.equal(ma.code, 0, `FFmpeg tu choi bo co chuyen ma: ${ma.err.trim()}`);
    const thongTin = await chay(['-hide_banner', '-i', path.join(thuMucTam, 'chuyen-ma.mp4')]);
    assert.match(thongTin.err, /Video: h264 .*yuv420p\(.*1920x1080/);
  });

  await kiem('moi lenh PTZ chi mo mot phien ONVIF va khong doc preset', async () => {
    const { PtzService } = require('./dist/ptz.js');
    const goi = [];
    const khongGian = { x: { min: -1, max: 1 }, y: { min: -1, max: 1 } };
    const taoClient = () => ({
      activeSource: { profileToken: 'p1', ptz: { token: 'ptz1' } },
      connect(cb) { goi.push('connect'); cb(null); },
      getConfigurationOptions(_t, cb) { goi.push('options'); cb(null, { spaces: { continuous: khongGian } }); },
      getPresets(cb) { goi.push('presets'); cb(null, {}); },
      continuousMove(_a, cb) { goi.push('move'); cb(null); },
      stop(_a, cb) { goi.push('stop'); cb(null); },
    });
    const camera = { id: 'ptz-1', url: URL_MAU, onvifHost: '192.168.1.108', onvifPort: 80 };
    const ptz = new PtzService(() => [camera], taoClient);
    assert.deepEqual(await ptz.panLeft('ptz-1', 'small'), { ok: true });
    assert.deepEqual(goi, ['connect', 'options', 'move']);
    goi.length = 0;
    const zoom = await ptz.zoomIn('ptz-1', 'small');
    assert.equal(zoom.ok, false, 'khong co truc zoom thi khong duoc zoom');
    // Tu choi truoc khi gui lenh: khong move, khong stop lam gian doan lenh truoc.
    assert.deepEqual(goi, ['connect', 'options']);
    ptz.stopAll();
  });

  const hong = ketQua.filter((k) => !k.dat);
  for (const k of ketQua) console.log(`${k.dat ? 'DAT ' : 'HONG'}  ${k.ten}${k.dat ? '' : ` -> ${k.loi}`}`);
  console.log(`\n${ketQua.length - hong.length}/${ketQua.length} dat`);
  fs.rmSync(thuMucTam, { recursive: true, force: true });
  app.exit(hong.length ? 1 : 0);
});
