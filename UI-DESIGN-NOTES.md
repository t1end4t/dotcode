# DotCode — ghi chú tạm về hướng thiết kế GUI

Ghi lại hướng thiết kế đã chốt. `direnv exec . npm run dev` chạy UI với backend. Bản thử nghiệm dùng dữ liệu mẫu: `direnv exec . npm exec -- vite frontend --mode prototype`.

## Assistant là lối tương tác chính

Người dùng chủ yếu nhờ Assistant thao tác. GUI ưu tiên xem trạng thái, duyệt thay đổi và thỉnh thoảng thao tác trực tiếp. Mỗi trang chỉ hiện thông tin cần để quyết định; form và chi tiết mở khi được yêu cầu. Giữ Assistant dễ tiếp cận.

- **Điều hướng:** dùng nền nhẹ để phân biệt hover và tab đang chọn, không dùng gạch dưới.
- **Assistant:** panel dock bên phải, đã chốt theo bản mẫu `?variant=dock` (#112). Từ trên xuống: tiêu đề + New session + đóng; hàng tab Sessions (chấm trạng thái + tên); một dòng trạng thái (trạng thái bên trái, Review change / View outcome hoặc việc đang làm bên phải); hội thoại; ô nhập. Dùng tông xám chung của app, không theme riêng.
- **Hội thoại:** câu hỏi nằm bên phải; câu trả lời hiển thị Markdown. Các bước gom thành một dòng tóm tắt (“3 steps · 1 failed”), mỗi bước một dòng biểu tượng + tiêu đề + mũi tên; mở ra thấy ghi chú, lệnh và đầu ra đã lọc trong hai khung riêng. Bước lỗi hiện đỏ ngay, không cần mở. Proposed change là thẻ viền hổ phách ngay dưới câu trả lời.
- **Ô nhập:** Attach to chat và nút cài đặt agent (Codex/Claude Code) nằm trong ô nhập. Nút tròn là Send khi có chữ, là Stop khi trống và phiên đang chạy.
- **Session settings:** agent và effort là nút chọn ngang; model, quyền thay đổi và quyền dữ liệu là danh sách có biểu tượng, một dòng giải thích và dấu tích. Lựa chọn chưa hỗ trợ hiện mờ kèm lý do, không ẩn.
- **Áp dụng dần:** panel thật chỉ hiện phần backend đã chạy được. Sessions, Settings và chi tiết từng bước xuất hiện khi các issue tương ứng xong (#113–#116, #118, #119).
- **Đính kèm vào Assistant:** kéo từng card hoặc dòng, không kéo cả danh sách. Library đính kèm repo; Services đính kèm đúng service; On disk đính kèm đúng file Model; Discover đính kèm repo từ xa hoặc biến thể đã chọn; Unmanaged đính kèm đúng cài đặt được phát hiện. Thả chỉ thêm ngữ cảnh, không gửi tin, tải file hay chạy lệnh. Có **Attach to chat** tương đương cho bàn phím và mobile.
- **Duyệt Plan:** chi tiết, Approve/Reject và kết quả nằm ngay dưới câu trả lời đã đề xuất Plan. Plan từ MCP bên ngoài cũng được duyệt trong Assistant; liên kết `/#plan-…` mở đúng Plan. Library không hiển thị khối Pending Plans.

## Services

- **Card như Library:** hiện ngay tên service, CLI đang dùng, trạng thái chạy/dừng/lỗi, cổng theo dõi và Model đang gắn nếu có. Không cần bấm Details để xem thông tin thường dùng. Chỉ thu gọn cấu hình ít dùng như arguments.
- **Điều khiển trên card:** có **Start/Stop** và **Start at login**. Tắt tự khởi động không dừng tiến trình đang chạy; bật lại không chạy ngay.
- **Logs:** luôn có nút **Logs**, kể cả khi service chạy bình thường. Nếu service báo lỗi, mở gần lỗi mới nhất. Tô đỏ dòng lỗi và có nhãn `Error`; giữ các dòng trước và sau để dễ chẩn đoán. Prototype dùng log mẫu; chưa đọc log thật vào GUI vì có thể chứa secret.
- **Create service:** có nút ngay trên trang. Chọn CLI đã được DotCode quản lý và bật; nếu chưa có, dẫn sang Library. Chỉ mở form khi bấm tạo: tham số, cổng theo dõi và tên biến môi trường cần thiết, không nhập giá trị bí mật hay lệnh shell tùy ý. Tạo và Start là hai bước riêng.

## Models

- **Thiết kế riêng cho Models:** ưu tiên Model đang được service sử dụng, runtime, context đang cấu hình và số đo gần nhất nếu có. Bên dưới là **On disk**: các file đã có trên máy, quantization và dung lượng.
- **Discover:** mở với ô **Search Hugging Face** trống, không bày sẵn danh mục. Chỉ hiện kết quả sau khi gửi truy vấn theo tên hoặc repo. Kết quả là repo từ xa, không phải Model trên máy. Prototype chỉ trả kết quả GGUF mẫu theo truy vấn và mô phỏng tải; file chỉ xuất hiện trong **On disk** khi mô phỏng hoàn tất.
- **Chọn file:** so sánh các biến thể theo runtime/định dạng, quantization, dung lượng đĩa, context tối đa theo nguồn và RAM/VRAM ước tính nếu đủ dữ liệu; ghi rõ giả định.
- **Try model:** mở phiên chat thử ngay trong Models để nhập prompt, xem phản hồi và số đo của lần chạy. Tách khỏi Assistant quản lý máy. Prototype dùng phản hồi mẫu, không chạy inference thật.
- **Số đo của lần chạy:** tốc độ sinh token, thời gian tới token đầu tiên và RAM/VRAM, kèm runtime, phần cứng và thiết lập context. Không gắn số đo cố định cho file GGUF. Chưa đo thì ghi `Not measured`; số mẫu phải có nhãn. Chưa ưu tiên bảng xếp hạng benchmark chất lượng.

## Unmanaged

Giữ dạng danh sách để dò theo tên, loại, đường dẫn và xung đột; không dùng card như Services. Mỗi dòng có thể đính kèm vào Assistant.

Một luồng **Migrate…** cho app, CLI, skill, service và các loại phù hợp khác. 9router chỉ là ví dụ. Xác nhận nguồn cài bản thay thế; nếu chưa biết nguồn, yêu cầu chọn repo/gói, không đoán theo tên. Không đề xuất chuyển phần do Nix quản lý.

Bản nháp chỉ ra xung đột (cổng, PATH, skill trùng), dữ liệu cần giữ và cách quay lại. Lưu bản nháp không thay đổi máy. Khi có backend, chuyển đổi cần duyệt riêng, kiểm tra bản mới hoạt động trước khi đánh dấu hoàn tất, không tự gỡ hay tiếp quản bản cũ tại chỗ.

## Import data khi đổi máy

**Yêu cầu:** có cách mang thiết lập DotCode sang máy mới để đỡ cài thủ công.

**Đề xuất chưa chốt:** đặt Import data và Export setup trong Settings. Mang danh sách repo và cấu phần dự định cài lại, không mang token, secret hay trạng thái cài đặt của máy cũ. Import cho xem trước những gì cần cài và không tự chạy cài đặt. Chưa chốt định dạng file hay dữ liệu chi tiết cần mang theo.
