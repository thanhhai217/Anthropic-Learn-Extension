# Anthropic Learn Extension

Extension Chrome + backend local để thêm phụ đề cho các bài học Skilljar/JW Player.

Mặc định, extension sẽ **dịch phụ đề gốc sang tiếng Việt** và hiển thị theo dạng song ngữ:

- dòng trên: tiếng Anh
- dòng dưới: tiếng Việt

Hiện tại giao diện gồm:

- `subtitle panel` hiển thị bên trong player
- `playback control panel` hiển thị ngay trên trang lesson

## Cấu trúc

- `apps/backend`: API Express để đọc provider từ `.env` và xử lý dịch phụ đề
- `apps/extension`: Chrome extension (Manifest V3) để inject phụ đề và control panel vào trang

## Cài đặt nhanh

1. Cài dependencies:

```bash
npm install
```

2. Tạo file cấu hình backend:

```bash
cp apps/backend/.env.example apps/backend/.env
```

Có thể thêm các biến khuyến nghị sau vào `apps/backend/.env`:

```env
GEMINI_ENABLED=false
GEMINI_MODEL=gemini-2.5-flash
GEMINI_API_KEY=
OPENROUTER_ENABLED=false
OPENROUTER_MODEL=google/gemini-2.5-flash-preview
OPENROUTER_API_KEY=
OPENROUTER_HTTP_REFERER=http://localhost:8787
OPENROUTER_APP_TITLE=Anthropic Learn Extension
DEBUG_LOGS=true
```

3. Chạy backend:

```bash
npm run dev:backend
```

4. Mở trang admin backend tại:

```text
http://localhost:8787
```

Sau đó:

- nhập `ADMIN_TOKEN` từ `apps/backend/.env`
- kiểm tra trạng thái provider đang được load từ `apps/backend/.env`
- muốn đổi `model`, `apiKey`, hoặc bật/tắt provider thì sửa trực tiếp file `.env`, rồi restart backend

5. Load extension:

- mở `chrome://extensions`
- bật `Developer mode`
- chọn `Load unpacked`
- trỏ tới thư mục `apps/extension`

6. Mở lesson trên Skilljar rồi refresh lại trang sau khi load hoặc reload extension.

## Cách hoạt động

Trên trang lesson được hỗ trợ, extension sẽ inject:

- `subtitle panel`: phụ đề song ngữ Anh - Việt bên trong player
- `playback control panel`: panel điều khiển trên page để đổi backend URL, provider, bật/tắt overlay, bật/tắt song ngữ, lưu cấu hình, và refresh bản dịch

Popup của extension vẫn còn, nhưng panel trên page là giao diện chính.

### Luồng dịch phụ đề

- Backend lấy file phụ đề tiếng Anh gốc
- Hệ thống gom nhiều cue nhỏ thành các `segment` theo nghĩa
- Mỗi segment được dịch như một đoạn hoàn chỉnh để tránh sai nghĩa khi một câu bị cắt thành nhiều timeline
- Sau đó text tiếng Việt được chia lại về đúng các cue timeline gốc

Điểm quan trọng:

- **mặc định đích dịch là tiếng Việt**
- mục tiêu là giữ đúng nghĩa trước, rồi mới map lại theo timeline subtitle

### Cache

- Cache backend: `subtitleUrl + provider + model`
- Cache local trong extension: `videoId + subtitleUrl + provider`

## Xử lý sự cố

- `EADDRINUSE: 8787`
  Có process khác đang dùng port `8787`. Hãy kill process đó hoặc đổi `PORT` trong `apps/backend/.env`.

- `Failed to fetch`
  Thường là backend chưa chạy, `Backend URL` sai, hoặc extension chưa được reload sau khi sửa.

- `Content script is not available on this tab`
  Hãy mở đúng tab lesson Skilljar được hỗ trợ rồi refresh lại tab đó.

- Phụ đề dịch chưa đúng khi câu bị chia thành nhiều dòng
  Hãy bấm `Refresh` sau khi đổi provider/model. Pipeline hiện tại đã dùng chiến lược dịch theo `segment` để giảm lỗi này.

## Ghi chú

- API key của provider được lưu trong `apps/backend/.env`, không lưu trong extension
- Domain mục tiêu hiện tại: `https://anthropic.skilljar.com/*`
- Player đang hỗ trợ: `JW Player`
