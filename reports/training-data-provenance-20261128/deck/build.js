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

  // ---------- 1. Title
  pres.addSection({ title: "Mở đầu" });
  let s = pres.addSlide({ masterName: "TITLE", sectionTitle: "Mở đầu" });
  s.addText("VisionAI: hồ sơ bằng chứng dữ liệu và phát triển", { placeholder: "title" });
  s.addText([
    { text: "Nguồn dữ liệu ảnh, video, nhãn đã tìm kiếm, mô hình đã huấn luyện và chức năng hiện có", options: { breakLine: true } },
    { text: "Chủ dự án: bao0969 · Lập ngày 28/11/2026 · Repo GitHub bao0969/du-an", options: { fontSize: 14, color: C.accent1 } },
  ], { placeholder: "body" });
  s.addImage({ path: path.join(IMG, "app_live.jpg"), x: 8.15, y: 1.55, w: 4.7, h: 2.74, altText: "Giao diện Trung tâm giám sát VisionAI đang nhận diện người", objectName: "Ảnh giao diện" });
  tbox(s, "Giao diện VisionAI Control Desk khi đang giám sát (ảnh lưu trong reports/visionai-control-desk)", { x: 8.15, y: 4.4, w: 4.7, h: 0.6, fontSize: 11, color: C.background2, objectName: "Chú thích ảnh" });
  s.addNotes("Mở đầu: tài liệu tổng hợp bằng chứng từ repo GitHub, không dựa vào ổ cứng DP-IT đã bị xoá.");

  // ---------- 2. Summary stats
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Tóm tắt bằng chứng", { placeholder: "title" });
  const stats = [
    ["37", "nguồn dữ liệu công khai đã tìm và xem xét"],
    [">18 GB", "dữ liệu ảnh, video, nhãn đã tải về để train"],
    ["131.000+", "file dữ liệu có mã SHA-256 lưu trong hồ sơ"],
    ["9", "nhóm mô hình đã tự huấn luyện có hồ sơ"],
    ["405", "commit từ 25/08 đến 28/11/2026"],
    ["6/6", "mô hình đang chạy khớp hash đã khai báo"],
  ];
  stats.forEach(([big, label], i) => {
    const col = i % 3, row = Math.floor(i / 3);
    const x = 0.6 + col * 4.1, y = 1.45 + row * 2.6;
    card(s, x, y, 3.8, 2.3, C.background2, "Thẻ số liệu " + (i + 1));
    tbox(s, big, { x: x + 0.3, y: y + 0.3, w: 3.2, h: 1.0, fontSize: 44, bold: true, color: i === 5 ? C.accent6 : C.accent1, fontFace: THEME.headFontFace, objectName: "Số " + (i + 1) });
    tbox(s, label, { x: x + 0.3, y: y + 1.35, w: 3.2, h: 0.8, fontSize: 16, color: C.text1, objectName: "Nhãn số " + (i + 1) });
  });
  s.addNotes("37 nguồn = 17 nguồn trong bảng nguồn VPS + 20 nguồn khác ghi trong báo cáo. 131.000+ file = 109.440 (VPS) + 20.199 (CAUCAFall) + 93 (Running Posture) + 1.431 ảnh TEST dao v4 được băm lại. >18 GB = gói VPS 16 GB + KTH 1,15 GB + Running Posture 1,27 GB.");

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

  // ---------- 4. Ownership / roles
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mở đầu" });
  s.addText("Vai trò của chủ dự án", { placeholder: "title" });
  const own = [
    ["Sở hữu", "Repo bao0969/du-an thuộc tài khoản bao0969 từ 25/08/2026; mọi thay đổi được push lên dưới tài khoản này."],
    ["Quyết định", "Hồ sơ ghi các quyết định của chủ dự án: tìm dữ liệu công khai, phát hành dao 16/10, bật thử nhận diện ngã, kênh Messenger Page \"Vision\"."],
    ["Hạ tầng", "Máy DP-IT, máy \"Uncle Bao\", VPS RTX 3090, Kaggle, Vercel, camera Imou văn phòng, bo mạch ESP32-C6."],
    ["Dữ liệu tự thu", "Ảnh camera Imou 05/10 và 137.590 bản ghi Wi-Fi tại bàn làm việc 19/10."],
  ];
  own.forEach(([h, t], i) => {
    const y = 1.45 + i * 1.3;
    tbox(s, h, { x: 0.6, y, w: 1.9, h: 1.1, fontSize: 17, bold: true, color: C.accent1, objectName: "Mục " + (i + 1) });
    tbox(s, t, { x: 2.5, y, w: 5.3, h: 1.1, fontSize: 14, color: C.text1, objectName: "Nội dung " + (i + 1) });
  });
  s.addChart(pres.charts.DOUGHNUT, [{ name: "Commit", labels: ["Codex (trợ lý AI)", "bao0969", "Claude (trợ lý AI)", "Khác"], values: [290, 78, 34, 4] }], {
    x: 8.2, y: 1.3, w: 4.6, h: 3.9, holeSize: 55, showTitle: true, title: "405 commit theo tác giả",
    titleFontFace: "+mj-lt", titleFontSize: 14, titleColor: HEX.dk1,
    chartColors: [HEX.accent1, HEX.accent2, HEX.accent4, HEX.accent5],
    showLegend: true, legendPos: "b", legendFontSize: 11, legendFontFace: "+mn-lt",
    showValue: true, showPercent: false, dataLabelColor: "FFFFFF", dataLabelFontSize: 11, dataLabelFontFace: "+mn-lt",
    objectName: "Biểu đồ commit",
  });
  card(s, 8.2, 5.35, 4.6, 1.35, C.background2, "Ghi chú trung thực");
  tbox(s, "Mã nguồn được viết cùng trợ lý AI (Codex, Claude) theo yêu cầu và quyết định của chủ dự án. Ghi rõ để hồ sơ khớp với lịch sử Git.", { x: 8.4, y: 5.47, w: 4.2, h: 1.15, fontSize: 12, color: C.text1, objectName: "Nội dung ghi chú" });
  s.addNotes("Không nên trình bày là tự tay viết toàn bộ mã: lịch sử Git ghi tác giả từng commit. Điều chứng minh được là quyền sở hữu, điều hành, hạ tầng và dữ liệu.");

  // ---------- 5. Section: data
  pres.addSection({ title: "Dữ liệu đã tìm kiếm" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Dữ liệu đã tìm kiếm", { placeholder: "title" });
  s.addText("Ảnh, video và nhãn từ nguồn công khai: số lượng, giấy phép và vai trò thật của từng nguồn", { placeholder: "body" });

  // ---------- 6. Chart of hashed files
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Số file dữ liệu có mã hash theo nguồn", { placeholder: "title" });
  s.addChart(pres.charts.BAR, [{ name: "File", labels: ["OD-WeaponDetection", "FPI-Det", "CAUCAFall v4", "SPHAR (lọc giấy phép)", "GMDCSA-24", "CAP validation", "Running Posture"], values: [63129, 45759, 20199, 236, 171, 145, 93] }], {
    x: 0.6, y: 1.35, w: 7.6, h: 5.3, barDir: "bar", catAxisOrientation: "maxMin",
    chartColors: [HEX.accent1], showValue: true, dataLabelPosition: "outEnd", dataLabelFontSize: 12, dataLabelFontFace: "+mn-lt", dataLabelColor: HEX.dk1, dataLabelFormatCode: "#,##0",
    catAxisLabelColor: HEX.dk1, catAxisLabelFontSize: 12, catAxisLabelFontFace: "+mn-lt", valAxisHidden: true,
    valGridLine: { style: "none" }, catGridLine: { style: "none" }, showLegend: false, showTitle: false,
    objectName: "Biểu đồ file theo nguồn",
  });
  card(s, 8.6, 1.45, 4.1, 5.1, C.background2, "Khung giải thích");
  tbox(s, [
    { text: "109.440 file", options: { bold: true, fontSize: 20, color: C.accent1, breakLine: true } },
    { text: "trong gói VPS 16 GB, băm SHA-256 ngày 15/09/2026", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 8, breakLine: true } },
    { text: "20.199 + 93 file", options: { bold: true, fontSize: 20, color: C.accent1, breakLine: true } },
    { text: "CAUCAFall và Running Posture, đối chiếu hash của nhà phát hành ngày 25/11/2026", options: { fontSize: 14, breakLine: true } },
    { text: " ", options: { fontSize: 8, breakLine: true } },
    { text: "Lưu tại", options: { bold: true, fontSize: 14, breakLine: true } },
    { text: "reports/vps-2026-09-15/dataset-sha256.txt.gz, reports/fall-transition-20261125/verification.json", options: { fontSize: 12, color: C.accent5 } },
  ], { x: 8.85, y: 1.7, w: 3.6, h: 4.7, color: C.text1, objectName: "Giải thích" });

  // ---------- 7. Image datasets table
  const hdr = (arr) => arr.map((t) => ({ text: t, options: { bold: true, color: C.background1, fill: { color: C.text2 } } }));
  const tblOpts = (y, colW) => ({ x: 0.6, y, w: 12.1, colW, fontSize: 14, fontFace: THEME.bodyFontFace, color: C.text1, border: { type: "solid", pt: 0.5, color: "D5DEE6" }, valign: "middle", margin: 0.06, autoPage: false });
  const band = (rows) => rows.map((r, i) => r.map((t) => ({ text: t, options: i % 2 ? { fill: { color: C.background2 } } : {} })));

  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Nguồn dữ liệu ảnh có nhãn khung (bounding box)", { placeholder: "title" });
  s.addTable([
    hdr(["Nguồn", "Nội dung và nhãn", "Quy mô", "Giấy phép", "Đã dùng để"]),
    ...band([
      ["OD-WeaponDetection (Sohas, Knife_detection)", "Dao, súng, vật cầm tay; nhãn YOLO", "63.129 file (VPS); 5.859 ảnh Sohas", "CC BY-SA 4.0", "Train dao v2–v4/S3, weapon_v1, bộ lọc điện thoại"],
      ["Open Images V7", "Dao và vật gây nhầm; nhãn bbox CSV", "1.158 mẫu (08/2026); 696 ảnh dao train", "Nhãn CC BY 4.0, ảnh CC BY 2.0", "Train dao v1–v4"],
      ["COCO 2017", "Dao cầm tay, điện thoại, vật văn phòng", "1.563 ảnh dao + 1.800 ảnh âm (v3)", "Nhãn CC BY 4.0, ảnh theo Flickr", "Train dao v3/v4, bộ lọc điện thoại"],
      ["FPI-Det", "Người dùng điện thoại góc camera giám sát", "45.759 file; 22.879 ảnh", "MIT", "Train phone_fpi_v1 (VPS)"],
      ["Simuletic CCTV knife", "Ảnh CCTV tổng hợp, nhãn người và dao", "114 ảnh", "CC BY 4.0", "Train dao v3 (không đưa vào sản phẩm)"],
      ["Dao v4 (gộp và duyệt lại)", "Tập dao đã gom nhóm, duyệt, cách ly", "8.095 ảnh: 5.204 / 1.460 / 1.431", "Theo từng nguồn", "Train mô hình dao đang chạy"],
    ]),
  ], tblOpts(1.4, [2.6, 3.0, 2.6, 1.7, 2.2]));
  tbox(s, "Nguồn: public/models/*/ATTRIBUTION.md, reports/knife-v2…, knife-v3…, knife-v4/student-plan.json, visionai_vps_dataset_pack_2026-09-14/source_registry.csv", { x: 0.6, y: 6.35, w: 12, h: 0.45, fontSize: 10, color: C.accent5, objectName: "Nguồn" });

  // ---------- 8. Video datasets table
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Nguồn dữ liệu video có nhãn hành động", { placeholder: "title" });
  s.addTable([
    hdr(["Nguồn", "Nội dung và nhãn", "Quy mô", "Giấy phép", "Đã dùng để"]),
    ...band([
      ["GMDCSA-24", "Ngã / sinh hoạt thường, nhãn theo clip (CSV)", "160 video, 4 người, ~1,1 GB", "MIT", "Train R3D v1/v2 và mô hình ngã/chạy"],
      ["CAUCAFall v4", "Ngã và hành động thường, nhãn từng khung", "100 video, 20.199 file", "CC BY 4.0", "Train mô hình ngã/chạy"],
      ["Running Posture Analysis v1", "Người chạy", "93 video, 1,27 GB", "CC BY 4.0", "Train 33 clip; 60 clip chỉ để đối chiếu"],
      ["SPHAR (UT-Interaction, VIRAT, MEVA)", "Hành động góc camera giám sát", "236 file đã lọc giấy phép", "MIT / CC BY 4.0", "Train mô hình ngã/chạy"],
      ["KTH", "6 hành động: đi, chạy, đấm…", "6 gói, 1,15 GB, 599 clip", "Dùng cho nghiên cứu", "Chia tập; bị loại khỏi thử tư thế"],
      ["AVA v2.2", "Nhãn hành động người (chỉ nhãn)", "422.807 nhãn", "Dùng cho nghiên cứu", "Thống kê lớp, chưa train mô hình đang chạy"],
      ["CAP validation", "Hoạt động người, góc cao", "145 file, 0,9 GB", "CC BY 4.0", "Tải về VPS, chưa thấy dùng để train"],
    ]),
  ], tblOpts(1.4, [2.6, 3.0, 2.4, 1.8, 2.3]));
  tbox(s, "Nguồn: reports/vps-2026-09-15/, reports/fall-transition-20261125/, datasets/DATASET_STATUS.json, public/models/action-shadow/ATTRIBUTION.md", { x: 0.6, y: 6.35, w: 12, h: 0.45, fontSize: 10, color: C.accent5, objectName: "Nguồn" });

  // ---------- 9. Evaluated / rejected
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Nguồn chỉ dùng để đánh giá hoặc đã loại", { placeholder: "title" });
  const cols3 = [
    ["Chỉ để đánh giá", C.accent4, ["POLAR: tư thế ngồi/đứng", "LFW: 6.000 cặp khuôn mặt", "EVIORA-HAR, UB-SuitFall, Le2i, URFall, HQFDS, HAR Politehnica: kiểm tra gợi ý ngã", "BIT-Interaction, CASIA: đối chiếu hành động", "Wi-Fi CSI công khai: BUET, espectre"]],
    ["Kiểm tra rồi loại", C.accent3, ["Subh775/WeaponDetection: 70/283 khung nhãn sai vị trí", "chocochip119/hazard: không rõ giấy phép", "Kaggle weapon: không rõ giấy phép, trùng dữ liệu", "NTU knife Roboflow: cần tài khoản để tải", "RWF-2000, XD-Violence, RetailS: hạn chế giấy phép"]],
    ["Xem xét trong bảng nguồn", C.accent2, ["17 nguồn trong source_registry (09/2026)", "D-Fire, Human Activity v3, OTW, TsetFall, CCTV Smoking, Project Sentinel, US Real CCTV, CAP đầy đủ", "Ghi giấy phép và chính sách thương mại cho từng nguồn"]],
  ];
  cols3.forEach(([h, col, items], i) => {
    const x = 0.6 + i * 4.1;
    card(s, x, 1.4, 3.8, 4.3, C.background2, "Cột " + (i + 1));
    tbox(s, h, { x: x + 0.25, y: 1.6, w: 3.3, h: 0.5, fontSize: 18, bold: true, color: col, objectName: "Tiêu đề cột " + (i + 1) });
    s.addText(items.map((t, k) => ({ text: t, options: { bullet: true, breakLine: k < items.length - 1 } })), { x: x + 0.25, y: 2.2, w: 3.35, h: 3.4, fontSize: 15, color: C.text1, paraSpaceAfter: 8, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách cột " + (i + 1) });
  });
  s.addNotes("Không ghi các nguồn này là dữ liệu train: hồ sơ của dự án ghi rõ vai trò của chúng.");

  // ---------- 10. Video samples with labels
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Mẫu video và nhãn: GMDCSA-24", { placeholder: "title" });
  [["gmd_a.jpg", "Clip ngã, giây 1,2"], ["gmd_b.jpg", "Cùng clip, giây 4,5: người đã nằm sàn"], ["gmd_c.jpg", "Clip sinh hoạt thường (ADL)"]].forEach(([f, cap], i) => {
    const x = 0.6 + i * 4.1;
    pic(s, f, x, 1.45, 3.8, 2.85, "Khung hình GMDCSA-24: " + cap, "Ảnh GMDCSA " + (i + 1));
    tbox(s, cap, { x, y: 4.4, w: 3.8, h: 0.4, fontSize: 13, color: C.text1, objectName: "Chú thích GMDCSA " + (i + 1) });
  });
  card(s, 0.6, 5.0, 12.1, 1.55, C.background2, "Khung nhãn");
  tbox(s, [
    { text: "Nhãn gốc (Subject 4/Fall.csv): ", options: { bold: true } },
    { text: "\"03.mp4, 06 s, Day (Lights Off), Walking then falling (forward) view 1.\"", options: { italic: true, breakLine: true } },
    { text: "Kiểm chứng 28/11: tải lại commit d3edb5d, 170/170 file khớp hash ghi trên VPS ngày 15/09. Cả 160 video nằm trong tập train/val/test của R3D (91 / 37 / 32).", options: {} },
  ], { x: 0.85, y: 5.15, w: 11.6, h: 1.3, fontSize: 14, color: C.text1, objectName: "Nội dung nhãn" });

  // ---------- 11. Image samples with boxes
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Mẫu ảnh và nhãn khung: dao trong camera", { placeholder: "title" });
  pic(s, "knife_0.jpg", 0.6, 1.45, 4.2, 2.8, "Ảnh Simuletic: người và dao có khung nhãn", "Ảnh dao 1");
  pic(s, "knife_1.jpg", 5.0, 1.45, 4.98, 2.8, "Ảnh Simuletic: kho hàng, người cầm dao có khung nhãn", "Ảnh dao 2");
  tbox(s, "Simuletic CCTV knife (CC BY 4.0). Khung xanh: người, khung cam: dao, vẽ từ file nhãn YOLO gốc.", { x: 0.6, y: 4.35, w: 9.4, h: 0.4, fontSize: 12, color: C.accent5, objectName: "Chú thích Simuletic" });
  pic(s, "hardneg.jpg", 0.6, 4.95, 4.5, 1.72, "Ảnh duyệt nhầm lẫn: dĩa và thìa bị nhận nhầm là dao", "Ảnh duyệt âm tính");
  tbox(s, [
    { text: "Ảnh duyệt của dự án", options: { bold: true, breakLine: true } },
    { text: "Dĩa và thìa bị mô hình chấm là dao. Ảnh nhãn sai \"dĩa = dao\" của Open Images được cách ly khỏi tập train (reports/knife-hard-negative-review.jpg).", options: {} },
  ], { x: 5.35, y: 4.95, w: 4.65, h: 1.75, fontSize: 13, color: C.text1, objectName: "Giải thích duyệt" });
  card(s, 10.25, 1.45, 2.45, 5.2, C.background2, "Khung con số");
  tbox(s, [
    { text: "3.720", options: { bold: true, fontSize: 28, color: C.accent1, breakLine: true } },
    { text: "ảnh có dao trong tập v4", options: { fontSize: 13, breakLine: true } },
    { text: " ", options: { fontSize: 10, breakLine: true } },
    { text: "4.375", options: { bold: true, fontSize: 28, color: C.accent1, breakLine: true } },
    { text: "ảnh âm tính (vật dễ nhầm)", options: { fontSize: 13, breakLine: true } },
    { text: " ", options: { fontSize: 10, breakLine: true } },
    { text: "46", options: { bold: true, fontSize: 28, color: C.accent3, breakLine: true } },
    { text: "ảnh âm tính bị loại sau khi duyệt bằng mắt", options: { fontSize: 13 } },
  ], { x: 10.45, y: 1.65, w: 2.1, h: 4.9, color: C.text1, objectName: "Con số dao" });

  // ---------- 12. Labelling work
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Công việc gắn nhãn và làm sạch dữ liệu", { placeholder: "title" });
  const lab = [
    "Gộp nhóm ảnh trùng theo dHash; cả nhóm vào cùng một tập để không lọt dữ liệu train sang test",
    "Duyệt bằng mắt mẫu 30 ảnh theo nguồn, kiểm 40 phép biến đổi nhãn, cách ly ảnh nhãn sai",
    "Loại 46 ảnh âm tính có dao hoặc không chắc khỏi tập train v4",
    "Ánh xạ nhãn gốc của từng bộ video sang lớp chung (ACTION_TAXONOMY.json)",
    "Nhóm Running Posture theo từng người chạy; clip chưa rõ danh tính chỉ dùng đối chiếu",
    "Màn duyệt trong ứng dụng: Đúng / Không chắc / Sai lớp…; mẫu chưa duyệt không được xuất vào dữ liệu train",
  ];
  s.addText(lab.map((t, k) => ({ text: t, options: { bullet: { type: "number" }, breakLine: k < lab.length - 1 } })), { x: 0.6, y: 1.45, w: 5.9, h: 5.2, fontSize: 15, color: C.text1, paraSpaceAfter: 10, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách gắn nhãn" });
  pic(s, "app_review.jpg", 6.85, 1.45, 5.85, 3.41, "Màn hình duyệt kết quả trong VisionAI với các nút Đúng, Không chắc và lý do sai", "Ảnh màn duyệt");
  tbox(s, "Màn duyệt kết quả trong VisionAI: người vận hành xác nhận hoặc chọn lý do sai trước khi mẫu được dùng cho huấn luyện.", { x: 6.85, y: 4.95, w: 5.85, h: 0.8, fontSize: 12, color: C.accent5, objectName: "Chú thích màn duyệt" });

  // ---------- 13. Own data
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Dữ liệu đã tìm kiếm" });
  s.addText("Dữ liệu do chủ dự án tự thu", { placeholder: "title" });
  const ownData = [
    ["Camera Imou văn phòng", "05/10/2026", "16 khung hình duyệt tay, gồm 2 lần cầm dao có người chứng kiến.", "Dùng để kiểm tra mô hình dao; hồ sơ ghi không dùng để train."],
    ["Wi-Fi ESP32-C6 tại bàn", "19/10/2026", "137.590 bản ghi CSI trong 8 giờ, kèm trạng thái máy tính mỗi giây.", "Dùng để đánh giá Wi-Fi Sensing; dữ liệu thô nằm trên DP-IT (đã mất), thống kê còn trong repo."],
  ];
  ownData.forEach(([h, d, a, b], i) => {
    const x = 0.6 + i * 6.15;
    card(s, x, 1.45, 5.95, 3.6, C.background2, "Thẻ dữ liệu riêng " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: 1.65, w: 5.3, h: 0.5, fontSize: 20, bold: true, color: C.accent1, objectName: "Tên dữ liệu " + (i + 1) });
    tbox(s, d, { x: x + 0.3, y: 2.15, w: 5.3, h: 0.4, fontSize: 14, color: C.accent5, objectName: "Ngày " + (i + 1) });
    tbox(s, a, { x: x + 0.3, y: 2.7, w: 5.3, h: 1.1, fontSize: 17, color: C.text1, objectName: "Mô tả " + (i + 1) });
    tbox(s, b, { x: x + 0.3, y: 3.85, w: 5.3, h: 1.1, fontSize: 15, italic: true, color: C.text1, objectName: "Vai trò " + (i + 1) });
  });
  tbox(s, "Nguồn: reports/knife-v3-evaluation-20261007.md, reports/wifi-desk-capture-20261019/README.md", { x: 0.6, y: 5.3, w: 12, h: 0.4, fontSize: 11, color: C.accent5, objectName: "Nguồn" });

  // ---------- 14. Section: models
  pres.addSection({ title: "Mô hình đã huấn luyện" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Mô hình đã huấn luyện" });
  s.addText("Mô hình đã huấn luyện", { placeholder: "title" });
  s.addText("Mỗi mô hình gắn với nơi train, dữ liệu, kết quả đo và mã hash", { placeholder: "body" });

  // ---------- 15. Models table
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình đã huấn luyện" });
  s.addText("9 nhóm mô hình đã huấn luyện", { placeholder: "title" });
  s.addTable([
    hdr(["Mô hình", "Nơi train", "Dữ liệu train", "Trạng thái"]),
    ...band([
      ["Dao S3 (YOLO11s, 512 px)", "Máy \"Uncle Bao\", 16/10", "8.095 ảnh: OD-Weapon, Open Images, COCO", "Đang chạy (thử nghiệm)"],
      ["Bộ lọc điện thoại (YOLO11n-cls)", "Máy \"Uncle Bao\", 16/10", "Sohas, COCO: điện thoại, ví, thẻ, tiền", "Đang chạy"],
      ["Ngã / chạy (khung xương)", "Phiên cloud, 25/11", "GMDCSA-24, CAUCAFall, Running Posture, SPHAR", "Đang chạy, chỉ hiển thị"],
      ["R3D-18 ngã v1, v2", "VPS RTX 3090, 15/09", "160 video GMDCSA-24", "Không đưa vào sản phẩm"],
      ["weapon_v1 (YOLO11m)", "VPS RTX 3090, 15/09", "OD-WeaponDetection, 60 epoch", "Không đưa vào sản phẩm"],
      ["phone_fpi_v1 (YOLO11m)", "VPS RTX 3090", "FPI-Det", "Không đưa vào sản phẩm"],
      ["Dao v2 (YOLOv8n)", "Kaggle T4, 04/10", "6.515 ảnh: Sohas, Knife_detection, Open Images", "Đã chạy 04–16/10"],
      ["Dao v3", "DP-IT, 07/10", "v2 + Open Images, COCO, Simuletic", "Không đạt, không dùng"],
      ["Dao công khai 10/2026", "DP-IT, 12–13/10", "899 ảnh biến đổi từ nguồn công khai", "Không đạt, không dùng"],
    ]),
  ], tblOpts(1.35, [3.1, 2.6, 4.2, 2.2]));
  tbox(s, "Mô hình có sẵn của bên thứ ba (không tự train): YOLO26s COCO, MediaPipe Pose, YuNet và SFace.", { x: 0.6, y: 6.3, w: 12, h: 0.45, fontSize: 12, color: C.accent5, objectName: "Ghi chú mô hình sẵn" });

  // ---------- 16. Measured results
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Mô hình đã huấn luyện" });
  s.addText("Kết quả đo trên dữ liệu công khai", { placeholder: "title" });
  const res = [
    ["90,9%", "ảnh có dao được tìm thấy", "Dao v4, TEST khoá 419/461; 2,27% ảnh âm tính bị báo nhầm"],
    ["13/23", "cú ngã được phát hiện", "Mô hình ngã/chạy, tập test; 2/81 clip thường báo nhầm"],
    ["99,45%", "xác minh khuôn mặt LFW", "YuNet + SFace; 0/3.000 cặp khác người bị chấp nhận"],
    ["6/7", "đoạn chạy được phát hiện", "Tập test; 0/97 clip thường báo nhầm"],
  ];
  res.forEach(([big, lbl, det], i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const x = 0.6 + col * 6.15, y = 1.45 + row * 2.45;
    card(s, x, y, 5.95, 2.2, C.background2, "Kết quả " + (i + 1));
    tbox(s, big, { x: x + 0.3, y: y + 0.25, w: 2.3, h: 0.9, fontSize: 40, bold: true, color: C.accent1, fontFace: THEME.headFontFace, objectName: "Số kết quả " + (i + 1) });
    tbox(s, lbl, { x: x + 2.7, y: y + 0.35, w: 3.0, h: 0.8, fontSize: 16, bold: true, color: C.text1, objectName: "Nhãn kết quả " + (i + 1) });
    tbox(s, det, { x: x + 0.3, y: y + 1.3, w: 5.4, h: 0.75, fontSize: 14, color: C.text1, objectName: "Chi tiết kết quả " + (i + 1) });
  });
  tbox(s, "Đây là số đo trên dữ liệu công khai, chưa phải độ chính xác trên camera thật của văn phòng.", { x: 0.6, y: 6.4, w: 12, h: 0.4, fontSize: 12, italic: true, color: C.accent3, objectName: "Cảnh báo phạm vi" });

  // ---------- 17. Section: features
  pres.addSection({ title: "Chức năng hiện có" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Chức năng hiện có" });
  s.addText("Chức năng hiện có", { placeholder: "title" });
  s.addText("Ghi đúng trạng thái: đang chạy, thử nghiệm hoặc đang tắt", { placeholder: "body" });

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
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Chức năng hiện có" });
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
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Chức năng hiện có" });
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

  // ---------- 20. Section: verification
  pres.addSection({ title: "Kiểm chứng" });
  s = pres.addSlide({ masterName: "SECTION", sectionTitle: "Kiểm chứng" });
  s.addText("Kiểm chứng khi máy DP-IT đã bị xoá", { placeholder: "title" });
  s.addText("Bằng chứng nằm trên GitHub và ở nguồn công khai, không phụ thuộc ổ cứng DP-IT", { placeholder: "body" });

  // ---------- 21. Evidence chain
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Chuỗi bằng chứng từ dữ liệu đến mô hình", { placeholder: "title" });
  const chain = [
    ["Nguồn công khai", "DOI, commit cố định: tải lại được"],
    ["Hash từng file", "109.440 + 20.292 mã SHA-256 trong Git"],
    ["Chia tập, biên nhận", "Danh sách file train / val / test"],
    ["File mô hình", "Hash + đường dẫn dữ liệu nhúng trong file"],
    ["GitHub, CI", "749 lần chạy CI, thời gian máy chủ ghi"],
  ];
  chain.forEach(([h, t], i) => {
    const x = 0.6 + i * 2.5;
    card(s, x, 1.5, 2.2, 2.0, i % 2 ? C.text2 : C.accent1, "Bước " + (i + 1));
    tbox(s, h, { x: x + 0.15, y: 1.65, w: 1.9, h: 0.6, fontSize: 15, bold: true, color: C.background1, objectName: "Tên bước " + (i + 1) });
    tbox(s, t, { x: x + 0.15, y: 2.25, w: 1.9, h: 1.15, fontSize: 14, color: C.background1, objectName: "Mô tả bước " + (i + 1) });
    if (i < chain.length - 1) s.addShape(pres.shapes.CHEVRON, { x: x + 2.24, y: 2.35, w: 0.22, h: 0.3, fill: { color: C.accent5 }, line: { color: C.accent5 }, objectName: "Mũi tên " + (i + 1) });
  });
  tbox(s, "Đã kiểm chứng ngày 28/11/2026", { x: 0.6, y: 3.75, w: 12, h: 0.45, fontSize: 18, bold: true, color: C.text1, objectName: "Tiêu đề kết quả" });
  const checks = [
    "6/6 mô hình đang chạy khớp hash đã khai báo",
    "GMDCSA-24 tải lại: 170/170 file khớp hash ghi trên VPS ngày 15/09",
    "Trọng số R3D v2 (332 MB), weapon_v1, phone_fpi_v1 còn trên GitHub LFS, hash khớp",
    "File mô hình dao và bộ lọc điện thoại ghi sẵn đường dẫn tập dữ liệu và ngày xuất",
    "Checkpoint khởi tạo của Ultralytics khớp 2/2 hash trong kế hoạch train",
  ];
  s.addText(checks.map((t, k) => ({ text: t, options: { bullet: true, breakLine: k < checks.length - 1 } })), { x: 0.6, y: 4.25, w: 12, h: 2.3, fontSize: 15, color: C.text1, paraSpaceAfter: 6, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách kiểm chứng" });

  // ---------- 22. Limits
  s = pres.addSlide({ masterName: "CONTENT", sectionTitle: "Kiểm chứng" });
  s.addText("Phạm vi tuyên bố cho đúng hồ sơ", { placeholder: "title" });
  const can = ["Đã tìm, tải và đánh giá 37 nguồn dữ liệu", "Nguồn nào train mô hình nào, với hash từng file", "Thời gian phát triển qua Git và CI", "Chức năng hiện có và số đo trên dữ liệu công khai"];
  const cannot = ["\"Toàn bộ dữ liệu đều dùng để train\": nhiều nguồn chỉ để đánh giá hoặc bị loại", "Ảnh Imou dùng để train: hồ sơ ghi không dùng", "Tự viết toàn bộ mã: lịch sử Git ghi trợ lý AI", "Độ chính xác trên camera thật: chưa đo"];
  [["Chứng minh được", C.accent6, can], ["Không nên tuyên bố", C.accent3, cannot]].forEach(([h, col, items], i) => {
    const x = 0.6 + i * 6.15;
    card(s, x, 1.45, 5.95, 3.4, C.background2, "Cột phạm vi " + (i + 1));
    tbox(s, h, { x: x + 0.3, y: 1.65, w: 5.3, h: 0.5, fontSize: 20, bold: true, color: col, objectName: "Tiêu đề phạm vi " + (i + 1) });
    s.addText(items.map((t, k) => ({ text: t, options: { bullet: true, breakLine: k < items.length - 1 } })), { x: x + 0.3, y: 2.3, w: 5.35, h: 2.4, fontSize: 18, color: C.text1, paraSpaceAfter: 14, valign: "top", margin: 0, isTextBox: true, objectName: "Danh sách phạm vi " + (i + 1) });
  });
  s.addNotes("Tuyên bố vượt quá hồ sơ sẽ bị chính repo bác bỏ và làm giảm giá trị các bằng chứng thật.");

  // ---------- 23. Conclusion / next steps
  s = pres.addSlide({ masterName: "TITLE", sectionTitle: "Kiểm chứng" });
  s.addText("Kết luận và bước tiếp theo", { placeholder: "title" });
  s.addText([
    { text: "Dự án có hồ sơ đầy đủ về dữ liệu, mô hình và chức năng, độc lập với máy DP-IT.", options: { breakLine: true } },
    { text: "Bước tiếp theo: sao lưu repo và gắn mốc thời gian; kiểm hash các nguồn còn lại; lấy bản sao từ máy \"Uncle Bao\", VPS, Kaggle.", options: { fontSize: 15, color: C.accent1 } },
  ], { placeholder: "body" });
  const nums = [["37", "nguồn dữ liệu"], ["9", "nhóm mô hình"], ["405", "commit"]];
  nums.forEach(([n, l], i) => {
    const y = 1.6 + i * 1.5;
    tbox(s, n, { x: 8.9, y, w: 1.8, h: 0.9, fontSize: 44, bold: true, color: C.accent1, fontFace: THEME.headFontFace, objectName: "Số kết " + (i + 1) });
    tbox(s, l, { x: 10.7, y: y + 0.25, w: 2.2, h: 0.5, fontSize: 18, color: C.background1, objectName: "Nhãn kết " + (i + 1) });
  });
  s.addNotes("Báo cáo chi tiết: reports/training-data-provenance-20261128.md. Công cụ kiểm tra lại: python -m training.provenance_audit inventory / rehash.");

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})().catch((e) => { console.error(e); process.exit(1); });
