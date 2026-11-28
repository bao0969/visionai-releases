const path = require("path");
const pptxgen = require("pptxgenjs");
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const sharp = require("sharp");
const fa = require("react-icons/fa");
const fa6 = require("react-icons/fa6");
const gi = require("react-icons/gi");
const { applyTheme } = require(process.env.SKILL + "/scripts/apply_theme.js");

const IMG = path.join(__dirname, "img");
const OUT = process.argv[2] || path.join(__dirname, "VisionAI-bang-chung-du-lieu.pptx");

const THEME = {
  name: "VisionAI Evidence",
  headFontFace: "Cambria",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "0E1726", lt1: "FFFFFF", dk2: "1F3A4D", lt2: "EEF3F6",
    accent1: "0F9C9C", accent2: "E8962E", accent3: "C8423F",
    accent4: "3B6FD8", accent5: "6B7C8F", accent6: "2E8F57",
    hlink: "0F9C9C", folHlink: "6B7C8F",
  },
};
const HEX = THEME.colors;

async function icon(Comp, color) {
  const svg = ReactDOMServer.renderToStaticMarkup(React.createElement(Comp, { color: "#" + color, size: 256 }));
  const buf = await sharp(Buffer.from(svg)).resize(256, 256).png().toBuffer();
  return "image/png;base64," + buf.toString("base64");
}

(async () => {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_WIDE"; // 13.333 x 7.5
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
  pres.title = "VisionAI - Hồ sơ bằng chứng dữ liệu và phát triển";
  pres.author = "bao0969";
  pres.subject = "Bằng chứng dữ liệu huấn luyện và chức năng dự án VisionAI";
  const C = pres.SchemeColor;
  const FOOT = "VisionAI · Hồ sơ bằng chứng dữ liệu · 28/11/2026";

  pres.defineSlideMaster({
    title: "TITLE",
    background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.7, y: 2.0, w: 7.2, h: 1.9, fontFace: THEME.headFontFace, fontSize: 40, bold: true, color: C.background1, valign: "bottom", align: "left", margin: 0 }, text: "" } },
      { placeholder: { options: { name: "body", type: "body", x: 0.7, y: 4.1, w: 7.0, h: 1.6, fontSize: 18, color: C.background2, valign: "top", margin: 0 }, text: "" } },
    ],
  });
  pres.defineSlideMaster({
    title: "SECTION",
    background: { color: C.text2 },
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.7, y: 2.4, w: 11.9, h: 1.3, fontFace: THEME.headFontFace, fontSize: 40, bold: true, color: C.background1, valign: "bottom", align: "left", margin: 0 }, text: "" } },
      { placeholder: { options: { name: "body", type: "body", x: 0.7, y: 3.9, w: 11.0, h: 1.4, fontSize: 18, color: C.background2, valign: "top", margin: 0 }, text: "" } },
    ],
    slideNumber: { x: 12.3, y: 6.95, w: 0.6, h: 0.35, fontSize: 10, color: C.background2, align: "right" },
  });
  pres.defineSlideMaster({
    title: "CONTENT",
    background: { color: C.background1 },
    margin: [0.5, 0.5, 0.7, 0.5],
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.35, w: 12.1, h: 0.85, fontFace: THEME.headFontFace, fontSize: 30, bold: true, color: C.text1, valign: "middle", margin: 0 }, text: "" } },
      { text: { text: FOOT, options: { x: 0.6, y: 6.95, w: 8, h: 0.35, fontSize: 10, color: C.accent5, margin: 0 } } },
    ],
    slideNumber: { x: 12.3, y: 6.95, w: 0.6, h: 0.35, fontSize: 10, color: C.accent5, align: "right" },
  });

  const card = (s, x, y, w, h, fill, name) =>
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.08, fill: { color: fill }, line: { color: fill }, objectName: name });
  const tbox = (s, text, o) => s.addText(text, { isTextBox: true, margin: 0, valign: "top", ...o });
  const pic = (s, file, x, y, w, h, alt, name) =>
    s.addImage({ path: path.join(IMG, file), x, y, w, h, altText: alt, objectName: name });


  // ===== helpers for this version
  const chip = (s, text, color, x, y, w, name) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h: 0.34, rectRadius: 0.08, fill: { color }, line: { color }, objectName: name + " nền" });
    tbox(s, text, { x, y: y + 0.04, w, h: 0.28, fontSize: 11, bold: true, color: "FFFFFF", align: "center", objectName: name });
  };
  const OK = HEX.accent6, CHECK = HEX.accent2, GONE = HEX.accent3;
  const hdr = (arr) => arr.map((t) => ({ text: t, options: { bold: true, color: C.background1, fill: { color: C.text2 } } }));
  const band = (rows) => rows.map((r, i) => r.map((t) => (typeof t === "string" ? { text: t, options: i % 2 ? { fill: { color: C.background2 } } : {} } : { text: t.text, options: { ...(i % 2 ? { fill: { color: C.background2 } } : {}), ...t.options } })));
  const tbl = (s, rows, colW, y = 1.35, fontSize = 14) => s.addTable(rows, { x: 0.6, y, w: 12.1, colW, fontSize, fontFace: THEME.bodyFontFace, color: C.text1, border: { type: "solid", pt: 0.5, color: "D5DEE6" }, valign: "middle", margin: 0.07, autoPage: false });
  const st = (text, color) => ({ text, options: { bold: true, color } });
  const src = (s, text) => tbox(s, text, { x: 0.6, y: 6.4, w: 12.1, h: 0.45, fontSize: 11, color: C.accent5, objectName: "Nguồn" });

  // ---------- 1. Title
  pres.addSection({ title: "Mở đầu" });
  let s = pres.addSlide({ masterName: "TITLE", sectionTitle: "Mở đầu" });
  s.addText("VisionAI: hồ sơ bằng chứng dữ liệu và phát triển", { placeholder: "title" });
  s.addText([
    { text: "Dữ liệu ảnh, video, nhãn đã tìm và dùng; nơi đang lưu; link kiểm định; mô hình và chức năng", options: { breakLine: true } },
    { text: "Chủ dự án: bao0969 · Lập ngày 28/11/2026 · Repo GitHub bao0969/du-an", options: { fontSize: 14, color: C.accent1 } },
  ], { placeholder: "body" });
  s.addImage({ path: path.join(IMG, "app_live.jpg"), x: 8.15, y: 1.55, w: 4.7, h: 2.74, altText: "Giao diện Trung tâm giám sát VisionAI đang nhận diện người", objectName: "Ảnh giao diện" });
  tbox(s, "Giao diện VisionAI Control Desk khi đang giám sát", { x: 8.15, y: 4.4, w: 4.7, h: 0.4, fontSize: 12, color: C.background2, objectName: "Chú thích ảnh" });

  // ---------- 2. Plain summary
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Tóm tắt trong 1 trang", { placeholder: "title" });
  const sum = [
    ["Dự án làm gì", "VisionAI xem camera và tự nhận ra người, điện thoại, dao, té ngã, người quen; gửi cảnh báo qua Telegram, Messenger."],
    ["Dữ liệu từ đâu", "Từ 37 bộ dữ liệu công khai của các trường đại học và tổ chức nghiên cứu, cộng dữ liệu tự thu bằng camera Imou và Wi-Fi."],
    ["Chủ dự án đã làm gì", "Tìm, tải về, kiểm tra giấy phép, lọc ảnh lỗi, gắn nhãn ảnh camera, chia tập học/kiểm tra, thực hiện 21 đợt huấn luyện và đưa mô hình tốt nhất vào sản phẩm."],
    ["Bằng chứng ở đâu", "Trên GitHub (còn nguyên) và ở trang gốc của từng bộ dữ liệu (tải lại được). Máy DP-IT đã xoá nhưng không chứa bằng chứng chính."],
  ];
  sum.forEach(([h, t], i) => {
    const x = 0.6 + (i % 2) * 6.15, y = 1.45 + Math.floor(i / 2) * 2.6;
    card(s, x, y, 5.95, 2.35, C.background2, "Thẻ tóm tắt " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: y + 0.25, w: 5.35, h: 0.5, fontSize: 20, bold: true, color: C.accent1, objectName: "Ý " + (i + 1) });
    tbox(s, t, { x: x + 0.3, y: y + 0.85, w: 5.35, h: 1.4, fontSize: 16, color: C.text1, objectName: "Nội dung ý " + (i + 1) });
  });

  // ---------- 3. How to read
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Cách đọc các bằng chứng trong tài liệu", { placeholder: "title" });
  const terms = [
    [fa.FaFingerprint, "Mã vân tay file (SHA-256)", "Mỗi file có một mã riêng. Chỉ cần thay 1 điểm ảnh, mã đã khác. Mã khớp nghĩa là đúng file đó, không sửa."],
    [fa.FaLink, "Link kiểm định", "Trang gốc hoặc mã DOI của tác giả bộ dữ liệu. Ai cũng mở được để tải lại bản gốc và so mã."],
    [fa.FaHdd, "Nơi lưu trữ", "Máy và thư mục chứa dữ liệu, ghi lại từ đường dẫn trong báo cáo và trong chính file mô hình."],
  ];
  for (let i = 0; i < terms.length; i++) {
    const [Ic, h, t] = terms[i];
    const x = 0.6 + i * 4.1;
    card(s, x, 1.45, 3.8, 3.4, C.background2, "Thẻ khái niệm " + (i + 1));
    s.addShape(pres.shapes.OVAL, { x: x + 0.3, y: 1.7, w: 0.8, h: 0.8, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: "Nền biểu tượng " + (i + 1) });
    s.addImage({ data: await icon(Ic, "FFFFFF"), x: x + 0.48, y: 1.88, w: 0.44, h: 0.44, altText: h, objectName: "Biểu tượng " + (i + 1) });
    tbox(s, h, { x: x + 0.3, y: 2.7, w: 3.3, h: 0.5, fontSize: 18, bold: true, color: C.text1, objectName: "Tên khái niệm " + (i + 1) });
    tbox(s, t, { x: x + 0.3, y: 3.25, w: 3.3, h: 1.5, fontSize: 15, color: C.text1, objectName: "Giải thích " + (i + 1) });
  }
  tbox(s, "Trạng thái trong các bảng:", { x: 0.6, y: 5.2, w: 3.2, h: 0.4, fontSize: 15, bold: true, color: C.text1, objectName: "Chú giải" });
  chip(s, "CÒN", OK, 3.7, 5.22, 1.2, "Chip còn");
  tbox(s, "đang lưu, mở được", { x: 5.0, y: 5.24, w: 2.0, h: 0.4, fontSize: 14, color: C.text1, objectName: "Giải thích còn" });
  chip(s, "CẦN KIỂM TRA", CHECK, 7.0, 5.22, 1.7, "Chip kiểm tra");
  tbox(s, "có thể còn, phải mở máy xem", { x: 8.8, y: 5.24, w: 2.9, h: 0.4, fontSize: 14, color: C.text1, objectName: "Giải thích kiểm tra" });
  chip(s, "ĐÃ XOÁ", GONE, 3.7, 5.75, 1.2, "Chip xoá");
  tbox(s, "nằm trên máy DP-IT, không khôi phục được; còn mô tả và mã trong GitHub", { x: 5.0, y: 5.77, w: 7.6, h: 0.4, fontSize: 14, color: C.text1, objectName: "Giải thích xoá" });

  // ---------- 4. Owner role
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Vai trò của chủ dự án", { placeholder: "title" });
  const own = [
    ["Sở hữu", "Repo bao0969/du-an thuộc tài khoản bao0969 từ 25/08/2026; mọi thay đổi được push lên dưới tài khoản này."],
    ["Quyết định", "Hồ sơ ghi các quyết định của chủ dự án: tìm dữ liệu công khai, phát hành mô hình dao 16/10, bật thử nhận diện ngã, kênh Messenger Page \"Vision\"."],
    ["Hạ tầng", "Máy DP-IT, máy \"Uncle Bao\", VPS RTX 3090, Kaggle, Vercel, camera Imou văn phòng, bo mạch ESP32-C6."],
    ["Dữ liệu tự thu", "Ảnh camera Imou văn phòng ngày 05/10 và 12/10 (245 khung gắn nhãn tay) và 137.590 bản ghi Wi-Fi tại bàn làm việc ngày 19/10."],
  ];
  own.forEach(([h, t], i) => {
    const x = 0.6 + (i % 2) * 6.15, y = 1.45 + Math.floor(i / 2) * 2.6;
    card(s, x, y, 5.95, 2.35, C.background2, "Thẻ vai trò " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: y + 0.25, w: 5.35, h: 0.5, fontSize: 20, bold: true, color: C.accent1, objectName: "Mục " + (i + 1) });
    tbox(s, t, { x: x + 0.3, y: y + 0.85, w: 5.35, h: 1.35, fontSize: 16, color: C.text1, objectName: "Nội dung " + (i + 1) });
  });

  // ---------- 4b. Breakthrough points
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Điểm nổi bật của dự án", { placeholder: "title" });
  const bt = [
    [fa.FaLaptop, "Xử lý AI ngay trên máy người dùng", "Không cần thuê máy chủ GPU, chi phí không tăng theo số camera. Video giám sát được nhận diện tại chỗ; chỉ ảnh cảnh báo mới gửi đi."],
    [fa.FaWifi, "Camera kết hợp cảm biến Wi-Fi", "Bo ESP32-C6 nhận biết chuyển động qua sóng Wi-Fi, không cần hình ảnh, bổ sung cho camera."],
    [fa.FaUserCheck, "Nhận diện người quen có đồng ý", "Chỉ lưu đặc trưng khuôn mặt, xoá được. Giữ tên người khi họ quay mặt đi hoặc bị che."],
    [fa.FaBell, "Cảnh báo tiếng Việt nhiều kênh", "Telegram, Messenger, Zalo, gọi điện; kèm ảnh, tên người, camera và thời gian."],
    [fa.FaShieldAlt, "Không giả chức năng", "Hành vi chưa có mô hình đủ tốt thì tắt và báo rõ lý do. Mỗi mô hình được kiểm mã vân tay trước khi chạy."],
    [fa.FaClipboardCheck, "Đo minh bạch, truy vết được", "Chốt ngưỡng trước khi mở tập kiểm tra cuối; ghi mã vân tay từng file dữ liệu để ai cũng kiểm lại được."],
  ];
  for (let i = 0; i < bt.length; i++) {
    const [Ic, h, t] = bt[i];
    const x = 0.6 + (i % 3) * 4.1, y = 1.4 + Math.floor(i / 3) * 2.55;
    card(s, x, y, 3.8, 2.35, C.background2, "Thẻ đột phá " + (i + 1));
    s.addShape(pres.shapes.OVAL, { x: x + 0.25, y: y + 0.25, w: 0.7, h: 0.7, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: "Nền biểu tượng đột phá " + (i + 1) });
    s.addImage({ data: await icon(Ic, "FFFFFF"), x: x + 0.4, y: y + 0.4, w: 0.4, h: 0.4, altText: h, objectName: "Biểu tượng đột phá " + (i + 1) });
    tbox(s, h, { x: x + 1.1, y: y + 0.27, w: 2.55, h: 0.7, fontSize: 16, bold: true, color: C.text1, valign: "middle", objectName: "Tên đột phá " + (i + 1) });
    tbox(s, t, { x: x + 0.25, y: y + 1.08, w: 3.3, h: 1.2, fontSize: 13, color: C.text1, objectName: "Mô tả đột phá " + (i + 1) });
  }
  src(s, "Các điểm trên dựa trên cách dự án được xây dựng, có trong mã nguồn và báo cáo; chưa đo so sánh trực tiếp với sản phẩm thương mại khác.");

  // ---------- 5. Timeline (reused)
  // ---------- 3. Timeline
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Hành trình phát triển 25/08 – 28/11/2026", { placeholder: "title" });
  const tl = [
    ["25/08", "Khởi tạo repo, nguồn camera Imou"],
    ["28/08", "Tải KTH, AVA, Open Images"],
    ["14–15/09", "Gói 16 GB trên VPS RTX 3090, train R3D, weapon, phone"],
    ["04/10", "Dao v2 train trên Kaggle"],
    ["07–13/10", "Dao v3 và train công khai trên DP-IT"],
    ["16/10", "Dao v4/S3 và bộ lọc điện thoại lên sản phẩm"],
    ["19/10", "Wi-Fi Sensing ESP32-C6"],
    ["01/11", "Thử nhận diện ngã và chạy"],
    ["25/11", "Nhận diện người quen, Messenger"],
    ["26–28/11", "Gợi ý ngã nhanh, kiểm chứng dữ liệu"],
  ];
  s.addShape(pres.shapes.LINE, { x: 1.25, y: 3.75, w: 10.8, h: 0, line: { color: C.accent5, width: 2 }, objectName: "Trục thời gian" });
  tl.forEach(([d, t], i) => {
    const x = 1.25 + i * 1.2;
    const up = i % 2 === 0;
    s.addShape(pres.shapes.OVAL, { x: x - 0.13, y: 3.62, w: 0.26, h: 0.26, fill: { color: C.accent1 }, line: { color: C.background1, width: 2 }, objectName: "Mốc " + (i + 1) });
    tbox(s, d, { x: x - 0.65, y: up ? 1.55 : 4.15, w: 1.3, h: 0.4, fontSize: 15, bold: true, color: C.accent1, align: "center", objectName: "Ngày " + (i + 1) });
    tbox(s, t, { x: x - 0.75, y: up ? 1.95 : 4.55, w: 1.5, h: 1.5, fontSize: 13, color: C.text1, align: "center", objectName: "Sự kiện " + (i + 1) });
  });
  tbox(s, "Nguồn: lịch sử Git (405 commit) và các báo cáo trong reports/", { x: 0.6, y: 6.4, w: 10, h: 0.35, fontSize: 11, color: C.accent5, objectName: "Nguồn" });



  // ---------- 6. Section
  pres.addSection({ title: "Dữ liệu và nơi lưu trữ" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Dữ liệu và nơi lưu trữ", { placeholder: "title" });
  s.addText("Mỗi bộ dữ liệu: ai tạo ra, link kiểm định, dự án đã làm gì với nó, đang lưu ở đâu", { placeholder: "body" });

  // ---------- 7. Storage map
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Dữ liệu đang được lưu ở đâu", { placeholder: "title" });
  const places = [
    ["GitHub bao0969/du-an", "CÒN", OK, "Mã vân tay của 109.440 file ảnh, video, nhãn; danh sách chia tập, biên nhận kiểm tra, file mô hình, báo cáo.", "reports/ · runs/ · public/models/"],
    ["Trang gốc của tác giả", "CÒN", OK, "Bản gốc của mọi bộ dữ liệu công khai, tải lại được để so mã.", "Link và DOI ở các bảng sau"],
    ["Máy \"Uncle Bao\"", "CẦN KIỂM TRA", CHECK, "Tập dao v4 (8.095 ảnh) và dữ liệu bộ lọc điện thoại, dùng cho mô hình đang chạy.", "E:\\du-an-work\\data\\datasets\\ và C:\\Users\\Uncle Bao\\Documents\\Codex\\2026-10-15\\…\\work\\data\\"],
    ["VPS RTX 3090", "CẦN KIỂM TRA", CHECK, "Gói 16 GB gồm 5 bộ dữ liệu, tải và train ngày 14–15/09.", "/home/ezycloudx-admin/visionai-work/du-an/datasets/external/vps-pack/"],
    ["Kaggle", "CẦN KIỂM TRA", CHECK, "Kết quả train mô hình dao v2 ngày 04/10.", "Notebook \"knife-v2 train lan 2\", file knife-v2-results.zip"],
    ["Máy DP-IT", "ĐÃ XOÁ", GONE, "KTH, AVA, Simuletic, dữ liệu dao công khai 10/2026, ảnh Imou, Wi-Fi thô.", "C:\\Users\\DP-IT\\Downloads\\du-an\\datasets\\ và C:\\Users\\DP-IT\\Downloads\\du-an-data\\"],
  ];
  places.forEach(([name, status, col, what, where], i) => {
    const x = 0.6 + (i % 3) * 4.1, y = 1.4 + Math.floor(i / 3) * 2.7;
    card(s, x, y, 3.8, 2.5, C.background2, "Nơi lưu " + (i + 1));
    tbox(s, name, { x: x + 0.25, y: y + 0.2, w: 3.3, h: 0.4, fontSize: 17, bold: true, color: C.text1, objectName: "Tên nơi lưu " + (i + 1) });
    chip(s, status, col, x + 0.25, y + 0.65, status.length > 8 ? 1.7 : 1.2, "Trạng thái nơi lưu " + (i + 1));
    tbox(s, what, { x: x + 0.25, y: y + 1.1, w: 3.3, h: 0.75, fontSize: 13, color: C.text1, objectName: "Nội dung nơi lưu " + (i + 1) });
    tbox(s, where, { x: x + 0.25, y: y + 1.85, w: 3.3, h: 0.6, fontSize: 11, color: C.accent5, fontFace: "Courier New", objectName: "Đường dẫn " + (i + 1) });
  });

  // ---------- 8-11. Per-source verification tables
  const COLS = ["Bộ dữ liệu và tác giả", "Link kiểm định", "Dự án đã làm gì", "Đang lưu ở đâu", "Kết quả kiểm"];
  const W5 = [2.45, 2.55, 2.55, 2.6, 1.95];

  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Video té ngã và chạy: nguồn kiểm định (1/2)", { placeholder: "title" });
  tbl(s, [hdr(COLS), ...band([
    ["GMDCSA-24\nEkram Alam và cộng sự, 2024 · MIT", "github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos (commit d3edb5d)", "Tải 15/09; chia 160 video theo 4 người; train mô hình ngã R3D và mô hình ngã/chạy", "VPS: vps-pack/gmdcsa24-fall/\nGitHub: danh sách mã và danh sách chia tập", st("Khớp 170/170 file: 160 video, 8 CSV nhãn, 2 file mô tả; file nén Zenodo khớp mã (28/11)", OK)],
    ["CAUCAFall v4\nĐH Cauca và ĐH Amazonia · CC BY 4.0", "doi.org/10.17632/7w7fccy7ky.4 (Mendeley Data)", "Chuyển video thành khung xương; train mô hình ngã/chạy đang chạy", "Tải lại trên máy cloud 25/11 (máy tạm, đã đóng)\nGitHub: kết quả kiểm", st("Khớp 20.199 file với mã của tác giả: 100 video + 20.099 file nhãn (25/11)", OK)],
    ["Running Posture Analysis v1\nIan Chester Tabumpama · CC BY 4.0", "doi.org/10.17632/9cr3fjhrzy.1 (Mendeley Data)", "Nhóm theo từng người chạy; train 33 clip, 60 clip chỉ để đối chiếu", "Như CAUCAFall\nGitHub: kết quả kiểm", st("Khớp 93/93 video (01/11 và 25/11)", OK)],
    ["SPHAR (UT-Interaction, VIRAT, MEVA)\nAlexander Melde · MIT, CC BY 4.0", "github.com/AlexanderMelde/SPHAR-Dataset", "Chỉ lấy phần có giấy phép cho phép; train mô hình ngã/chạy", "VPS: vps-pack/sphar-permissive/\nGitHub: mã của 236 file (235 video + 1 danh sách)", st("Tải lại 28/11: khớp 235/235 video", OK)],
  ])], W5);
  src(s, "Bằng chứng trên GitHub: reports/vps-2026-09-15/, reports/fall-transition-20261125/verification.json, reports/training-data-provenance-20261128/rehash-gmdcsa24.json");

  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Video hành động: nguồn kiểm định (2/2)", { placeholder: "title" });
  tbl(s, [hdr(COLS), ...band([
    ["KTH Actions\nViện Công nghệ Hoàng gia KTH · dùng cho nghiên cứu", "csc.kth.se/cvap/actions", "Tải 28/08 (6 gói, 1,15 GB); lập danh sách 599 clip; không dùng cho mô hình đang chạy", "DP-IT: …\\du-an\\datasets\\extracted\\kth\\\nGitHub: datasets/metadata/kth*.jsonl", st("Tải lại 28/11: 6/6 gói khớp từng byte; 599 video", OK)],
    ["AVA v2.2 (chỉ nhãn)\nGoogle Research · dùng cho nghiên cứu", "research.google.com/ava", "Tải 28/08; thống kê 422.807 nhãn theo lớp hành động", "DP-IT (đã xoá)\nGitHub: datasets/\nDATASET_STATUS.json", st("Tải lại 28/11: khớp từng byte; đếm lại đúng 422.807 nhãn", OK)],
    ["CAP (bản kiểm tra)\nVisym Labs · CC BY 4.0", "github.com/visym/cap", "Tải về VPS 14/09; chưa dùng để train", "VPS: vps-pack/cap-val/\nGitHub: mã của 145 file (94 video, 47 nhãn JSON, 4 file khác)", st("Tải lại 28/11: khớp 145/145 file", OK)],
  ])], W5);
  src(s, "Bằng chứng trên GitHub: datasets/DATASET_STATUS.json, datasets/metadata/, reports/vps-2026-09-15/dataset-sha256.txt.gz");

  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Ảnh có nhãn khung: nguồn kiểm định (1/2)", { placeholder: "title" });
  tbl(s, [hdr(COLS), ...band([
    ["OD-WeaponDetection (Sohas, Knife_detection)\nĐH Granada · CC BY-SA 4.0", "github.com/ari-dasci/OD-WeaponDetection", "Gom nhóm ảnh trùng, chia tập; train mô hình dao, vũ khí, bộ lọc điện thoại", "VPS: vps-pack/od-weapon-detection/\nMáy Uncle Bao: E:\\du-an-work\\data\\datasets\\", st("Tải lại 28/11: khớp 63.129/63.129 file (46.241 ảnh + 16.882 file nhãn + 6 file tài liệu, nén). Trong đó 1.355 ảnh thuộc tập kiểm tra cuối của dao v4, có biên nhận từng ảnh", OK)],
    ["Open Images V7\nGoogle · nhãn CC BY 4.0, ảnh CC BY 2.0", "storage.googleapis.com/openimages/web", "Chọn ảnh dao và vật dễ nhầm; cách ly ảnh bị gán nhãn sai", "Máy Uncle Bao: E:\\du-an-work\\…\nDP-IT: du-an-data (đã xoá)", st("26 ảnh tải lại khớp mã (10/2026)", OK)],
    ["COCO 2017\nCOCO Consortium · nhãn CC BY 4.0", "cocodataset.org", "Chọn ảnh người cầm dao và ảnh âm; bỏ 153 ảnh có giấy phép cấm chỉnh sửa", "Máy Uncle Bao: …\\work\\data\\phone-verifier-20261016b\\ và E:\\du-an-work\\…", st("Cần lấy từ máy Uncle Bao", CHECK)],
  ])], W5);
  src(s, "Bằng chứng trên GitHub: reports/knife-v4/ (kế hoạch train, biên nhận 1.431 ảnh test), reports/public-knife-data-audit-20261012.md, public/models/*/ATTRIBUTION.md");

  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Ảnh có nhãn khung: nguồn kiểm định (2/2)", { placeholder: "title" });
  tbl(s, [hdr(COLS), ...band([
    ["FPI-Det\nKvCgRv · MIT", "github.com/KvCgRv/FPI-Det", "Train mô hình phát hiện dùng điện thoại phone_fpi_v1", "VPS: vps-pack/fpi-det/\nGitHub: danh sách mã, trọng số mô hình", st("Tải lại 28/11: khớp 45.759/45.759 file (22.879 ảnh + 22.879 nhãn + 1 file nén)", OK)],
    ["Simuletic CCTV knife\nSimuletic · CC BY 4.0", "github.com/Simuletic/cctv-knife-detection-dataset", "Thêm vào train mô hình dao v3 (không đưa vào sản phẩm)", "DP-IT: …\\du-an\\datasets\\external\\cctv-knife\\ (đã xoá)\nGitHub: tên 114 ảnh", st("Đã xoá; còn danh sách tên ảnh", GONE)],
    ["Tập dao v4 (gộp từ 3 nguồn trên)\nDo dự án gộp và duyệt lại", "Gồm OD-WeaponDetection, Open Images, COCO", "Gộp, duyệt, cách ly ảnh lỗi; 8.095 ảnh dùng train mô hình dao đang chạy", "Máy Uncle Bao: E:\\du-an-work\\data\\datasets\\yolo-knife-reviewed-quarantine-v4-20261015\\", st("Đường dẫn ghi trong file mô hình; mã danh sách aaf8d3c7…", OK)],
  ])], W5);
  src(s, "Bằng chứng trên GitHub: public/models/knife/model.onnx (đường dẫn dữ liệu ghi bên trong file), reports/knife-v4/student-plan.json, reports/knife-synthetic-*.json");

  // ---------- 11b. Full data inventory: videos
  const INV = ["Bộ dữ liệu", "Video", "Ảnh", "File nhãn / số nhãn", "Dung lượng, ghi chú"];
  const WINV = [3.0, 1.5, 1.6, 3.0, 3.0];
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Toàn bộ dữ liệu đã thu thập (1/3): video", { placeholder: "title" });
  tbl(s, [hdr(INV), ...band([
    ["GMDCSA-24 (té ngã)", "160", "—", "8 file CSV: mỗi video 1 dòng nhãn", "1,1 GB; 4 người"],
    ["CAUCAFall v4 (té ngã)", "100", "20.009 (khung có sẵn của tác giả)", "19.999 file nhãn từng khung + 100 file tên loại", "Mendeley Data"],
    ["Running Posture Analysis v1 (chạy)", "93", "—", "Nhãn theo người chạy", "1,27 GB"],
    ["SPHAR: UT-Interaction, VIRAT, MEVA", "235", "—", "1 file JSON danh sách clip", "Phần đã lọc giấy phép"],
    ["CAP bản kiểm tra (hoạt động)", "94", "77.817 khung trong video", "47 file JSON nhãn hoạt động", "0,9 GB"],
    ["KTH Actions (6 hành động)", "599", "289.716 khung trong video", "Nhãn theo thư mục; cắt thành 12.627 đoạn", "1,15 GB (6 gói); 160×120, 25 khung/giây"],
    ["AVA v2.2 (chỉ nhãn)", "299 phim (không tải video)", "234.630 khung có nhãn sẵn", "1.105.692 dòng nhãn, 426.346 khung người; dự án chọn 422.807 nhãn", "7,7 MB; 1 khung/giây, 15 phút mỗi phim"],
    [{ text: "Tổng video", options: { bold: true } }, { text: "1.281", options: { bold: true } }, "", "", ""],
  ])], WINV);
  src(s, "Đếm từ danh sách file trên GitHub: reports/vps-2026-09-15/dataset-files.txt.gz, datasets/DATASET_STATUS.json, reports/fall-transition-20261125/verification.json, reports/temporal-lr-v2-production-audit.md");

  // ---------- 11c. Full data inventory: images
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Toàn bộ dữ liệu đã thu thập (2/3): ảnh", { placeholder: "title" });
  tbl(s, [hdr(INV), ...band([
    ["OD-WeaponDetection (dao, súng, vật cầm tay)", "—", "46.241", "16.882 file nhãn khung: 5.862 YOLO + 11.020 XML", "Trên VPS 15/09"],
    ["FPI-Det (người dùng điện thoại)", "—", "22.879", "22.879 file YOLO: 39.534 khung (đầu, điện thoại, đang dùng)", "Trên VPS 15/09"],
    ["Open Images V7 (dao, vật dễ nhầm)", "—", "858+ ảnh chọn", "1.158 nhãn khung (08/2026)", "696 ảnh dao cho v3; 162 ảnh kiểm tra v1"],
    ["COCO 2017 (người cầm dao, ảnh âm)", "—", "4.577 ảnh chọn", "Nhãn khung COCO", "3.363 cho dao v3; 1.214 để đo người, điện thoại"],
    ["Simuletic CCTV knife", "—", "114", "114 file YOLO (người, dao)", "99 học, 15 kiểm tra"],
    ["Tập dao v2 (gộp)", "—", "6.515", "Nhãn khung dao", "4.222 / 1.151 / 1.142"],
    ["Tập dao v4 (gộp, duyệt lại)", "—", "8.095", "Nhãn khung dao", "5.204 / 1.460 / 1.431"],
    [{ text: "Tổng ảnh gốc đã tải", options: { bold: true } }, "", { text: "69.234+", options: { bold: true } }, "", "OD-Weapon + FPI-Det + Simuletic, chưa tính ảnh chọn từ COCO và Open Images"],
  ])], WINV);
  src(s, "Tập dao v2, v4 được gộp từ các nguồn trên nên không cộng thêm vào tổng. Nguồn: reports/vps-2026-09-15/, reports/knife-v2-evaluation-20261004.md, reports/knife-v3-evaluation-20261007.md, reports/knife-v4/student-plan.json");

  // ---------- 11d. Measurement-only and own data
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Toàn bộ dữ liệu đã thu thập (3/3): dữ liệu đo và tự thu", { placeholder: "title" });
  tbl(s, [hdr(["Bộ dữ liệu", "Số lượng", "Dùng để"]), ...band([
    ["LFW (khuôn mặt)", "6.000 cặp ảnh", "Đo nhận diện người quen"],
    ["EVIORA-HAR (té ngã, người cao tuổi)", "180 clip: 90 ngã, 60 sinh hoạt, 30 ngồi xuống", "Đo gợi ý ngã nhanh"],
    ["UB-SuitFall · Le2i · URFall · HQFDS", "108 · 190 · 70 · 500 clip", "Đo gợi ý ngã nhanh"],
    ["HAR Politehnica (ngồi xổm, cúi, loạng choạng)", "319 clip", "Đo gợi ý ngã nhanh"],
    ["Wi-Fi CSI công khai: BUET, ESPectre", "78 + 112 bản ghi", "Train và so sánh mô hình Wi-Fi"],
    [{ text: "Camera Imou văn phòng 05/10 (tự thu)", options: { bold: true } }, "16 khung hình", "Đo mô hình dao"],
    [{ text: "Camera Imou văn phòng 12/10 (tự thu)", options: { bold: true } }, "155 + 396 khung; 245 khung gắn nhãn tay", "Train thử dao knife-cam, đo mô hình"],
    [{ text: "Wi-Fi tại bàn 19/10 (tự thu)", options: { bold: true } }, "137.590 bản ghi; 16 lần vẫy tay, 19 lần đi lại", "Đo cảm biến Wi-Fi"],
  ])], [4.4, 4.2, 3.5]);
  src(s, "Nguồn: reports/face-identity-20261125.md, reports/fall-eviora-20261126.md, reports/fall-fastdrop-clean-20261126.md, reports/fall-squat-20261126.md, reports/wifi-har-benchmark-20261019/, docs/diem-yeu-camera-giam-sat.md");

  // ---------- 11e. What is inside each file type
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Trong các file dữ liệu có gì", { placeholder: "title" });
  tbl(s, [hdr(["Loại file", "Có ở bộ nào", "Bên trong ghi gì"]), ...band([
    ["Video .mp4 / .avi / .MOV", "GMDCSA-24, CAUCAFall, Running Posture, SPHAR, CAP, KTH", "Đoạn phim gốc của tác giả; dự án cắt ra thành khung hình"],
    ["Ảnh .jpg / .png", "OD-WeaponDetection, FPI-Det, Simuletic, Open Images, COCO, CAUCAFall", "Một ảnh chụp hoặc một khung hình cắt từ video"],
    ["Nhãn YOLO .txt", "OD-WeaponDetection (5.862), FPI-Det (22.879), Simuletic (114)", "Mỗi dòng là một đối tượng: số loại + tâm, rộng, cao của khung (tỉ lệ 0–1). Ví dụ loại: dao, súng, người, đầu, điện thoại"],
    ["Nhãn XML (Pascal VOC)", "OD-WeaponDetection (11.020)", "Tên đối tượng + toạ độ 4 góc khung trên ảnh"],
    ["Nhãn từng khung .txt", "CAUCAFall (19.999 + 100 file tên loại)", "Mỗi file ứng với 1 khung hình: 0 = không ngã, 1 = ngã, kèm khung người"],
    ["Bảng nhãn .csv", "GMDCSA-24 (8), AVA, Open Images", "GMDCSA: mỗi video 1 dòng: độ dài, giờ quay, trang phục, mô tả, đoạn thời gian ngã (ví dụ \"Falling 3,4–6 s\"). AVA, Open Images: mỗi dòng 1 khung người hoặc đồ vật + nhãn"],
    ["Nhãn .json", "CAP (47), SPHAR (1)", "CAP: nhãn hoạt động của từng video. SPHAR: danh sách clip đã tải, nguồn, giấy phép, mã vân tay"],
    ["Danh sách mã vân tay .txt.gz", "GitHub: reports/vps-2026-09-15/", "Mỗi dòng: mã SHA-256 + đường dẫn của 1 file (109.440 dòng)"],
  ])], [2.6, 3.9, 5.6], 1.35, 13);
  src(s, "Định dạng đọc từ chính dữ liệu và mã nguồn: training/ingest_*.py, training/prepare_knife_v2_dataset.py, training/prepare_external_cctv.py");

  // ---------- 11f. Video → frames for the fall/running model
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Cắt khung hình từ video: mô hình té ngã và chạy", { placeholder: "title" });
  tbl(s, [hdr(["Bộ video", "Số clip (học / kiểm tra / kiểm tra cuối)", "Khung hình gốc (học / kiểm tra / kiểm tra cuối)", "Khung xương cắt để học (3 khung/giây)", "Nhãn do ai gắn"]), ...band([
    ["GMDCSA-24", "80 / 43 / 35", "17.067 / 8.477 / 8.302", "≈ 1.967", "Tác giả: đoạn thời gian ngã trong file CSV"],
    ["CAUCAFall v4", "60 / 20 / 20", "12.114 / 3.794 / 3.969", "≈ 1.817", "Tác giả: nhãn từng khung, 19.999 khung"],
    ["Running Posture v1", "20 / 6 / 7 (+60 chỉ đối chiếu)", "17.400 / 5.220 / 6.090", "≈ 1.740", "Tác giả: nhãn \"chạy\" theo từng người"],
    ["SPHAR (UT-Interaction, VIRAT, MEVA)", "568 / 125 / 125 (+773 chỉ đối chiếu)", "179.874 / 49.699 / 25.709", "≈ 19.274", "Tác giả: nhãn theo tên clip (đấm, đá, đẩy, đi, ngồi…)"],
    [{ text: "Tổng", options: { bold: true } }, { text: "728 / 194 / 187", options: { bold: true } }, { text: "226.455 / 67.190 / 44.070", options: { bold: true } }, { text: "≈ 24.798", options: { bold: true } }, "Dự án gộp nhãn gốc thành: ngã, chạy, bình thường"],
  ])], [2.4, 2.4, 2.8, 1.9, 2.6], 1.35, 12);
  card(s, 0.6, 5.0, 12.1, 1.3, C.background2, "Giải thích cắt khung");
  tbox(s, [
    { text: "Cách cắt: ", options: { bold: true } },
    { text: "lấy khung xương người 3 lần mỗi giây, ghép thành đoạn 3 giây, cứ 0,5 giây một đoạn. Clip quá ngắn hoặc không thấy người bị loại, còn 410 / 120 / 104 clip, tạo ra 3.999 / 1.350 / 976 đoạn để học và kiểm tra.", options: { breakLine: true } },
    { text: "Khung hình gốc được đếm lại ngày 28/11 trên video tải lại từ trang tác giả (193/193 video Mendeley khớp mã); khung xương = thời lượng × 3.", options: { fontSize: 12, color: C.accent5 } },
  ], { x: 0.85, y: 5.1, w: 11.6, h: 1.15, fontSize: 13, color: C.text1, objectName: "Nội dung giải thích cắt khung" });
  src(s, "Chia tập dựng lại bằng chính mã chia dữ liệu của dự án (training/ingest_*.py), khớp số clip trong reports/fall-transition-20261125/.");

  // ---------- 11g. Other video → frame cuts
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Cắt khung hình từ video: các mô hình khác", { placeholder: "title" });
  tbl(s, [hdr(["Video", "Khung hình gốc", "Cắt ra để train / gắn nhãn", "Nhãn do ai gắn", "Dùng cho"]), ...band([
    ["GMDCSA-24 bản 2.0, 160 video", "34.172 khung (1.289 giây)", "Mỗi clip lấy 32 khung, ảnh 112×112: 160 × 32 = 5.120 khung (91 / 37 / 32 clip)", "Tác giả: ngã / sinh hoạt theo thư mục", "Mô hình ngã R3D"],
    ["KTH, 599 video (25 người)", "289.716 khung (11.589 giây); học / kiểm tra / kiểm tra cuối: 194.672 / 47.092 / 47.952", "Đoạn 32 khung (1,28 giây), bước 16 khung: tối đa 17.228 đoạn, giữ 12.627 đoạn thấy rõ người; 408 / 95 / 96 clip", "Tác giả: 6 hành động theo thư mục", "Mô hình hành động KTH"],
    ["Camera Imou văn phòng 12/10", "Luồng SD trực tiếp", "Cắt 155 + 396 khung; gắn nhãn tay 245 khung: 91 có dao, 64 không cầm (buổi a, b), 76 cầm dao, 14 không (buổi c)", { text: "Chủ dự án gắn nhãn tay", options: { bold: true } }, "Train thử dao knife-cam (91 khung), đo mô hình"],
    ["Camera Imou văn phòng 05/10", "Ảnh chụp màn hình camera", "Cắt 16 khung; ghi nhận 2 lần cầm dao", { text: "Chủ dự án chứng kiến", options: { bold: true } }, "Đo mô hình dao"],
    ["AVA v2.2, 299 phim (chỉ nhãn)", "Không tải video; 234.630 khung đã có nhãn (1 khung/giây)", "Không cắt; chọn 422.807 nhãn người – hành động: học 330.650, kiểm tra 92.157", "Google gắn nhãn", "Thống kê lớp; không train mô hình đang chạy"],
    ["Video Sohas (OD-WeaponDetection)", "Video YouTube của tác giả", "Tác giả đã cắt sẵn thành ảnh; tập dao v4 dùng 1.355 ảnh Sohas để kiểm tra cuối", "Tác giả: khung dao", "Mô hình dao"],
  ])], [2.5, 2.0, 3.7, 1.9, 2.0], 1.35, 13);
  src(s, "KTH và AVA tải lại, đếm lại 28/11; kích thước file khớp ghi chép 28/08. Nguồn: runs/visionai/fall_r3d18_v2/args.yaml (32 khung, 112 px), reports/temporal-lr-v2-production-audit.md, docs/diem-yeu-camera-giam-sat.md, PROJECT_STATUS.md (12/10), reports/knife-v4/test-receipt.json");

  // ---------- 12. Own data
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Dữ liệu và nhãn do chủ dự án tự thu", { placeholder: "title" });
  tbl(s, [hdr(["Dữ liệu", "Thu khi nào, bằng gì", "Nhãn", "Đang lưu ở đâu", "Dùng để"]), ...band([
    ["Ảnh camera Imou văn phòng", "05/10/2026, camera Imou của văn phòng", "Chủ dự án chứng kiến và ghi nhận 2 lần cầm dao trong 16 khung hình", "DP-IT: thư mục imou-review-2026-10-05 (đã xoá)\nGitHub: mô tả, giờ chụp, điểm mô hình", "Đo mô hình dao"],
    ["Ảnh camera Imou văn phòng", "12/10/2026 buổi sáng, luồng SD của camera Imou", "245 khung gắn nhãn tay: 91 có dao + 64 không cầm (buổi a, b); 76 cầm dao + 14 không (buổi c)", "DP-IT: C:\\Users\\DP-IT\\Downloads\\du-an-data\\office-camera-2026-10-12\\ (đã xoá)\nGitHub: điểm số từng buổi", "Train thử dao knife-cam v1, v2; đo mô hình"],
    ["Wi-Fi CSI tại bàn làm việc", "19/10/2026 16:00 – 24:00, bo mạch ESP32-C6", "Có người / vắng theo trạng thái máy tính mỗi giây; 137.590 bản ghi", "DP-IT: C:\\Users\\DP-IT\\Downloads\\du-an-data\\wifi-csi\\site-2026-10-19\\ (đã xoá)\nGitHub: thống kê", "Đánh giá cảm biến Wi-Fi"],
    ["Thử nghiệm Wi-Fi có người làm mẫu", "19/10/2026, văn phòng", "Vẫy tay 16 lần, đi lại 19 lần, do người vận hành ghi nhãn", "GitHub: reports/wifi-recognition-20261019/", "Đánh giá cảm biến Wi-Fi"],
  ])], [2.3, 2.3, 2.7, 3.1, 1.7]);
  src(s, "Bằng chứng trên GitHub: reports/knife-v3-evaluation-20261007.md, docs/diem-yeu-camera-giam-sat.md, PROJECT_STATUS.md (12/10), reports/wifi-desk-capture-20261019/, reports/wifi-recognition-20261019/");

  // ---------- 13. Video samples
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Ví dụ video và nhãn: GMDCSA-24", { placeholder: "title" });
  [["gmd_a.jpg", "Clip ngã, giây 1,2"], ["gmd_b.jpg", "Cùng clip, giây 4,5: người đã nằm sàn"], ["gmd_c.jpg", "Clip sinh hoạt thường"]].forEach(([f, cap], i) => {
    const x = 0.6 + i * 4.1;
    pic(s, f, x, 1.4, 3.8, 2.85, "Khung hình GMDCSA-24: " + cap, "Ảnh GMDCSA " + (i + 1));
    tbox(s, cap, { x, y: 4.33, w: 3.8, h: 0.35, fontSize: 14, color: C.text1, objectName: "Chú thích GMDCSA " + (i + 1) });
  });
  card(s, 0.6, 4.85, 12.1, 1.75, C.background2, "Khung nguồn");
  tbox(s, [
    { text: "Nhãn gốc của tác giả (file Subject 4/Fall.csv): ", options: { bold: true } },
    { text: "\"03.mp4, 06 s, Walking then falling (forward) view 1.\"", options: { italic: true, breakLine: true } },
    { text: "Tác giả: Ekram Alam và cộng sự (MIT). Link: github.com/ekramalam/GMDCSA24-A-Dataset-for-Human-Fall-Detection-in-Videos", options: { breakLine: true } },
    { text: "Lưu: VPS vps-pack/gmdcsa24-fall/. Kiểm 28/11: tải lại từ link trên, 170/170 file khớp mã ghi ngày 15/09.", options: {} },
  ], { x: 0.85, y: 5.0, w: 11.6, h: 1.5, fontSize: 14, color: C.text1, objectName: "Nội dung nguồn" });

  // ---------- 14. Image samples
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu và nơi lưu trữ" });
  s.addText("Ví dụ ảnh và nhãn khung: dao trong camera", { placeholder: "title" });
  pic(s, "knife_0.jpg", 0.6, 1.4, 4.2, 2.8, "Ảnh Simuletic: người và dao có khung nhãn", "Ảnh dao 1");
  pic(s, "knife_1.jpg", 5.0, 1.4, 4.98, 2.8, "Ảnh Simuletic: kho hàng, người cầm dao có khung nhãn", "Ảnh dao 2");
  tbox(s, "Khung xanh: người, khung cam: dao, vẽ từ file nhãn gốc. Tác giả: Simuletic (CC BY 4.0), github.com/Simuletic/cctv-knife-detection-dataset. Bản dự án dùng từng nằm ở DP-IT (đã xoá).", { x: 0.6, y: 4.3, w: 9.4, h: 0.6, fontSize: 12, color: C.accent5, objectName: "Chú thích Simuletic" });
  pic(s, "hardneg.jpg", 0.6, 5.0, 4.4, 1.68, "Ảnh duyệt nhầm lẫn: dĩa và thìa bị nhận nhầm là dao", "Ảnh duyệt âm tính");
  tbox(s, [
    { text: "Ảnh do dự án duyệt", options: { bold: true, breakLine: true } },
    { text: "Dĩa và thìa bị mô hình nhận nhầm là dao. Ảnh bị gán nhãn sai được cách ly khỏi tập train. Lưu: GitHub reports/knife-hard-negative-review.jpg.", options: {} },
  ], { x: 5.25, y: 5.0, w: 4.75, h: 1.7, fontSize: 14, color: C.text1, objectName: "Giải thích duyệt" });
  card(s, 10.25, 1.4, 2.45, 5.25, C.background2, "Khung con số");
  tbox(s, [
    { text: "3.720", options: { bold: true, fontSize: 28, color: C.accent1, breakLine: true } },
    { text: "ảnh có dao trong tập v4", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 10, breakLine: true } },
    { text: "4.375", options: { bold: true, fontSize: 28, color: C.accent1, breakLine: true } },
    { text: "ảnh không có dao, dễ nhầm", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 10, breakLine: true } },
    { text: "46", options: { bold: true, fontSize: 28, color: C.accent3, breakLine: true } },
    { text: "ảnh bị loại sau khi duyệt bằng mắt", options: { fontSize: 14 } },
  ], { x: 10.45, y: 1.6, w: 2.1, h: 4.9, color: C.text1, objectName: "Con số dao" });

  // ---------- 15. Section models & features
  pres.addSection({ title: "Mô hình và chức năng" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Mô hình và chức năng" });
  s.addText("Mô hình và chức năng", { placeholder: "title" });
  s.addText("Dữ liệu trên đã được dùng để huấn luyện những mô hình nào, và sản phẩm làm được gì", { placeholder: "body" });

  // ---------- 16. Models
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Các mô hình chính đã huấn luyện", { placeholder: "title" });
  tbl(s, [hdr(["Mô hình", "Train ở đâu, khi nào", "Dữ liệu train", "Bằng chứng còn", "Trạng thái"]), ...band([
    ["Dao S3", "Máy Uncle Bao, 16/10", "Tập dao v4, 8.095 ảnh", "File mô hình ghi đường dẫn dữ liệu", st("Đang chạy", OK)],
    ["Bộ lọc điện thoại", "Máy Uncle Bao, 16/10", "OD-WeaponDetection, COCO", "File mô hình ghi đường dẫn dữ liệu", st("Đang chạy", OK)],
    ["Ngã / chạy", "Máy cloud, 25/11", "GMDCSA-24, CAUCAFall, Running Posture, SPHAR", "Mã 20.292 file (193 video + 20.099 nhãn), kết quả tái lập", st("Đang chạy (thử)", OK)],
    ["R3D ngã v1, v2", "VPS, 15/09", "160 video GMDCSA-24", "Trọng số trên GitHub, khớp mã", { text: "Không dùng", options: {} }],
    ["Vũ khí weapon_v1", "VPS, 15/09", "OD-WeaponDetection", "Trọng số ghi đường dẫn dữ liệu", { text: "Không dùng", options: {} }],
    ["Điện thoại phone_fpi_v1", "VPS, 15/09", "FPI-Det", "Trọng số ghi đường dẫn dữ liệu", { text: "Không dùng", options: {} }],
    ["Dao v2", "Kaggle, 04/10", "OD-WeaponDetection, Open Images", "Báo cáo đánh giá", { text: "Đã thay", options: {} }],
    ["Dao v3", "DP-IT, 07/10", "Dao v2 + Open Images, COCO, Simuletic", "Báo cáo đánh giá", { text: "Không đạt", options: {} }],
    ["Dao công khai", "DP-IT, 12–13/10", "899 ảnh từ nguồn công khai", "Báo cáo đánh giá", { text: "Không đạt", options: {} }],
  ])], [2.2, 2.3, 3.4, 2.7, 1.5], 1.35, 13);
  src(s, "Mô hình có sẵn của bên khác, dự án không tự train: YOLO26s COCO, MediaPipe Pose, YuNet, SFace.");

  // ---------- 17a. How much data is needed
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Cần bao nhiêu dữ liệu để train một mô hình", { placeholder: "title" });
  const need = [
    ["1.500 ảnh", "mỗi loại đối tượng (ví dụ: dao) để chạy tốt ngoài thực tế"],
    ["10.000 nhãn", "khung đối tượng được gắn nhãn cho mỗi loại"],
    ["Vài trăm nhãn", "đủ để bắt đầu thử khi train tiếp từ mô hình có sẵn"],
  ];
  need.forEach(([n, t], i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.4, 3.8, 2.1, C.background2, "Khuyến nghị " + (i + 1));
    tbox(s, n, { x: x + 0.3, y: 1.6, w: 3.3, h: 0.8, fontSize: 32, bold: true, color: C.accent1, fontFace: THEME.headFontFace, objectName: "Số khuyến nghị " + (i + 1) });
    tbox(s, t, { x: x + 0.3, y: 2.45, w: 3.3, h: 0.95, fontSize: 15, color: C.text1, objectName: "Ý khuyến nghị " + (i + 1) });
  });
  tbox(s, "Nguồn: hướng dẫn thu thập và gắn nhãn dữ liệu của Ultralytics, hãng làm ra họ mô hình YOLO mà dự án dùng.", { x: 0.6, y: 3.6, w: 12.1, h: 0.4, fontSize: 12, color: C.accent5, objectName: "Nguồn khuyến nghị" });
  card(s, 0.6, 4.2, 12.1, 1.85, C.text2, "Cách dự án làm");
  tbox(s, [
    { text: "Vì sao dự án không cần tự gắn hàng trăm nghìn nhãn", options: { bold: true, fontSize: 18, color: C.background1, breakLine: true } },
    { text: "Dự án bắt đầu từ mô hình đã học sẵn trên COCO 2017 (118.287 ảnh train, 5.000 ảnh kiểm tra, 80 loại đối tượng), rồi dạy thêm bằng dữ liệu chuyên biệt: ảnh dao, video té ngã, ảnh điện thoại. Cách này gọi là học chuyển giao: mô hình đã biết \"người\" và \"đồ vật\" là gì, chỉ cần học thêm loại mới.", options: { fontSize: 15, color: C.background1 } },
  ], { x: 0.9, y: 4.38, w: 11.5, h: 1.6, objectName: "Nội dung cách làm" });

  // ---------- 17b. Data per model
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Lượng dữ liệu đã dùng cho từng mô hình", { placeholder: "title" });
  tbl(s, [hdr(["Mô hình", "Dữ liệu train", "Học / kiểm tra / kiểm tra cuối", "So với khuyến nghị"]), ...band([
    ["Phát hiện người (YOLO26s)", "COCO 2017, do Ultralytics train sẵn", "118.287 ảnh / 5.000 ảnh", st("Vượt xa", OK)],
    ["Người cầm dao (S3)", "Tập dao v4 từ 3 nguồn ảnh", "5.204 ảnh (2.996 có dao) / 1.460 / 1.431", st("Đạt mức 1.500 ảnh", OK)],
    ["Lọc điện thoại (5 loại)", "Ảnh cắt từ OD-WeaponDetection và COCO", "Số ảnh học: ghi trên máy Uncle Bao / kiểm tra: 46 điện thoại, 97 ví, 16 thẻ, 147 tiền", st("Cần bổ sung số liệu", CHECK)],
    ["Té ngã và chạy", "GMDCSA-24, CAUCAFall, Running Posture, SPHAR", "410 clip (69 clip ngã, 21 clip chạy) / 120 / 104", st("Còn ít, nên chỉ chạy thử", GONE)],
    ["Khuôn mặt (YuNet, SFace)", "Do OpenCV train sẵn", "Dự án đo trên 6.000 cặp ảnh LFW", { text: "Không cần train thêm", options: {} }],
    ["Vũ khí weapon_v1 (nghiên cứu)", "OD-WeaponDetection", "46.241 ảnh + 16.882 file nhãn, 60 vòng học", st("Đạt", OK)],
    ["Điện thoại phone_fpi_v1 (nghiên cứu)", "FPI-Det", "22.879 ảnh, 39.534 khung nhãn", st("Đạt", OK)],
    ["Té ngã R3D (nghiên cứu)", "GMDCSA-24", "160 video: 91 / 37 / 32", st("Còn ít", GONE)],
  ])], [3.0, 3.3, 3.9, 1.9]);
  src(s, "Nguồn: reports/knife-v4/student-plan.json, reports/fall-transition-20261125/pose-action-evaluation.json, reports/vps-2026-09-15/, runs/*/args.yaml, source_registry.csv");

  // ---------- 19b-d. Every training run
  const RUNH = ["Lần huấn luyện", "Ngày, máy", "Dữ liệu (học / kiểm tra / kiểm tra cuối)", "Số vòng train", "Kết quả"];
  const WRUN = [2.4, 2.0, 3.3, 1.9, 2.5];
  const runSlide = (title, rows, note) => {
    const sl = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
    sl.addText(title, { placeholder: "title" });
    tbl(sl, [hdr(RUNH), ...band(rows)], WRUN, 1.35, 12);
    src(sl, note);
    return sl;
  };
  runSlide("Toàn bộ 21 đợt huấn luyện (1/3): dao", [
    ["1. Dao v1 (YOLO)", "28/08, DP-IT", "Open Images V7; kiểm tra cuối 162 ảnh", "30 (tốt nhất vòng 28)", "Tìm 59,6%, đúng 66,8%"],
    ["2. Dao v2 (YOLOv8n)", "04/10, Kaggle T4", "4.222 / 1.151 / 1.142 ảnh", "106 (tốt nhất 81)", "34,2% ảnh dao; báo nhầm 2,1%"],
    ["3. Dao v3", "07/10, DP-IT", "Dữ liệu v2 + thêm 3.370 / 379 / 424 ảnh", "10", "Không tốt hơn v2"],
    ["4. Dao camera knife-cam v1, v2", "12/10, DP-IT", "91 khung camera văn phòng gắn nhãn tay", "Không ghi; lần 3 dừng", "v1 bắt 86% khung camera"],
    ["5. Dao công khai thử 1", "12/10, DP-IT", "900 ảnh", "4", "31/120 ảnh dao"],
    ["6. Dao công khai thử 2, 3", "12–13/10, DP-IT", "899 ảnh mỗi lần", "8 mỗi lần", "44/120 và 330/787 ảnh dao"],
    ["7. Dao v4 \"thầy\" (YOLO11m)", "15–16/10, Uncle Bao", "5.204 / 1.460 / 1.431 ảnh", "12", "Dạy lại cho mô hình trò"],
    ["8. Dao v4 \"trò\" (YOLO11s)", "16/10, Uncle Bao", "5.204 / 1.460 / 1.431 ảnh", "12", "90,9% ảnh dao; báo nhầm 2,27%"],
    ["9. Dao plan A, B → S3", "16/10, Uncle Bao", "Như v4; B bỏ 46 ảnh âm lỗi", "Không ghi; S3 = trung bình v4 và B", "S3: 244/263 ảnh dao"],
  ], "\"Không ghi\": số vòng không có trong hồ sơ trên GitHub; bản gốc nằm trên máy đã train. Nguồn: reports/knife-*.md, reports/knife-v4/*.json, training/configs/*.yaml, PROJECT_STATUS.md");
  runSlide("Toàn bộ 21 đợt huấn luyện (2/3): vũ khí, điện thoại, R3D", [
    ["10. Vũ khí thử (weapon_smoke)", "15/09, VPS RTX 3090", "OD-WeaponDetection", "1", "Chạy thử quy trình"],
    ["11. Vũ khí weapon_v1 (YOLO11m)", "15/09, VPS", "OD-WeaponDetection, 46.241 ảnh", "60", "Tìm 85,2%, đúng 94,9%"],
    ["12. Điện thoại thử (phone_fpi_smoke)", "15/09, VPS", "FPI-Det", "1", "Chạy thử quy trình"],
    ["13. Điện thoại phone_fpi_v1", "15/09, VPS", "FPI-Det, 22.879 ảnh", "55 (đặt 80)", "Tìm 89,1%, đúng 71,7%"],
    ["14. Bộ lọc điện thoại (YOLO11n-cls)", "16/10, Uncle Bao", "Ảnh cắt Sohas + COCO; kiểm tra 306 ảnh", "Không ghi", "Giữ 37/46 điện thoại; ví 31 → 7"],
    ["15. Té ngã R3D v1", "15/09, VPS", "160 video: 91 / 37 / 32", "11 (đặt 25)", "Tìm 37,5%, đúng 66,7%"],
    ["16. Té ngã R3D v2", "15/09, VPS", "160 video: 91 / 37 / 32", "14 (đặt 20)", "Tìm 77,1%, đúng 61,7%"],
  ], "Số vòng do quá trình train tự ghi trong runs/*/results.csv. Nguồn: runs/visionai/, runs/detect/, reports/vps-2026-09-15/, public/models/phone-verifier/ATTRIBUTION.md");
  runSlide("Toàn bộ 21 đợt huấn luyện (3/3): hành động, Wi-Fi", [
    ["17. Hành động KTH v1, v2 (đấm, chạy, đi)", "09/2026", "599 video, 289.716 khung → 12.627 đoạn; 408 / 95 / 96 clip", "500 (bản v2)", "Không dùng: KTH không phải camera giám sát"],
    ["18. Hành động khung xương (HGB)", "28/10", "390 / 102 / 108 clip; 3.658 đoạn học", "Cây quyết định, không theo vòng", "Chạy ngầm để đếm"],
    ["19. Đánh nhau/ngã, rồi ngã/chạy", "01/11 (2 lần)", "411 / 120 / 104 clip; 4.020 đoạn học", "Hồi quy logistic", "Test: ngã 9/23, chạy 6/7"],
    ["20. Ngã/chạy (đang chạy)", "25/11, máy cloud", "410 / 120 / 104 clip; 3.999 đoạn học", "Hồi quy logistic; đoạn nằm xuống ×5", "Test: ngã 13/23, chạy 6/7"],
    ["21. Wi-Fi học máy (4 loại mô hình)", "19/10, DP-IT", "190 bản ghi CSI công khai", "Logistic 20; mạng nơ-ron 6", "Không mô hình nào tốt hơn luật đang dùng"],
  ], "Nguồn: reports/candidate-temporal-lr*/, reports/temporal-lr-v2-production-audit.md, reports/pose-action-candidate-20261028/, reports/fall-running-20261101/, reports/fall-transition-20261125/, reports/wifi-har-benchmark-20261019/");

  // ---------- 17c. How to read accuracy
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Cách đọc chỉ số độ chính xác", { placeholder: "title" });
  const mt = [
    ["Tỉ lệ tìm thấy (Recall)", "Trong các trường hợp có thật, mô hình bắt được bao nhiêu.", "Ví dụ: 419/461 ảnh có dao được tìm thấy = 90,9%."],
    ["Độ đúng khi báo (Precision)", "Trong các lần mô hình báo, bao nhiêu lần là đúng.", "Ví dụ: 86,8% khung dao mô hình vẽ là dao thật."],
    ["Tỉ lệ báo nhầm", "Trong các trường hợp không có gì, mô hình báo sai bao nhiêu.", "Ví dụ: 22/970 ảnh không có dao bị báo = 2,27%."],
    ["mAP50", "Điểm tổng hợp tìm thấy và báo đúng, khung vẽ phải trùng nhãn từ 50% trở lên.", "Từ 0 đến 100%; càng cao càng tốt."],
  ];
  mt.forEach(([h, a, b], i) => {
    const x = 0.6 + (i % 2) * 6.15, y = 1.4 + Math.floor(i / 2) * 2.55;
    card(s, x, y, 5.95, 2.35, C.background2, "Chỉ số " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: y + 0.22, w: 5.35, h: 0.5, fontSize: 19, bold: true, color: C.accent1, objectName: "Tên chỉ số " + (i + 1) });
    tbox(s, a, { x: x + 0.3, y: y + 0.8, w: 5.35, h: 0.75, fontSize: 15, color: C.text1, objectName: "Nghĩa chỉ số " + (i + 1) });
    tbox(s, b, { x: x + 0.3, y: y + 1.55, w: 5.35, h: 0.65, fontSize: 14, italic: true, color: C.text1, objectName: "Ví dụ chỉ số " + (i + 1) });
  });

  // ---------- 17d. Metrics of live models
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Chỉ số độ chính xác: mô hình đang chạy", { placeholder: "title" });
  tbl(s, [hdr(["Mô hình", "Đo trên", "Tỉ lệ tìm thấy", "Độ đúng khi báo", "Tỉ lệ báo nhầm"]), ...band([
    ["Phát hiện người", "COCO val2017, 1.214 ảnh", "71,2% (người cỡ vừa, lớn: 88,3%)", "—", "3,2% ảnh không có người"],
    ["Phát hiện điện thoại", "COCO val2017", "47,0%", "—", "0,4% ảnh không có điện thoại"],
    ["Lọc điện thoại", "Ảnh kiểm tra OD-WeaponDetection", "Giữ đúng 37/46 điện thoại như trước khi lọc", "—", "Ví 31 → 7/97; thẻ 5 → 0/16; tiền 4 → 0/147"],
    ["Người cầm dao (v4, nền của S3)", "Tập kiểm tra cuối 1.431 ảnh, mở 1 lần", "90,9% ảnh (419/461); 95,7% khung hình video", "86,8% khung", "2,27% (22/970 ảnh)"],
    ["Té ngã", "Tập kiểm tra 104 clip", "56,5% (13/23 cú ngã)", "—", "2,5% (2/81 clip thường)"],
    ["Chạy", "Tập kiểm tra", "85,7% (6/7)", "—", "0% (0/97 clip)"],
    ["Nhận diện khuôn mặt", "LFW, 6.000 cặp ảnh", "Đúng 99,45%", "—", "0/3.000 cặp khác người bị nhận nhầm"],
  ])], [2.4, 2.6, 2.9, 1.6, 2.6]);
  src(s, "Nguồn: reports/coco-detector-yolo26s-20261012.md, reports/knife-v4/README.md, reports/fall-transition-20261125.md, reports/face-identity-20261125.md");

  // ---------- 17e. Metrics chart + research models
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Chỉ số độ chính xác: mô hình nghiên cứu", { placeholder: "title" });
  s.addChart(pres.charts.BAR, [
    { name: "Tỉ lệ tìm thấy", labels: ["Vũ khí weapon_v1", "Điện thoại phone_fpi_v1", "Té ngã R3D"], values: [85.2, 89.1, 77.1] },
    { name: "Độ đúng khi báo", labels: ["Vũ khí weapon_v1", "Điện thoại phone_fpi_v1", "Té ngã R3D"], values: [94.9, 71.7, 61.7] },
  ], {
    x: 0.6, y: 1.35, w: 7.4, h: 4.9, barDir: "col", barGrouping: "clustered",
    chartColors: [HEX.accent1, HEX.accent2], showValue: true, dataLabelPosition: "outEnd", dataLabelFontSize: 12, dataLabelFontFace: "+mn-lt", dataLabelColor: HEX.dk1, dataLabelFormatCode: "0.0\"%\"",
    catAxisLabelColor: HEX.dk1, catAxisLabelFontSize: 13, catAxisLabelFontFace: "+mn-lt", valAxisHidden: true, valAxisMaxVal: 100, valAxisMinVal: 0,
    valGridLine: { style: "none" }, catGridLine: { style: "none" }, showLegend: true, legendPos: "b", legendFontSize: 13, legendFontFace: "+mn-lt",
    showTitle: false, objectName: "Biểu đồ mô hình nghiên cứu",
  });
  card(s, 8.4, 1.45, 4.3, 4.8, C.background2, "Khung giải thích nghiên cứu");
  tbox(s, [
    { text: "Vũ khí weapon_v1", options: { bold: true, fontSize: 16, color: C.accent1, breakLine: true } },
    { text: "mAP50 91,9% trên tập kiểm tra của VPS.", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 8, breakLine: true } },
    { text: "Điện thoại phone_fpi_v1", options: { bold: true, fontSize: 16, color: C.accent1, breakLine: true } },
    { text: "mAP50 72,9%.", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 8, breakLine: true } },
    { text: "Té ngã R3D", options: { bold: true, fontSize: 16, color: C.accent1, breakLine: true } },
    { text: "37/48 cú ngã được bắt, nhưng 23/48 clip thường bị báo nhầm, nên không đưa vào sản phẩm.", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 8, breakLine: true } },
    { text: "Số đo do quá trình train tự ghi, lưu trong runs/*/results.csv và reports/vps-2026-09-15/.", options: { fontSize: 12, color: C.accent5 } },
  ], { x: 8.65, y: 1.65, w: 3.85, h: 4.5, color: C.text1, objectName: "Giải thích nghiên cứu" });

  // ---------- 18-19. Features (reused)
  // ---------- 18. Recognition features grid
  const feats = [
    [fa.FaUser, "Phát hiện người", "YOLO26s COCO", "Đang chạy"],
    [fa.FaChair, "Tư thế ngồi / đứng", "Khớp xương MediaPipe", "Đang chạy"],
    [fa.FaMobileAlt, "Điện thoại trong tay", "COCO + bộ lọc 5 lớp", "Đang chạy"],
    [gi.GiKnifeThrust, "Người cầm dao", "Dao S3, ngưỡng 0,35", "Thử nghiệm"],
    [fa.FaUserCheck, "Nhận diện người quen", "YuNet + SFace, có đồng ý", "Thử nghiệm"],
    [fa6.FaPersonFalling, "Té ngã", "Khung xương + kiểm chuyển động", "Thử nghiệm"],
    [fa.FaRunning, "Chạy", "Bộ phân loại dáng đi", "Thử nghiệm"],
    [fa.FaDrawPolygon, "Vùng cấm, đám đông", "Luật trên vị trí và số người", "Đang chạy"],
  ];
  const statusColor = { "Đang chạy": HEX.accent6, "Thử nghiệm": HEX.accent2 };
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Chức năng nhận diện", { placeholder: "title" });
  for (let i = 0; i < feats.length; i++) {
    const [Ic, name, how, st] = feats[i];
    const col = i % 4, row = Math.floor(i / 4);
    const x = 0.6 + col * 3.07, y = 1.45 + row * 2.55;
    card(s, x, y, 2.85, 2.3, C.background2, "Thẻ chức năng " + (i + 1));
    s.addShape(pres.shapes.OVAL, { x: x + 0.25, y: y + 0.25, w: 0.75, h: 0.75, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: "Nền biểu tượng " + (i + 1) });
    s.addImage({ data: await icon(Ic, "FFFFFF"), x: x + 0.42, y: y + 0.42, w: 0.41, h: 0.41, altText: name, objectName: "Biểu tượng " + (i + 1) });
    tbox(s, st, { x: x + 1.15, y: y + 0.45, w: 1.55, h: 0.35, fontSize: 12, bold: true, color: statusColor[st], objectName: "Trạng thái " + (i + 1) });
    tbox(s, name, { x: x + 0.25, y: y + 1.12, w: 2.4, h: 0.45, fontSize: 16, bold: true, color: C.text1, objectName: "Tên chức năng " + (i + 1) });
    tbox(s, how, { x: x + 0.25, y: y + 1.55, w: 2.4, h: 0.6, fontSize: 13, color: C.text1, objectName: "Cách làm " + (i + 1) });
  }
  tbox(s, "Đang tắt vì chưa có mô hình hợp lệ: đấm, tát, bạo lực, cầm vũ khí. Ứng dụng báo rõ lý do, không đoán.", { x: 0.6, y: 6.5, w: 12, h: 0.4, fontSize: 12, color: C.accent3, objectName: "Chức năng tắt" });

  // ---------- 19. Alerts & platforms
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình và chức năng" });
  s.addText("Cảnh báo, nguồn camera và nền tảng", { placeholder: "title" });
  const groups = [
    [fa.FaBell, "Cảnh báo", ["Lịch sử cảnh báo kèm ảnh bằng chứng", "Telegram", "Messenger qua Page \"Vision\"", "Zalo Bot, gọi điện Twilio (Desktop)"]],
    [fa.FaVideo, "Nguồn camera", ["Webcam, OBS Virtual Camera", "Imou Cloud", "RTSP và điều khiển PTZ ONVIF (Desktop)", "Ứng dụng di động xem camera"]],
    [fa.FaWifi, "Cảm biến Wi-Fi", ["Bo ESP32-C6 qua USB", "Phát hiện chuyển động, hiện diện", "Bật cảnh báo khi vắng người"]],
    [fa.FaDesktop, "Nền tảng", ["Web trên Vercel: visionai-vn.vercel.app", "VisionAI Desktop (Electron) 0.2.19", "Ứng dụng di động Expo", "Đăng nhập, giới hạn tần suất, ẩn bí mật"]],
  ];
  for (let i = 0; i < groups.length; i++) {
    const [Ic, h, items] = groups[i];
    const x = 0.6 + i * 3.07;
    card(s, x, 1.45, 2.85, 5.1, C.background2, "Nhóm " + (i + 1));
    s.addShape(pres.shapes.OVAL, { x: x + 0.25, y: 1.7, w: 0.75, h: 0.75, fill: { color: C.text2 }, line: { color: C.text2 }, objectName: "Nền biểu tượng nhóm " + (i + 1) });
    s.addImage({ data: await icon(Ic, "FFFFFF"), x: x + 0.42, y: 1.87, w: 0.41, h: 0.41, altText: h, objectName: "Biểu tượng nhóm " + (i + 1) });
    tbox(s, h, { x: x + 0.25, y: 2.6, w: 2.4, h: 0.45, fontSize: 17, bold: true, color: C.text1, objectName: "Tên nhóm " + (i + 1) });
    s.addText(items.map((t, k) => ({ text: t, options: { bullet: true, breakLine: k < items.length - 1 } })), { x: x + 0.25, y: 3.15, w: 2.45, h: 3.25, fontSize: 13, color: C.text1, paraSpaceAfter: 6, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách nhóm " + (i + 1) });
  }
  s.addNotes("Messenger, Zalo, Twilio cần cấu hình tài khoản; Messenger chưa thử trực tiếp với Meta. RTSP và PTZ chỉ có trên bản Desktop.");



  // ---------- 20. Section verification
  pres.addSection({ title: "Kiểm chứng" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Kiểm chứng" });
  s.addText("Kiểm chứng khi máy DP-IT đã bị xoá", { placeholder: "title" });
  s.addText("Ai cũng có thể tự kiểm tra lại, không cần máy DP-IT", { placeholder: "body" });

  // ---------- 21. 3 steps
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Tự kiểm tra một bộ dữ liệu trong 3 bước", { placeholder: "title" });
  const steps = [
    ["1", "Tải bản gốc", "Mở link kiểm định của tác giả và tải đúng phiên bản đã ghi (ví dụ GMDCSA-24, commit d3edb5d)."],
    ["2", "Tính mã vân tay", "Chạy: python -m training.provenance_audit rehash cho thư mục vừa tải."],
    ["3", "So với GitHub", "Công cụ so từng file với danh sách mã đã lưu trên GitHub từ ngày 15/09."],
  ];
  steps.forEach(([n, h, t], i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.45, 3.8, 3.0, C.background2, "Bước " + n);
    s.addShape(pres.shapes.OVAL, { x: x + 0.3, y: 1.7, w: 0.8, h: 0.8, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: "Số bước nền " + n });
    tbox(s, n, { x: x + 0.3, y: 1.82, w: 0.8, h: 0.6, fontSize: 26, bold: true, color: C.background1, align: "center", objectName: "Số bước " + n });
    tbox(s, h, { x: x + 1.3, y: 1.9, w: 2.3, h: 0.5, fontSize: 19, bold: true, color: C.text1, objectName: "Tên bước " + n });
    tbox(s, t, { x: x + 0.3, y: 2.75, w: 3.3, h: 1.6, fontSize: 15, color: C.text1, objectName: "Mô tả bước " + n });
  });
  card(s, 0.6, 4.75, 12.1, 1.75, C.text2, "Kết quả mẫu");
  tbox(s, [
    { text: "Đã làm thử ngày 28/11 với GMDCSA-24", options: { bold: true, fontSize: 18, color: C.background1, breakLine: true } },
    { text: "170/170 file khớp mã ghi trên VPS ngày 15/09; cả 160 video đều có trong danh sách chia tập để train mô hình ngã R3D. Trọng số R3D vẫn tải được từ GitHub và khớp mã.", options: { fontSize: 15, color: C.background1 } },
  ], { x: 0.9, y: 4.95, w: 11.5, h: 1.45, objectName: "Nội dung kết quả mẫu" });

  // ---------- 22. Verified list
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Những gì đã kiểm chứng ngày 28/11/2026", { placeholder: "title" });
  const checks = [
    ["6/6", "mô hình đang chạy khớp mã đã ghi trong dự án"],
    ["109.439", "trên 109.440 file trong danh sách VPS tải lại khớp mã; file còn lại là danh sách do chính dự án tạo"],
    ["9/9", "bộ dữ liệu tải lại khớp: OD-WeaponDetection, FPI-Det, GMDCSA-24, SPHAR, CAP, CAUCAFall, Running Posture (mã); KTH, AVA (kích thước)"],
    ["3/3", "bộ trọng số tải lại từ GitHub khớp mã (R3D, vũ khí, điện thoại)"],
    ["2/2", "file mô hình đang chạy có ghi sẵn đường dẫn tập dữ liệu train"],
    ["2/2", "mô hình gốc của Ultralytics dùng để bắt đầu train khớp mã"],
    ["749", "lần chạy kiểm tra tự động trên GitHub, giờ do máy chủ ghi"],
  ];
  checks.forEach(([n, t], i) => {
    const x = 0.6 + (i % 2) * 6.15, y = 1.4 + Math.floor(i / 2) * 1.32;
    card(s, x, y, 5.95, 1.17, C.background2, "Kiểm chứng " + (i + 1));
    tbox(s, n, { x: x + 0.25, y: y + 0.22, w: 2.0, h: 0.75, fontSize: 26, bold: true, color: C.accent6, fontFace: THEME.headFontFace, valign: "middle", objectName: "Số kiểm " + (i + 1) });
    tbox(s, t, { x: x + 2.3, y: y + 0.12, w: 3.45, h: 0.95, fontSize: 13, color: C.text1, valign: "middle", objectName: "Nội dung kiểm " + (i + 1) });
  });

  // ---------- 23. Scope
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Phạm vi tuyên bố cho đúng hồ sơ", { placeholder: "title" });
  const can = ["Chủ dự án đã tìm, tải, kiểm tra và chọn lọc 37 bộ dữ liệu", "Bộ dữ liệu nào train mô hình nào, kèm mã từng file", "Dữ liệu đang lưu ở đâu, nơi nào còn, nơi nào đã xoá", "Thời gian phát triển qua lịch sử GitHub", "Chức năng hiện có và số đo trên dữ liệu công khai"];
  const cannot = ["\"Toàn bộ dữ liệu đều dùng để train\": nhiều nguồn chỉ để đánh giá hoặc bị loại"];
  [["Chứng minh được", C.accent6, can], ["Không nên tuyên bố", C.accent3, cannot]].forEach(([h, col, items], i) => {
    const x = 0.6 + i * 6.15;
    card(s, x, 1.45, 5.95, 4.6, C.background2, "Cột phạm vi " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: 1.65, w: 5.3, h: 0.5, fontSize: 20, bold: true, color: col, objectName: "Tiêu đề phạm vi " + (i + 1) });
    s.addText(items.map((t, k) => ({ text: t, options: { bullet: true, breakLine: k < items.length - 1 } })), { x: x + 0.3, y: 2.3, w: 5.35, h: 3.6, fontSize: 17, color: C.text1, paraSpaceAfter: 12, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách phạm vi " + (i + 1) });
  });

  // ---------- 24. Actions
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Việc cần làm ngay để giữ bằng chứng", { placeholder: "title" });
  const todo = [
    ["Máy \"Uncle Bao\"", "Sao chép E:\\du-an-work\\data\\datasets\\ và …\\work\\data\\phone-verifier-20261016b\\ ra ổ khác. Tập dao v4 phải có mã danh sách aaf8d3c7…"],
    ["VPS", "Sao chép /home/ezycloudx-admin/visionai-work/du-an/datasets/ trước khi hết hạn thuê."],
    ["Kaggle", "Tải file knife-v2-results.zip từ notebook \"knife-v2 train lan 2\"."],
    ["GitHub", "Sao lưu toàn bộ repo kèm trọng số, tính mã vân tay bản sao và nhờ bên thứ ba xác nhận thời điểm (ví dụ vi bằng)."],
  ];
  todo.forEach(([h, t], i) => {
    const y = 1.45 + i * 1.25;
    card(s, 0.6, y, 12.1, 1.05, C.background2, "Việc " + (i + 1));
    tbox(s, h, { x: 0.9, y: y + 0.3, w: 2.6, h: 0.5, fontSize: 18, bold: true, color: C.accent1, objectName: "Nơi " + (i + 1) });
    tbox(s, t, { x: 3.5, y: y + 0.2, w: 9.0, h: 0.7, fontSize: 15, color: C.text1, valign: "middle", objectName: "Việc làm " + (i + 1) });
  });

  // ---------- 25. Conclusion
  s = pres.addSlide({ masterName: "TITLE", sectionTitle: "Kiểm chứng" });
  s.addText("Kết luận", { placeholder: "title" });
  s.addText([
    { text: "Dự án có hồ sơ rõ ràng về dữ liệu đã tìm, nơi lưu, link kiểm định, mô hình và chức năng, không phụ thuộc máy DP-IT.", options: { breakLine: true } },
    { text: "Chi tiết: reports/training-data-provenance-20261128.md trên GitHub", options: { fontSize: 15, color: C.accent1 } },
  ], { placeholder: "body" });
  [["37", "bộ dữ liệu"], ["21", "đợt huấn luyện"], ["405", "commit"]].forEach(([n, l], i) => {
    const y = 1.6 + i * 1.5;
    tbox(s, n, { x: 8.9, y, w: 1.8, h: 0.9, fontSize: 44, bold: true, color: C.accent1, fontFace: THEME.headFontFace, objectName: "Số kết " + (i + 1) });
    tbox(s, l, { x: 10.7, y: y + 0.25, w: 2.2, h: 0.5, fontSize: 18, color: C.background1, objectName: "Nhãn kết " + (i + 1) });
  });

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})().catch((e) => { console.error(e); process.exit(1); });
