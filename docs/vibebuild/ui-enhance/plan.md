# Kế hoạch nâng cấp giao diện và tính năng calmnote

Viết ngày 2026-12-04. Bản thiết kế: [canvas "calmnote – Ink + Pink UI preview"](https://claude.ai/artifact/Wcw8UwpJK4r8xykKvw8A4A).

> **Lưu ý quan trọng.** Kế hoạch này được viết khi chưa đọc được code mới nhất. Branch `feat/ui-redesign` (commit `d710a42`) chỉ nằm trên máy bạn, chưa push. Các tên file, module và cột dữ liệu dưới đây được suy ra từ:
> - `main` (bản cũ ngày 15/11),
> - transcript của session trước,
> - ảnh chụp màn hình ngày 28/11.
>
> Vì vậy bước 0.2 luôn là **đối chiếu với code thật** rồi sửa kế hoạch cho khớp trước khi viết code.

> **Trạng thái ngày 2026-12-25 (đối chiếu với `main`, f141c0c).** Phần lớn kế hoạch đã được làm và đã merge vào `main`. Bảng từng mục, phần còn thiếu và các quyết định đã chốt nằm trong [`notes.md`](notes.md). Khi hai file khác nhau thì theo `notes.md`. Phần dưới giữ lại làm bối cảnh, với các điểm sửa:
>
> - **0.1:** không cần nữa; `feat/ui-redesign` đã nằm trong `main`.
> - **0.5 (migration gộp):** bỏ. Dùng các trường có sẵn `order`, `startMin`, `endMin`, `noteId`, `itemKey`. Không có `archived_at`, `estimate_min`, `focus_sessions`, `daily_logs`.
> - **2.3 "Let go":** là xoá kèm Undo, không lưu trữ.
> - **3c:** đã có, ô tích trong ghi chú là gốc (ngược với cách A).
> - **4b:** dòng nhật ký ghi vào ghi chú "Daily log".
> - **Phần còn thiếu của 2.3, 3a, 4b:** đã làm ngày 2026-12-25, mobile chưa thử trên máy thật.

## Phạm vi

| # | Mục | Nhóm | Bảng trên canvas |
|---|-----|------|------------------|
| 0 | Đổi màu Ink + Pink (sáng, tối) và nút `InkButton` | Nền móng | Bảng màu & thành phần, Đề xuất – Web/Mobile |
| 1 | Sửa giao diện: trạng thái trống, xong hết, soạn ghi chú trống, bỏ nút dev, bỏ Search trùng, trạng thái nút gửi | Sửa giao diện | `1 · Sửa giao diện` |
| 2 | Chất riêng: nút ấn xuống, thêm nhanh tô màu khi gõ, vuốt có màu, quá hạn nhẹ nhàng | Chất riêng | `2 · Chất riêng` |
| 3 | Lên kế hoạch buổi sáng | Ưu tiên cao | `3 · Lên kế hoạch buổi sáng` |
| 4 | Ghi chú ↔ việc | Ưu tiên cao | `4 · Ghi chú ↔ việc` |
| 5 | Focus từ một việc | Ưu tiên cao | `5 · Focus từ một việc` |
| 6 | Widget Android | Trung bình | `6 · Widget Android` |
| 7 | Kéo việc vào Lịch | Trung bình | `7 · Kéo việc vào Lịch` |
| 8 | Tổng kết ngày và tuần | Trung bình | `8 · Tổng kết ngày và tuần` |

## Thứ tự làm và lý do

```
Giai đoạn 0  Chuẩn bị + màu + InkButton + migration gộp       ~1–2 ngày
Giai đoạn 1  Sửa giao diện (mục 1)                            ~1–2 ngày
Giai đoạn 2  Chất riêng (mục 2)                               ~2–3 ngày
Giai đoạn 3  Focus (5) → Buổi sáng (3) → Ghi chú ↔ việc (4)   ~8–11 ngày
Giai đoạn 4  Widget (6) → Tổng kết (8) → Lịch (7)             ~7–9 ngày
```

Lý do xếp như vậy:

- **Màu và `InkButton` đi đầu** vì mọi màn sau đều dùng chúng. Làm sau thì phải sửa lại toàn bộ.
- **Gộp thay đổi dữ liệu vào một migration ở giai đoạn 0.** Có nhiều tính năng cần thêm cột cho việc (thứ tự trong ngày, lưu trữ, thời lượng, giờ bắt đầu, nguồn ghi chú). Đồng bộ và migration là vùng rủi ro (xem "Risk signals" trong `PROJECT.md`), nên thay đổi một lần, test kỹ một lần.
- **Focus trước Buổi sáng** vì nhỏ hơn và đã có màn Focus, nên sớm có thứ để dùng thử.
- **Ghi chú ↔ việc làm cuối nhóm cao** vì nó đụng vào schema CRDT trong `packages/shared`, vùng được bảo vệ. Nó cần một quyết định thiết kế riêng (mục 4).
- **Lịch làm cuối** vì nó dùng lại thời lượng và giờ bắt đầu, và màn Lịch hiện tại cần đọc kỹ trước.

---

## Giai đoạn 0. Chuẩn bị

### 0.1 Khi mở máy

1. Trên máy, push branch hiện tại để các session khác đọc được code:
   ```bash
   git push -u origin feat/ui-redesign
   ```
2. Lưu file này (tải từ cuộc trò chuyện) vào `docs/vibebuild/ui-enhance/plan.md` trong repo trên máy.
3. Mở session Claude Code trên máy và dán lời nhắn ở cuối file này ("Lời nhắn cho session làm việc").

### 0.2 Đối chiếu với code thật (bắt buộc, trước khi viết code)

Đọc và ghi kết quả vào `docs/vibebuild/ui-enhance/notes.md`:

- Lưu trữ việc: bảng SQLite của việc (mobile `src/store`, `src/tasks`), kiểu API trong `apps/api/api/openapi.yaml`, và thư mục service Go của việc. Ghi lại các cột đang có: ngày, giờ, nhắc, thẻ, độ ưu tiên, việc con, `completed_at`.
- Bộ hiểu câu khi thêm nhanh: hàm nào đọc "call client tomorrow 9-10am #work !", và nó trả về gì. Có vị trí từng token chưa?
- Màu: web dùng biến CSS hay hằng số (`apps/web/src/styles.css`)? Mobile có file theme chung không?
- Màn Focus (`apps/web/src/focus.tsx` và tab Focus trên mobile) đang làm gì.
- Module `src/widget` / `src/widgets`: dùng thư viện nào, đã có widget nào.
- Màn Calendar trên web và mobile: hiển thị gì, đọc từ đâu.
- Menu khối `/` trong editor (`apps/mobile/editor-web`) và module `templates`.
- Nút bánh răng nổi: có phải `src/dev-tools.ts` không, và nó bị tắt thế nào trong bản release.

### 0.3 Token màu

Thêm token vào đúng một nơi (biến CSS cho web, một object theme cho mobile). Sau đó thay các mã màu tím đang viết cứng.

| Token | Sáng | Tối | Dùng cho |
|---|---|---|---|
| `ink` | `#121016` | `#f4f1f7` | chữ chính, viền nút chính |
| `ink-2` | `#3a3644` | `#d9d3e2` | chữ phụ |
| `muted` | `#6b6577` | `#a9a1b5` | chú thích, ô tích chưa xong |
| `bg` | `#faf8fb` | `#121016` | nền trang |
| `surface` | `#ffffff` | `#1f1c26` | thẻ, trình soạn |
| `sidebar` | `#f4f1f6` | `#18151d` | thanh bên web, thanh tab |
| `seg` | `#efebf2` | `#26222e` | nền tab chia đoạn, chip |
| `line` | `#ebe6ef` | `#2e2a37` | đường kẻ |
| `track` | `#ebe6ef` | `#3a3644` | rãnh vòng tiến độ |
| `pink` | `#ff5c93` | `#ff5c93` | bóng cứng, ô tích xong, vòng tiến độ, nút gửi |
| `pink-text` | `#c2185b` | `#ff8db5` | chữ hồng (đạt độ tương phản) |
| `pink-tint` | `#ffe1ec` | `#3a1a2a` | mục đang chọn, nền token ngày |
| `violet-text` | `#6d28d9` | `#c4b5fd` | giờ, liên kết, `#thẻ` |
| `violet-tint` | `#ede7ff` | `#2a2140` | nền thẻ, sự kiện lịch |
| `danger` | `#d92d3a` | `#ff7a85` | quá hạn, xoá (khác hẳn hồng) |

Quy tắc:
- Hồng `#ff5c93` không bao giờ dùng làm màu chữ trên nền sáng, vì độ tương phản không đủ.
- Nền tối là đen mực phẳng, bỏ gradient xanh navy.
- Phông: kiểm tra phông hiện tại. Trên canvas mình dùng Nunito Sans. Nếu app đang dùng phông khác thì giữ phông của app.

### 0.4 `InkButton` (nút "ấn xuống")

- **Mobile:** dùng `Pressable`. Khi `pressed`: `transform: [{translateX: 3}, {translateY: 3}]`, bỏ `shadow`, gọi `expo-haptics` `impactAsync(Light)`. Thời gian 90 ms.
- **Bóng cứng trên Android:** `elevation` không vẽ được bóng lệch cứng. Làm bằng một `View` nền hồng nằm dưới, lệch 3px, rồi nút đè lên trên. Đừng dùng `shadow*`.
- **Web:** `box-shadow: 3px 3px 0 var(--pink)` và `:active { transform: translate(3px,3px); box-shadow: none }`.
- **Biến thể:** `primary` (nền mực), `accent` (nền hồng, bóng mực, dùng cho nút gửi và Done), `secondary` (viền mực, không bóng).
- Trạng thái `disabled`: không bóng, chữ `muted`. Tôn trọng chế độ giảm chuyển động: bỏ dịch chuyển, giữ đổi màu.

### 0.5 Migration gộp cho việc (đối chiếu tên cột ở bước 0.2)

Thêm cột vào bảng việc, ở cả SQLite trên máy và Postgres trên server. **Viết migration mới, không sửa migration cũ.**

| Cột | Kiểu | Dùng ở | Ghi chú |
|---|---|---|---|
| `day_order` | int, null | Buổi sáng | thứ tự trong ngày đã lên kế hoạch |
| `archived_at` | timestamp, null | "Let go", tổng kết | bỏ khỏi danh sách nhưng không xoá |
| `estimate_min` | int, null | Buổi sáng, Lịch | thời lượng ước tính |
| `scheduled_start` | timestamp, null | Lịch | giờ bắt đầu đã đặt (khác giờ hạn) |
| `duration_min` | int, null | Lịch | độ dài khối giờ, mặc định 30 |
| `source_note_id` | uuid, null | Ghi chú ↔ việc | ghi chú chứa việc |
| `source_block_id` | text, null | Ghi chú ↔ việc | id dòng ô tích trong ghi chú |

Bảng mới:
- `focus_sessions(id, task_id null, started_at, ended_at, planned_min, completed bool)` cho Focus và tổng kết.
- Nhật ký trong ngày: chọn giữa một bảng `daily_logs(date, text)` và việc ghi vào một ghi chú (xem mục 8).

Việc cần làm:
- Cập nhật OpenAPI trước (`apps/api/api/openapi.yaml`), chạy `pnpm gen:api`, rồi sửa service Go, outbox và feed trên mobile.
- Test: thêm test cho đồng bộ hai thiết bị với cột mới (một máy đặt `day_order`, máy kia đặt `archived_at`, rồi gộp lại). Chạy `pnpm sync:e2e`.

---

## Giai đoạn 1. Sửa giao diện (bảng `1 · Sửa giao diện`)

| Việc | Cách làm | Xong khi |
|---|---|---|
| Ẩn nút bánh răng dev | Chỉ hiện khi `__DEV__`, hoặc khi có biến môi trường riêng của bản dev. Kiểm tra trong bản build `release` / EAS preview. | Bản release không có nút |
| Trạng thái trống | Khi `Today` = 0: ẩn vòng tiến độ, hiện lời chào theo giờ ("Good morning/afternoon/evening"), logo, nút `Plan my day` (mở mục 3) và 3 gợi ý viền đứt. Bấm gợi ý thì điền vào thêm nhanh. | Không còn "0/0" ở đâu cả |
| Xong hết | Khi xong = tổng > 0: vòng thành dấu tích hồng, thẻ "All done. Time to rest.", nhóm việc đã xong gập lại được. Hiệu ứng nhẹ một lần mỗi ngày (lưu trong `ui-state`). | Chỉ chạy một lần mỗi ngày |
| Soạn ghi chú trống | Trong `editor-web`: dòng gợi ý "Type / for blocks" khi trống. Menu `/` dùng thẻ viền mực, bóng hồng. Hàng mẫu nhanh (Meeting, Journal, List, Plan) dùng module `templates`, biến mất khi gõ chữ đầu tiên. | Gõ `/` mở menu; chọn mẫu thì chèn nội dung |
| Bỏ Search trùng ở thanh bên web | Bỏ mục Search trong menu, giữ ô `Ctrl K` (bảng lệnh `palette.tsx`). Trên mobile vẫn giữ nút tìm. | Còn một lối vào tìm kiếm |
| Nút gửi trong thêm nhanh | `disabled` khi ô trống (viền `line`, mũi tên `muted`). `enabled` là `InkButton accent`. | Phân biệt rõ hai trạng thái |

Test: snapshot hoặc e2e web cho trạng thái trống và xong hết. Cập nhật test e2e đang tìm chữ "0/0" hay tìm mục Search.

---

## Giai đoạn 2. Chất riêng (bảng `2 · Chất riêng`)

### 2.1 Thêm nhanh tô màu khi gõ

- **Bộ hiểu câu:** thêm vào kết quả danh sách `tokens: {start, end, kind: 'date'|'time'|'tag'|'priority'}`. Nếu hàm hiện tại chỉ trả về kết quả cuối, viết thêm một hàm bọc tìm lại vị trí. Đặt trong `packages/shared` để web và mobile dùng chung. **Test đơn vị cho cả tiếng Việt** ("mai 9h", "thứ 6").
- **Mobile:** `TextInput` của React Native nhận con là các `<Text>` có style riêng, nên cho `value` thành các đoạn tô màu. Nếu con trỏ bị nhảy, dùng cách lớp phủ: `TextInput` chữ trong suốt đè lên một `Text` tô màu, cùng phông và cỡ chữ.
- **Web:** một `div` lặp lại đúng nội dung nằm sau `textarea` (cùng phông, padding, `white-space: pre-wrap`). `textarea` có `color: transparent; caret-color: var(--pink)`.
- **Hàng chip:** liệt kê kết quả (ngày giờ, thẻ, độ ưu tiên). Chạm chip ngày thì mở bộ chọn ngày. Nút x trên chip thì bỏ token khỏi câu.
- **Màu:** ngày giờ = `pink-tint`/`pink-text`, thẻ = `violet-tint`/`violet-text`, `!` = `danger`.

### 2.2 Vuốt có màu (mobile)

- Dùng `ReanimatedSwipeable` (react-native-gesture-handler) nếu app đã dùng. Kiểm tra vuốt phải hiện có đang làm bằng gì.
- Vuốt phải: nền hồng, chữ "Done", rung khi qua ngưỡng. Vuốt trái: nền tím, "Tomorrow". Đặt ngày = mai, giữ giờ nếu có.
- Có "Undo" trên toast sau mỗi lần vuốt. App đã có Undo khi xoá ghi chú, nên dùng lại.
- Web: không vuốt. Khi rê chuột hiện hai nút nhỏ, kèm phím tắt `D` (xong) và `T` (mai).

### 2.3 Quá hạn nhẹ nhàng

- Thay nhóm "Overdue" đỏ bằng thẻ "N tasks from earlier" có 3 nút:
  - `Move to today`: đặt ngày = hôm nay.
  - `Pick a date`.
  - `Let go`: đặt `archived_at`, không xoá, xem lại được trong "Archived".
- Nút x ẩn thẻ đến hết ngày (`ui-state`: `overdueDismissedOn`).
- Giờ quá hạn trong từng việc vẫn dùng màu `danger`, chỉ bỏ cảm giác dồn dập.

### 2.4 `InkButton` ở mọi nơi

Thay các nút chính bằng `InkButton`: New task, Plan my day, Start my day, Done, Save, nút gửi.

---

## Giai đoạn 3. Ưu tiên cao

### 3a. Focus từ một việc (bảng `5 · Focus từ một việc`)

- **Lối vào:**
  - Mobile: nhấn giữ việc mở bảng hành động, mục đầu là "Focus 25 min" (`InkButton accent`), rồi "Focus 50 min", "Move to tomorrow", "Edit", "Delete".
  - Web: chuột phải trên việc, hoặc phím `F` khi việc đang chọn.
- **Màn đếm giờ:** dùng màn Focus hiện có, thêm tham số `taskId`. Hiện tên việc, việc con (tích được), Pause, Done.
- **Đếm giờ đúng khi app chạy nền:** lưu `endsAt` (timestamp), mỗi giây tính lại thời gian còn lại, không đếm lùi trong bộ nhớ. Đặt một thông báo cục bộ lúc `endsAt` (dùng chung code với module `reminders`).
- **Done:** tích việc, ghi `focus_sessions(completed=true)`. Đóng giữa chừng thì hỏi "Lưu phiên đã làm?". Nếu lưu, ghi với `completed=false`.
- **Câu chữ:** "Notifications are quiet" chỉ đúng nếu app tự tắt nhắc của chính nó trong lúc focus. App không tắt được chế độ Không làm phiền của Android nếu không xin thêm quyền. Hoặc làm đúng như câu nói, hoặc đổi câu.
- **Test:** đơn vị cho bộ đếm (`endsAt`, tạm dừng, tiếp tục), e2e web cho vòng bắt đầu → Done.

### 3b. Lên kế hoạch buổi sáng (bảng `3 · Lên kế hoạch buổi sáng`)

- **Khi nào hiện:**
  - Lần mở app đầu tiên trong ngày sau 4 giờ sáng, nếu chưa lên kế hoạch (`ui-state`: `lastPlannedDate`).
  - Bấm nút `Plan my day` ở trạng thái trống hoặc trong menu.
  - Có cài đặt tắt tự hiện.
- **Bước 1, chọn:** gộp 3 nguồn:
  - Quá hạn (chưa lưu trữ).
  - Việc có giờ hôm nay. Chỉ xem, luôn được tính là đã chọn.
  - Việc không ngày, sắp theo mới tạo hoặc có thẻ.

  Việc đã có ngày hôm nay thì chọn sẵn. Gợi ý "3–5 things".
- **Bước 2, sắp:**
  - Danh sách kéo thả. Mobile dùng `react-native-draggable-flatlist` hoặc thứ app đang dùng cho tay kéo trên desktop; web dùng dnd-kit.
  - Thanh thời lượng = tổng `estimate_min` (thiếu thì mặc định 15) so với giờ trống. Giờ trống = khung làm việc trong cài đặt (mặc định 9:00–18:00) trừ các việc có giờ.
- **Start my day:** đặt ngày = hôm nay và `day_order` cho các việc đã chọn trong một lần ghi (đi qua outbox như mọi thay đổi khác), lưu `lastPlannedDate`, mở Checklist.
- **Checklist hôm nay:** sắp theo `day_order`, rồi theo giờ.
- **Test:** đơn vị cho phần gộp nguồn và tính giờ trống; e2e web cho cả luồng.

### 3c. Ghi chú ↔ việc (bảng `4 · Ghi chú ↔ việc`): cần quyết định trước khi làm

**Bài toán:** ô tích trong ghi chú nằm trong tài liệu Yjs, còn việc trong Checklist là một dòng trong bảng việc. Phải chọn bên nào là gốc.

| Cách | Mô tả | Ưu | Nhược |
|---|---|---|---|
| **A. Dòng việc là gốc** (khuyên dùng) | Khi một ô tích có ngày (gõ token ngày sau ô tích, hoặc bấm "Add to Checklist"), tạo một việc với `source_note_id` và `source_block_id`. Khối ô tích trong Yjs giữ thuộc tính `taskId`. Tích ở đâu cũng ghi vào dòng việc; editor đọc trạng thái từ dòng việc để vẽ ô tích. | Checklist, widget, Lịch, tổng kết đọc một chỗ. Đồng bộ dùng đường việc sẵn có. | Phải giữ thuộc tính `taskId` khi copy, dán, xoá khối. Phải xử lý việc mồ côi khi xoá dòng trong ghi chú. |
| B. Ghi chú là gốc | Server hoặc client đọc tài liệu Yjs để sinh danh sách việc. | Không có dữ liệu trùng. | Phải đọc Yjs ở mọi nơi cần danh sách việc, kể cả widget và Go server. Chậm, khó làm offline. |

**Nếu chọn A:**

1. **Schema CRDT** (`packages/shared`, vùng được bảo vệ): thêm thuộc tính tùy chọn `taskId` cho khối ô tích. Thuộc tính tùy chọn thì máy cũ bỏ qua được. Kiểm tra lại với fixtures trong `yjs-fixtures`.
2. **Editor** (`editor-web`): khi một ô tích có token ngày, hiện chip ngày trong dòng. Gửi sự kiện qua `editor-bridge` để app tạo việc. Nhận lại `taskId` để gắn vào khối.
3. **Tích trong ghi chú:** cập nhật dòng việc. **Tích trong Checklist:** cập nhật dòng việc, và nếu ghi chú đang mở thì đẩy trạng thái vào editor. Khi mở ghi chú sau đó, editor đọc trạng thái từ dòng việc.
4. **Xoá dòng trong ghi chú:** việc vẫn còn nhưng mất liên kết (bỏ `source_*`), hoặc hỏi người dùng. Xoá việc trong Checklist: bỏ `taskId` khỏi khối, ô tích vẫn ở lại ghi chú.
5. **Giao diện:**
   - Thanh hồng nhạt "3 tasks from this note are in your Checklist".
   - Việc trong Checklist có dòng phụ "↳ Launch plan". Chạm vào đó thì mở ghi chú và cuộn tới đúng dòng (`source_block_id`).
6. **Test (bắt buộc, theo `PROJECT.md`):**
   - Hai thiết bị: một máy tích trong ghi chú, máy kia tích trong Checklist khi offline, rồi gộp lại.
   - Copy, dán khối có `taskId`: bản dán phải có `taskId` mới hoặc không có.
   - Xoá khối, xoá việc, khôi phục ghi chú từ thùng rác.

Nên tách thành một phase riêng trong vibebuild (track `risky`) và viết `design.md` trước.

---

## Giai đoạn 4. Ưu tiên trung bình

### 4a. Widget Android (bảng `6 · Widget Android`)

- Đọc module widget hiện có trước. Nếu đang dùng `react-native-android-widget`, thêm 3 widget:
  - **Vòng hôm nay (2×2):** số đã xong / tổng việc hôm nay.
  - **Thêm nhanh (2×2):** nút + mở `calmnote://new`, nút mic mở `calmnote://new?voice=1`.
  - **Danh sách hôm nay (4×3):** tối đa 5 việc, tích ngay trên widget.
- **Tích trên widget:** chạy tác vụ nền của widget → ghi vào SQLite qua store → thêm vào outbox → yêu cầu đồng bộ khi có mạng → vẽ lại widget.
- **Vẽ lại:** sau mỗi lần thêm, tích hoặc kéo dữ liệu về (gọi một hàm `refreshWidgets()` duy nhất), và khi qua nửa đêm.
- Bản tối theo theme hệ thống. Test trên emulator; ghi ảnh chụp vào `manual-checks.md`.

### 4b. Tổng kết ngày và tuần (bảng `8 · Tổng kết ngày và tuần`)

- **Cuối ngày:**
  - Thông báo cục bộ lúc 21:00, đổi giờ hoặc tắt được.
  - Màn hiện: vòng hôm nay, danh sách đã xong, việc chưa xong (Tomorrow / Pick a date / Let go, dùng lại code thẻ quá hạn), ô "One line about today".
  - Lưu dòng nhật ký, chọn một trong hai:
    - Bảng `daily_logs`: đơn giản, khuyên dùng trước.
    - Thêm một dòng vào ghi chú "Daily log": phải ghi vào Yjs bằng code, rủi ro hơn.
- **Tuần:**
  - Mở bằng thông báo tối Chủ nhật, hoặc từ menu.
  - Tính cục bộ: số việc xong theo ngày (`completed_at`), giờ focus (`focus_sessions`), số việc bị dời (đếm lần đổi ngày; nếu chưa lưu thì bỏ chỉ số này ở bản đầu), thẻ dùng nhiều nhất.
  - Không đếm chuỗi ngày, không chấm điểm.
  - "Plan next week" mở bước chọn việc của mục 3b nhưng cho 7 ngày.
- **Test:** đơn vị cho phần tính số liệu tuần, nhất là múi giờ và tuần bắt đầu từ thứ Hai.

### 4c. Kéo việc vào Lịch (bảng `7 · Kéo việc vào Lịch`)

- **Web:**
  - Cột "Unscheduled" bên phải gồm việc hôm nay chưa có giờ. Dùng dnd-kit kéo vào lưới giờ, bắt bước 15 phút.
  - Thả xuống: đặt `scheduled_start` và `duration_min` (mặc định `estimate_min` hoặc 30). Kéo mép dưới để đổi thời lượng. Kéo ra ngoài lịch để bỏ giờ.
  - Vạch đỏ chỉ giờ hiện tại.
- **Mobile, bản đầu đơn giản:** nhấn giữ việc → "Đặt giờ" → chọn giờ và thời lượng. Kéo thả trên mobile để sau.
- **Nhắc việc:** nếu việc có nhắc thì tính theo `scheduled_start`. Kiểm tra module `reminders` đang tính theo cột nào.
- **Trùng giờ:** chỉ vẽ cạnh nhau, không chặn.
- **Test:** đơn vị cho bắt bước và đổi thời lượng; e2e web cho kéo vào, kéo ra.

---

## Sáu quyết định: tình trạng ngày 2026-12-25

1. Ghi chú ↔ việc: đã chốt, giữ như hiện tại (ô tích trong ghi chú là gốc).
2. Nhật ký cuối ngày: đã chốt, ghi chú "Daily log".
3. Thanh tab dưới trên mobile: đã có (Checklist, Calendar, Notes, Search). Đã chốt: không thêm tab Focus.
4. Phông: mobile và editor dùng Plus Jakarta Sans. Đã chốt: web đổi theo (đã làm).
5. Giờ mặc định: đã chốt 9–18, 21:00, 4:00. Mốc 4:00 mới chỉ áp dụng cho việc tự mở màn lên kế hoạch.
6. Câu chữ tiếng Việt: đã viết trong `src/i18n/vi.ts`, người dùng chưa duyệt.

## Việc chưa kiểm chứng

- Mọi tên file và cột ở trên đều phải đối chiếu ở bước 0.2.
- Thanh tab dưới, nút FAB tròn trên mobile và phông Nunito Sans trên canvas là phỏng đoán.
- Chưa ước lượng được độ khó của editor (`editor-web`) vì chưa đọc code của nó.

## Lời nhắn cho session làm việc

Dán vào session Claude Code trên máy (trong repo, branch `feat/ui-redesign`):

```
Đọc docs/vibebuild/ui-enhance/plan.md và mở canvas thiết kế được nhắc trong đó.
Làm giai đoạn 0.2 trước: đối chiếu kế hoạch với code hiện tại, ghi kết quả vào
docs/vibebuild/ui-enhance/notes.md, sửa kế hoạch chỗ nào không khớp, rồi hỏi tôi
các "Quyết định còn mở". Chưa viết code tính năng cho tới khi tôi trả lời.
Sau đó làm lần lượt giai đoạn 0 → 1 → 2, mỗi giai đoạn chạy lint, typecheck,
test đơn vị và e2e web, và báo lại kèm ảnh chụp màn hình trước khi qua giai đoạn sau.
```
