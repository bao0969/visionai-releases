# VisionAI behavior sequence dataset

Trạng thái: **0 samples / NOT TRAINED**.

Mỗi sample phải là một sequence hoặc clip gắn với `cameraId`, `sessionId`, `trackId`, start/end timestamp, condition metadata và reviewer. Split theo session/clip, không split từng frame.

Class folders gồm behavior mục tiêu và bắt buộc `normal`, `hard-negatives`. Hard negatives cần bao gồm: giơ tay != đánh; bắt tay/ôm/đùa != bạo lực; gãi mặt != dùng điện thoại; đưa đồ != cầm vũ khí.

Không tự động đưa clip camera vào train. Quy trình: raw/review queue -> human feedback/label -> dedupe -> leakage-safe split -> train/val/test.
