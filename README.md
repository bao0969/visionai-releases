# VisionAI

Ứng dụng nhận diện hành vi thời gian thực trong trình duyệt, gồm phát hiện tư thế, điện thoại và dấu hiệu nguy hiểm.

## Chạy dự án

```bash
pnpm install
pnpm dev
```

Ứng dụng cần các biến môi trường `VISIONAI_PASSWORD_HASH` và `VISIONAI_SESSION_SECRET`. Các tệp model ONNX được đặt trong `public/models/` theo `public/models/manifest.json`.

