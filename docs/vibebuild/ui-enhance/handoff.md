# Bàn giao từ session thiết kế (cloud) sang Claude Code trên máy

File này tóm tắt toàn bộ cuộc trò chuyện thiết kế. Claude Code trên máy không teleport được vào session đó, nên đọc file này thay thế. Đọc kèm `docs/vibebuild/ui-enhance/plan.md`: đó là kế hoạch chi tiết, còn file này ghi bối cảnh và quyết định.

## 1. Bối cảnh

- **Trạng thái code:**
  - Session code trước đó (ngày 24–28/11) dừng ở commit `d710a42` trên branch `feat/ui-redesign`, chỉ có trên máy, chưa push.
  - Việc đã xong: đổi toàn bộ tên app thành **calmnote** (`me.calmnote.app`, scheme `calmnote://`), icon mới "Ink + Pink", 550 test đơn vị và 109 test e2e web.
- **Việc còn treo từ trước:**
  - Push repo, tạo tag `v0.1.0`.
  - Tạo bucket R2, trỏ DNS `calmnote.me` / `www` / `api` về VPS, rồi deploy theo `docs/deploy-calmnote.md`.
  - Build native lại để xem icon, tên mới và camera trên máy thật. Bản trên emulator vẫn mang id cũ `dev.note.spike`.
- **Session thiết kế không đọc được code mới.** Mọi tên file và tên cột trong `plan.md` là suy ra từ `main` cũ, transcript và ảnh chụp. **Phải đối chiếu với code trước khi làm.**

## 2. Bản thiết kế

Canvas: https://claude.ai/artifact/Wcw8UwpJK4r8xykKvw8A4A

**Hàng trên: so sánh hiện tại và đề xuất**
- Bảng màu & thành phần.
- Ảnh web Checklist hiện tại (28/11) và bản đề xuất ngay bên dưới.
- Ảnh mobile Checklist hiện tại (tối, đang mở bảng thêm nhanh) và bản đề xuất sáng/tối.

**Kế hoạch nâng cấp**
1. Sửa giao diện
2. Chất riêng
3. Lên kế hoạch buổi sáng
4. Ghi chú ↔ việc
5. Focus từ một việc
6. Widget Android
7. Kéo việc vào Lịch
8. Tổng kết ngày và tuần

**Giao diện hiện tại, theo ảnh chụp 28/11**
- **Web:** thanh bên sáng với Checklist, Calendar, Notes, Focus, Search, kèm ô Search Ctrl K (trùng với mục Search). Màn Checklist có vòng tiến độ 0/0, ngày, tiêu đề, nút "New task" màu tím chàm, ba tab Today / Upcoming / No date, thẻ "Getting started" và gợi ý viền đứt. Phần chữ cạnh logo vẫn ghi "Notes" (đã đổi ở `d710a42`).
- **Mobile Checklist (tối):** nền gradient xanh navy. Đầu màn hình có vòng 0/3, "Checklist", "3 left today" và nút ảnh đại diện "T". Có ba tab, mục "Overdue" màu đỏ với liên kết "Move to today" màu tím, và thẻ việc có giờ đỏ, nhắc trước 15 phút, việc con 0/2. Bảng thêm nhanh có "What needs doing?", mic, gợi ý "call client tomorrow 9-10am #work !", nút "Pick a date", cờ, Cancel và nút gửi tròn tím nhạt.
- **Mobile soạn ghi chú (tối):** chữ "Title", dòng "Saved · synced", "Add a sub-page", mic, menu ⋯ và thanh định dạng bo tròn ở dưới.
- **Lỗi thấy được:** nút bánh răng nổi (có vẻ là menu dev) che nội dung ở mọi màn mobile.
- **Chưa thấy:** thanh tab dưới trên mobile (bị bàn phím che trong ảnh).

## 3. Người dùng đã quyết

1. Màu **Ink + Pink** khớp logo: mực là chính, hồng để nhấn, tím là phụ.
2. Thanh bên web và menu dưới mobile có **icon kèm chữ**.
3. Phạm vi làm:
   - Toàn bộ "Sửa giao diện" và "Chất riêng".
   - 3 tính năng ưu tiên cao: lên kế hoạch buổi sáng, ghi chú ↔ việc, Focus từ một việc.
   - 3 tính năng trung bình: widget Android, kéo việc vào Lịch, tổng kết ngày/tuần.
4. **Không chọn ở đợt này:** AI tách việc từ giọng nói, danh sách dùng chung, thói quen lặp lại.
5. Muốn làm trên máy này.

Mọi thứ khác trong `plan.md` (mã màu cụ thể, `InkButton`, cột dữ liệu, giờ mặc định, cách xử lý trường hợp đặc biệt) là **đề xuất của session thiết kế, chưa được duyệt**.

## 4. Câu hỏi còn mở (hỏi người dùng trước khi làm phần liên quan)

1. Ghi chú ↔ việc: cách A (dòng việc là gốc, khối ô tích giữ `taskId`; session thiết kế khuyên dùng) hay cách B (đọc tài liệu Yjs để sinh danh sách việc)?
2. Nhật ký cuối ngày: lưu vào bảng `daily_logs` hay thêm dòng vào ghi chú "Daily log"?
3. Mobile đã có thanh tab dưới chưa? Nếu chưa, có thêm 4 tab Checklist / Calendar / Notes / Focus không?
4. Giữ phông hiện tại hay đổi sang Nunito Sans (phông dùng trên canvas)?
5. Giờ mặc định: khung làm việc 9:00–18:00, nhắc tổng kết 21:00, ngày mới bắt đầu lúc 4:00 sáng?
6. Câu chữ tiếng Việt cho màn mới: viết ngay vào `src/i18n` cùng tiếng Anh. Người dùng có muốn duyệt trước không?

## 5. Cách làm

1. Đối chiếu `plan.md` với code (`plan.md` bước 0.2), ghi kết quả vào `docs/vibebuild/ui-enhance/notes.md`, sửa kế hoạch chỗ không khớp.
2. Hỏi người dùng 6 câu ở mục 4 (bằng tiếng Việt).
3. Làm lần lượt giai đoạn 0 → 1 → 2 → 3 → 4 theo `plan.md`. Hết mỗi giai đoạn: chạy lint, typecheck, test đơn vị và e2e web, gửi ảnh chụp màn hình, chờ người dùng đồng ý rồi mới sang giai đoạn sau.
4. Theo quy tắc trong `docs/vibebuild/PROJECT.md`: không commit nếu người dùng chưa bảo; không sửa migration đã áp dụng; schema CRDT trong `packages/shared` là vùng được bảo vệ.

## 6. Lời nhắn mở đầu cho Claude Code trên máy

```
Đọc docs/vibebuild/ui-enhance/handoff.md rồi docs/vibebuild/ui-enhance/plan.md.
Làm mục 5 của handoff: đối chiếu kế hoạch với code, ghi notes.md, rồi hỏi tôi
6 câu còn mở trước khi viết code tính năng.
```
