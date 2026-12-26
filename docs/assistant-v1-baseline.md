# DotCode V1 — baseline trước khi thiết kế lại Assistant

**Mốc kiểm tra:** [GitHub main, `d7f370b`, PR #130](https://github.com/t1end4t/dotcode/tree/d7f370b149d18db93ce39fa22ed1afca4f91827f), 2026-12-26. V1 là tên gọi trong buổi thiết kế, không phải release tag. Các đường dẫn và số dòng dưới đây thuộc commit này. Không tính hai commit thử nghiệm #116 (`7b854ff`, `c454eaa`), prototype hay quyết định trong ADR chưa triển khai. Việc đóng issue cũ không chứng minh tính năng đã hoàn thành.

Đối chiếu với Q1–Q70 của bản [grilling](https://github.com/t1end4t/dotcode/blob/76ded603126742b32a2a95488332c2bca8bf2d89/docs/assistant-redesign-grilling.vi.md). Q71–Q81 chưa được chốt. Đây là kiểm kê, không phải spec hay thứ tự triển khai V2.

## Nền tảng đã có

| Phần | Có trong V1 | Ranh giới cần lưu ý |
|---|---|---|
| Library và Detector | Tìm repository, lưu Card, phát hiện Recipe, kiểm tra khả năng tương thích, đề xuất cài đặt. | Attach repository thông thường không tương đương Install Card có Detector result mới. `backend/api.mjs:292,328–350,606–608` |
| Installer | Store, Activation, Receipt; skill, CLI (mise/Nix), AppImage, MCP, subagent, plugin và service. Có update, rollback, pin theo loại được hỗ trợ. | Không phải mọi action đều dùng được với mọi loại hoặc được mở cho agent. `backend/installer.mjs:28,430–516,682,2425` |
| Ownership | Snapshot kiểm tra Store và Activation trên đĩa. Có phát hiện conflict, quét Unmanaged, adoption/unregister cho service đủ điều kiện. | Không phải cơ chế đối soát mọi thay đổi bên ngoài. Service có trạng thái chạy riêng với quyền quản lý. `backend/installer.mjs:187–207,285,653–662`; `backend/service.mjs:302–308` |
| Quan hệ | Service do DotCode tạo liên kết CLI qua `recipe.cliId`. Đã chặn disable/uninstall CLI nếu còn Receipt service phụ thuộc, không cần service đang chạy. | Chưa phải đồ thị `runs`/`uses` chung cho mọi Service, kể cả unit chỉ quan sát. `backend/installer.mjs:491,2234–2239,2256` |
| Giao diện | Library, Services, Models, Unmanaged; dock Assistant, tabs, lịch sử, model, effort, folder, ảnh, activity, approval, Stop và Reconnect. | Vẫn có bốn mục điều hướng. Hai mục và bỏ Model management trong ADR 0006 là đích thiết kế, không phải hiện trạng. `frontend/src/main.tsx:108,752–800`; `frontend/src/components/CodexSession.tsx:26–97` |

## Một tin nhắn đi qua V1 như thế nào?

1. UI lấy nội dung, ảnh, attachment và tối đa tám tin nhắn gần nhất cùng scope. Chat lưu trong `localStorage`. `frontend/src/main.tsx:152,322–326,561–600`.
2. Backend xác thực lựa chọn, đọc lại đối tượng theo ID và tạo context. Có GitHub URLs, Install Card, service, local model và Unmanaged. Service chỉ kèm `componentId`, `unit`, `state`, `port`, `listening`, `autostart`. Không tự gửi log. `backend/api.mjs:530–548,582–609`.
3. Agent nhận instructions và DotCode tools bên cạnh native tools. Có sẵn thuật ngữ, ưu tiên mise, Nix, kiểm tra trùng lặp và guidance quản lý. Chưa có gói Environment Context chung, đối tượng đang xem tự động, quan hệ một bước cho Attach hay tài liệu chuyên sâu tải theo nhu cầu. Host facts trong Detector không phải context mặc định. `backend/chat.mjs:7–21,49`; `backend/api.mjs:325–367,609–645`.
4. **Native approval:** request của runtime có thể chờ người dùng rồi tiếp tục trong cùng lượt. **Installer Plan:** tool trả proposal; UI duyệt qua API riêng rồi `reportPlan` tạo tin nhắn tự động để mở lượt tiếp theo khi đủ điều kiện. Đây là hai đường khác nhau. `backend/api.mjs:385–434,615–636,797–799`; `frontend/src/main.tsx:615–660`.
5. Backend chỉ giữ một `diagnostic` đang làm việc; lượt thứ hai nhận HTTP 409. UI poll trạng thái và reconnect không gửi lại yêu cầu. Lượt trả lời bình thường vẫn kết thúc với `Unresolved`. Không có chuỗi bắt buộc mọi yêu cầu phải trải qua một quy trình sửa lỗi. `backend/api.mjs:559–567,646–658`; `frontend/src/components/CodexSession.tsx:26–56`.

## Runtime thực tế

| | Codex | Claude Code |
|---|---|---|
| Tích hợp | CLI cài trên máy, app-server, `config/read`, `thread/start`, `turn/start`. | CLI cài trên máy qua Agent SDK, preset `claude_code` và instructions bổ sung. |
| Quyền | Sandbox `read-only`, yêu cầu `on-request` hoặc `never`; xử lý approval command và file. | `Read`, `Glob`, `Grep`; Ask thêm `Edit`, `Write`, `Bash`. Hook duyệt từng native call, kể cả đọc. |
| Cấu hình | Đọc cấu hình native và model/effort theo thư mục. Chưa kiểm chứng đầy đủ skills, hooks hoặc MCP cá nhân. | Dùng connection, alias và effort được hỗ trợ; không nạp subscription login, project settings, hooks, plugin, memory và MCP cá nhân như CLI thường. |
| Liên tục | Thread mới với `ephemeral: true`. | `persistSession: false`; queue follow-up trong lượt đang chạy, không phải resume sau khi kết thúc. |
| Bằng chứng | `backend/codex-app-server.mjs:64–68,106–143`; `backend/chat.mjs:43–49`. | `backend/claude-native.mjs:147–188,219–249`; `backend/api.mjs:568–578`; ADR 0007. |

**Phân biệt:** nhiều tab không có nghĩa nhiều agent chạy song song. Reconnect tới lượt còn sống không phải resume native conversation. Activity và command output đang cập nhật không chứng minh có streaming từng token câu trả lời. Cài được skill/plugin cho người dùng không đồng nghĩa agent trong panel đã tải chúng.

## Contract cần bảo toàn

- Cả hai agent dùng cùng các operation của DotCode; external MCP vẫn có xác thực và review link riêng. Có tám tool đọc (`search`, `repo_info`, `detect`, `list_components`, `list_models`, `list_unmanaged`, `service_status`, `existing_service_status`), cộng `plan` và `plan_status` trong Ask. Không có tool tự duyệt Plan. `backend/api.mjs:325–436,563,609–614`.
- `plan` đã hỗ trợ thêm Card, cài, repair AppImage, adoption, unregister và một số thao tác service. Chưa có update/rollback CLI hay chỉnh arguments service tổng quát qua tool này. `repair-service` hiện là trường hợp 9router cụ thể. `backend/api.mjs:326,367–398`; `backend/installer.mjs:2241–2248,2321–2326`.
- UI và MCP dùng chung Installer. Plan được kiểm tra nguồn, hạn, trạng thái và điều kiện thực thi; có khóa thực thi và kiểm tra lại Receipt. Plan trong bộ nhớ, không phải nhật ký bền vững sau restart. `backend/installer.mjs:409–428,553–561,624–668`.
- ADR 0007 nói context và tools Claude sẽ bổ sung sau, nhưng code tại mốc này đã truyền cả hai. Không mở lại việc tích hợp đó chỉ dựa trên ADR. Không bật mọi cấu hình Claude để đạt parity mà bỏ qua bằng chứng về allow rules và memory trong `docs/claude-access-108.md`.

## Bằng chứng chạy kiểm tra

Bản sao `git archive d7f370b`, dùng `node_modules` hiện có trong môi trường direnv. Không sử dụng source #116 cho kiểm tra V1.

- `npm run lint`: đạt. `npm test`: 240 test, 238 đạt, 2 bỏ qua do cần `DOTCODE_TEST_CODEX_BINARY`, không lỗi.
- Chạy riêng hai test `installed Codex` với Codex CLI 0.180.0, HOME tách biệt và provider loopback giả lập: 2/2 đạt (routing, duyệt/từ chối và tiếp tục).
- `tests/check-claude-session.sh` với backend V1 trong sandbox, CLI thật và provider fixture: đạt. Kiểm tra gồm native approvals, Read only, follow-up queue, reconnect và Stop.
- Không kiểm tra bằng tài khoản/model thật, browser, cài đặt cá nhân hoặc benchmark so sánh CLI. Các fixture chứng minh đường tích hợp, không chứng minh chất lượng suy luận hay tính tương đương đầy đủ với CLI.
