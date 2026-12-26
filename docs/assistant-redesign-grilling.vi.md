## Người dùng

```text
<command-message>grill-with-docs</command-message>
<command-name>/grill-with-docs</command-name>
<command-args>bây giờ ta cần làm một công việc quan trọng, đó là đánh giá workflow của chúng ta, hiện tại tôi muốn biến nó thành trải nghiệm dùng claucde-code hay codex bình thường, nhưng nó sẽ khôn hơn ở chỗ là nó biết thông tin (context), tôi đoán nó ở bước 3 (chúng ta cần verify lại) và đã có một prototype dạng html nói về nó

nhưng ở đây thì khác, ta đang gò nó ở dạng chẩn đoán, review, duyệt thay đổi, xác minh, đúng không ? tôi nghĩ nó không cần như vậy, ta chỉ cần hướng dần nó làm đúng, ví dụ như thế này:
1. vì đã có các harness rất tốt mà bên khác làm (gpt, anthopic) làm nên tôi đoán các con AI này ổn và biết làm
2. nhưng vì chúng ta đã xác định một số specific kĩ thuật như dùng mise, nix, v.v... nên có thể thêm các instruction cho nó 

bạn nghĩ thế nào, trước tiên chưa cần grilling, tôi cần verify thông tin trước</command-args>
```

---

## Assistant

Mình nghĩ hướng bạn đang nói **đúng với ý tưởng ban đầu của DotCode hơn so với hướng implementation hiện tại**. Và sau khi đối chiếu prototype, spec, roadmap và source code, có một số thông tin khá đáng chú ý.

## 1. Bạn nhớ đúng về prototype HTML

Prototype vẫn còn trong lịch sử Git:

[assistant-context.prototype.html](https://github.com/t1end4t/dotcode/blob/41b28b3179d563274f845ea7f0f5fe7298cf6052/backend/assistant-context.prototype.html)

Tiêu đề của nó chính xác là:

> Assistant của DotCode: Codex đầy đủ, hiểu thêm về app

Và đây là câu hỏi thiết kế được ghi ngay đầu prototype:

> Nếu Assistant chạy đúng như Codex bên ngoài (cùng sandbox, mạng, web search, MCP, skills theo cấu hình của bạn) và DotCode chỉ *cộng thêm* ngữ cảnh và công cụ về app, thì Assistant có tự chẩn đoán và sửa được service hỏng như 9router không, mà vẫn không làm lệch Receipt hay ghi đè cấu hình bị sửa ngầm?

**Đây gần như chính xác là những gì bạn vừa mô tả.**

Tuy nhiên, prototype này là mô phỏng trong bộ nhớ, chưa phải bằng chứng thực nghiệm về khả năng của agent.

## 2. Đúng, phần context nằm ở bước 3

Theo [#91 — Design DotCode as an AI System Assistant](https://github.com/t1end4t/dotcode/issues/91), roadmap hiện tại là:

| Bước | Nội dung | Trạng thái |
|---|---|---|
| 0 | Xác định baseline | Đã qua |
| 1 | Tích hợp Claude Code và Codex | Đã có integration |
| **2** | **Hoàn thiện shared Assistant workflow** | **Đang làm** |
| 3 | Enrich Attach — bổ sung context thông minh | Chưa tới |

Bước 3 có dẫn link trực tiếp đến prototype HTML trên.

Nhưng có một điểm quan trọng: **roadmap hiện tại chỉ đưa phần context của prototype vào bước 3, chứ không cam kết toàn bộ trải nghiệm native như prototype mô tả.**

Bước 3 tập trung vào:

- Quan hệ giữa Service và Component.
- Target được đính kèm và các đối tượng liên quan trực tiếp.
- Thông tin quản lý, nguồn cài đặt.
- Đọc logs và thông tin bổ sung khi cần.
- Tránh gửi dữ liệu không cần thiết.

Còn việc agent có được hoạt động giống CLI bình thường hay không là một quyết định khác.

## 3. Chúng ta có đang gò AI vào một workflow không?

**Có, nhưng chưa hoàn toàn.** Cần phân biệt giữa spec và implementation thực tế.

### Về spec

[#111 — DotCode AI System Assistant](https://github.com/t1end4t/dotcode/issues/111) đang yêu cầu khá nhiều thứ:

- Diagnosis.
- Review proposed changes.
- Exact action và bounded goal authorization.
- Apply.
- Failure recovery.
- Reconciliation.
- Goal verification.
- Session lifecycle.
- Conflict coordination.
- Execution authority.
- Disclosure policy.

Đặc biệt, #116 vừa rồi đang tiến theo hướng DotCode tự định nghĩa thế nào là một repair thành công.

Ví dụ, chúng ta vừa viết logic riêng cho việc kiểm tra launcher AppImage và service 9router.

Đây là chỗ mình thấy cần xem xét lại. Nếu mỗi loại vấn đề đều cần DotCode tự định nghĩa cách sửa, cách phục hồi và cách xác minh, chúng ta có nguy cơ phải xây dựng một hệ thống xử lý sự cố song song với chính agent mà chúng ta đã tích hợp.

### Về implementation

Chúng ta chưa viết một state machine bắt buộc AI phải đi qua từng bước.

Thậm chí #111 còn ghi rõ:

> Hosts retain their native loops [...] Do not add a second planner.

Tức là về nguyên tắc, agent vẫn tự quyết định cách giải quyết vấn đề.

Nhưng DotCode đang xây khá nhiều lớp kiểm soát bao quanh agent, khiến trải nghiệm thực tế khác với CLI bình thường.

| Khả năng | Claude Code/Codex thông thường | DotCode hiện tại |
|---|---|---|
| Agent tự lên kế hoạch | Có | Có |
| Agent tự chọn cách giải quyết | Có | Có, trong giới hạn |
| Cấu hình cá nhân | Theo cấu hình người dùng | Bị giới hạn |
| MCP cá nhân | Theo cấu hình người dùng | Claude chỉ dùng MCP được DotCode cấp |
| Quyền thực thi | Theo cấu hình người dùng | DotCode kiểm soát thêm |
| Session persistence | Native hỗ trợ | Đang dùng session tạm |
| Goal verification | Agent tự thực hiện | Bắt đầu có logic riêng của DotCode |
| Context về DotCode | Không có sẵn | Có một phần |

Có thể kiểm tra tại:

- `backend/claude-native.mjs:234-239` — `settingSources: []`, `strictMcpConfig: true`, `persistSession: false`, `permissionMode: 'dontAsk'`.
- `backend/codex-app-server.mjs:111` — `sandbox: 'read-only'`, `ephemeral: true`.

Nói cách khác, **chúng ta đang sử dụng native harness, nhưng chưa cung cấp native experience.**

## 4. Ý tưởng thêm instruction của bạn thực ra đã có trong code

Đây là phần thú vị nhất.

Tại `backend/chat.mjs:7-21`, chúng ta đã bổ sung instructions cho cả Claude Code và Codex.

Ví dụ:

> Prefer mise for a suitable CLI, stable releases, and compatible CPU variants when acceleration is not requested.

> Use Detector host facts rather than asking the user for them.

> For Library, install, service or Model changes that DotCode manages, prefer the DotCode plan tool over editing DotCode files or running installers yourself.

Hiện tại agent đã được hướng dẫn về:

- Library, Card, Component, Receipt, Activation.
- Unmanaged installation.
- mise, Nix flake, nixpkgs.
- AppImage.
- Cách tránh cài đặt trùng.
- Cách quản lý service.
- Cách sử dụng công cụ của DotCode.

Claude Code nhận chúng qua:

```js
systemPrompt: {
  type: 'preset',
  preset: 'claude_code',
  append: claudeInstructions
}
```

Codex nhận chúng qua:

```js
developerInstructions
```

**Cơ chế bạn đề xuất đã tồn tại. Chúng ta không cần xây lại nó.**

Vấn đề là nên đặt bao nhiêu trách nhiệm vào instructions, context và tools, thay vì viết thêm application logic.

## 5. Theo mình, DotCode nên hướng tới mô hình nào?

Mình nghiêng về hướng:

**Native Agent + DotCode Context + DotCode Instructions + DotCode Tools.**

Thay vì:

**DotCode Repair Workflow chạy trên một AI Agent.**

Sự khác nhau nằm ở việc ai chịu trách nhiệm giải quyết vấn đề.

### Agent chịu trách nhiệm

- Hiểu yêu cầu.
- Lên kế hoạch.
- Tìm kiếm thông tin.
- Đọc logs.
- Điều tra nguyên nhân.
- Chọn giải pháp.
- Thử nghiệm.
- Xử lý thất bại.
- Tự kiểm tra kết quả.
- Trao đổi với người dùng.

Đó vốn là những việc Claude Code và Codex đã được thiết kế để làm.

### DotCode chịu trách nhiệm

- Cung cấp context chính xác.
- Cung cấp kiến thức đặc thù về môi trường.
- Cung cấp công cụ thao tác với hệ thống mà DotCode quản lý.
- Bảo vệ tính nhất quán của dữ liệu do DotCode quản lý.
- Hiển thị hoạt động và các yêu cầu cấp quyền của agent.
- Cho phép người dùng tương tác với agent thuận tiện.

Không cần DotCode biết trước mọi loại sự cố mà người dùng có thể gặp.

## 6. Ví dụ cụ thể: 9router không hoạt động

Giả sử người dùng attach service 9router và hỏi:

> Sao con này không chạy được nữa, sửa giúp tôi.

Theo hướng bạn đề xuất, DotCode chỉ cần cung cấp context tương tự:

```yaml
service:
  name: 9router
  manager: systemd-user
  state: failed
  expected_port: 20128
  managed_by: dotcode

component:
  kind: cli
  backend: mise
  source: github.com/decolua/9router
  version: 0.x.x

environment:
  os: NixOS
  architecture: x86_64-linux

available_tools:
  - service_status
  - list_components
  - plan
```

*Đây là ví dụ minh họa, không phải payload hiện tại.*

Kèm instructions:

```md
- This machine runs NixOS.
- Prefer mise for compatible CLI installations.
- Use DotCode tools to modify managed components.
- Do not edit generated Nix store files.
- Preserve unmanaged installations.
- Verify that the user's original problem is resolved.
```

Sau đó để Claude Code hoặc Codex tự làm việc.

Agent có thể:

1. Đọc trạng thái service.
2. Đọc journal.
3. Tìm tài liệu upstream.
4. Phát hiện vấn đề liên quan đến terminal.
5. Đề xuất thêm `--tray`.
6. Yêu cầu quyền thay đổi.
7. Restart service.
8. Kiểm tra endpoint.
9. Báo kết quả cho người dùng.

Hoặc agent có thể phát hiện nguyên nhân hoàn toàn khác và đi theo một hướng khác.

**DotCode không nhất thiết phải lập trình trước chín bước đó.**

## 7. Tuy nhiên, có một ranh giới mình nghĩ nên giữ

Không phải mọi thứ đều nên giải quyết bằng instructions.

Ví dụ DotCode đã cài một CLI và lưu Receipt. Nếu agent tự sửa file bên dưới mà không cập nhật Receipt, trạng thái DotCode có thể sai, dẫn đến lỗi update hoặc uninstall sau này.

Do đó cần phân biệt:

| Loại quy tắc | Cách thực hiện phù hợp |
|---|---|
| Ưu tiên mise khi cài CLI | Instruction |
| Khi nào nên dùng Nix | Instruction |
| Cách điều tra service lỗi | Agent tự quyết định |
| Cách xác minh một vấn đề đã được giải quyết | Agent tự quyết định |
| Context của service đang được chọn | DotCode cung cấp |
| Không làm sai lệch Receipt | Installer bảo đảm |
| Không tự ý nhận quản lý Unmanaged installation | Ràng buộc ownership |
| Cho phép thực thi command | Cơ chế permission với phạm vi rõ ràng |

Instructions hướng dẫn hành vi, nhưng không phải cơ chế đảm bảo quyền hạn hoặc tính toàn vẹn dữ liệu.

## 8. Đánh giá lại công việc #116 vừa rồi

Sau khi đối chiếu, mình nghĩ chúng ta nên **tạm dừng #116 và chưa tiếp tục #117** cho đến khi thống nhất lại hướng thiết kế.

Không phải mọi thứ trong #116 đều không cần thiết.

| Phần đã làm | Nhận định ban đầu |
|---|---|
| Approval indicator | Nên giữ |
| Review change / View outcome | Nên giữ |
| Hiển thị diff, command | Nên giữ |
| Native approval interaction | Nên giữ |
| Installer ownership | Nên giữ |
| Hardcode verification cho từng loại repair | Cần xem xét lại |
| Hardcode recovery cho từng loại repair | Cần xem xét lại |
| Ép mọi cuộc hội thoại có trạng thái Verified/Unresolved | Cần xem xét lại |
| Xây dựng thêm workflow điều phối agent | Cần xem xét lại |

Đặc biệt, nếu người dùng chỉ hỏi một câu như *“mise và nix khác nhau thế nào?”*, việc kết thúc cuộc hội thoại bằng trạng thái **Unresolved** rõ ràng không phù hợp. Nhưng implementation hiện tại vẫn có thể làm vậy tại `backend/api.mjs:650`.

Đó là dấu hiệu cho thấy chúng ta đang thiết kế Assistant quá thiên về use case sửa lỗi.

---

**Kết luận của mình:** giá trị khác biệt của DotCode không nên nằm ở việc xây dựng một agent harness tốt hơn Anthropic hay OpenAI. Nó nên nằm ở việc cung cấp cho những harness đó những kiến thức, dữ liệu và khả năng thao tác mà chúng không có khi chạy độc lập.

Hay nói ngắn gọn:

> DotCode nên là nơi dùng Claude Code hoặc Codex với sự am hiểu sâu về máy tính của người dùng, chứ không phải một trình sửa lỗi có tích hợp Claude Code hoặc Codex.

Chưa thay đổi code, spec, roadmap hay các commit hiện tại. Chưa bắt đầu grilling.

---

## Người dùng

bây giờ bắt đầu grilling theo hướng này đi

---

## Assistant

# Vòng 1 — Định nghĩa lại bản chất của Assistant

Trước khi bàn đến technical implementation, permissions hay context được truyền như thế nào, chúng ta cần thống nhất **DotCode Assistant là sản phẩm gì và trách nhiệm của nó dừng ở đâu.**

Những quyết định ở vòng này có thể khiến một phần đáng kể của #111, #116, #117 và #118 không còn cần thiết.

---

❓ **Q1 — Bản chất của Assistant**

Bạn có muốn định nghĩa Assistant là **Claude Code hoặc Codex chạy bên trong DotCode, được bổ sung kiến thức và khả năng thao tác với DotCode**, thay vì một AI System Assistant do chúng ta tự thiết kế workflow?

Tức là nếu bỏ toàn bộ context, instructions và tools riêng của DotCode đi, người dùng vẫn có một coding agent hoạt động bình thường.

➡️ **Đề xuất: Có.** Đây là nguyên tắc nền tảng để tránh việc chúng ta vô tình xây dựng lại một agent harness.

---

❓ **Q2 — Phạm vi công việc của Assistant**

Người dùng có được sử dụng Assistant cho những công việc hoàn toàn không liên quan đến DotCode không?

Ví dụ:

- Viết một Python script.
- Phân tích một repository.
- Sửa cấu hình Neovim.
- Debug lỗi mạng.
- Viết một Nix flake.
- Hỏi một câu kiến thức thông thường.
- Làm việc trên một project trong thư mục bất kỳ.

Hay Assistant chỉ nên phục vụ việc quản lý phần mềm và hệ thống?

➡️ **Đề xuất: Có, cho phép sử dụng tự do.** DotCode cung cấp thêm năng lực chứ không giới hạn mục đích sử dụng. Không cần phân loại câu hỏi nào thuộc hay không thuộc DotCode trước khi gửi cho agent.

---

❓ **Q3 — Ai quyết định workflow giải quyết vấn đề?**

Giả sử người dùng nói:

> Cài giúp tôi llama.cpp và làm cho nó chạy được với GPU.

Agent có thể cần tìm hiểu GPU, driver, CUDA, Vulkan, binary releases, Nix packages, khả năng tương thích và cấu hình runtime.

Chúng ta có đồng ý để agent tự quyết định toàn bộ quá trình giải quyết vấn đề, thay vì DotCode quy định các giai đoạn mà agent phải trải qua không?

Điều này đồng nghĩa với việc không bắt buộc mọi nhiệm vụ phải theo trình tự:

```text
Diagnosis
Review
Approval
Apply
Verification
```

Agent vẫn có thể thực hiện những bước đó nếu thấy cần thiết.

➡️ **Đề xuất: Có.** DotCode chỉ quan sát và hiển thị những gì agent thực sự đang làm. Không xây dựng thêm một workflow engine điều khiển agent.

---

❓ **Q4 — Ai chịu trách nhiệm xác minh kết quả?**

Đây là câu hỏi ảnh hưởng trực tiếp đến #116.

Ví dụ người dùng yêu cầu sửa service 9router. Sau khi sửa, có nhiều cách xác minh:

- Kiểm tra trạng thái systemd.
- Kiểm tra process.
- Kiểm tra port.
- Gửi HTTP request.
- Chờ một khoảng thời gian để xem service có crash không.
- Kiểm tra chức năng thực tế.

Chúng ta có muốn để agent tự quyết định cách xác minh, thay vì DotCode phải có logic verification riêng cho từng vấn đề?

DotCode vẫn có thể kiểm tra tính toàn vẹn của những gì chính nó quản lý. Ví dụ Installer kiểm tra binary đã được cài đúng và Receipt hợp lệ. Nhưng việc đó khác với xác minh mục tiêu ban đầu của người dùng.

➡️ **Đề xuất: Có.** Phân chia trách nhiệm:

- **Agent:** xác minh mục tiêu của người dùng.
- **Installer:** xác minh tính đúng đắn của thao tác mà Installer thực hiện.
- **DotCode UI:** hiển thị kết quả và bằng chứng, không tự suy diễn rằng vấn đề đã được giải quyết.

---

❓ **Q5 — Mức độ tương đồng với Claude Code và Codex bên ngoài**

Khi nói trải nghiệm giống Claude Code hoặc Codex bình thường, chúng ta muốn giống đến mức nào?

Có hai hướng:

**A. Native experience thực sự**

Agent có thể sử dụng những gì người dùng đã cấu hình và tin cậy, trong phạm vi runtime hỗ trợ:

- Models và providers.
- Skills.
- MCP servers.
- Plugins.
- Hooks.
- Custom instructions.
- Web search.
- Subagents.
- Memory.
- Permission settings.

DotCode bổ sung context và tools của mình.

**B. Native intelligence trong môi trường do DotCode kiểm soát**

Vẫn sử dụng agent loop gốc nhưng DotCode quyết định những công cụ, cấu hình, quyền và khả năng nào được sử dụng.

Đây là hướng gần với implementation hiện tại hơn.

➡️ **Đề xuất: A — Native experience thực sự.** Tận dụng hệ sinh thái mà người dùng đã cấu hình thay vì yêu cầu họ cấu hình lại trong DotCode. Việc tin cậy cấu hình nào, quyền nào được kế thừa và dữ liệu nào được gửi đi sẽ cần thảo luận riêng ở vòng tiếp theo.

---

❓ **Q6 — DotCode là người hướng dẫn hay người kiểm soát?**

Ví dụ DotCode ưu tiên mise để cài CLI. Nhưng agent phát hiện package trên mise đã lỗi thời, trong khi nixpkgs có phiên bản mới và phù hợp hơn.

Agent có được tự quyết định sử dụng Nix không?

Tương tự, nếu cả mise và Nix đều không phù hợp, agent có được tìm hiểu và đề xuất phương pháp khác không?

➡️ **Đề xuất: Có.** Phân biệt rõ hai loại quy tắc:

| Guidance — có thể linh hoạt | Invariant — phải được bảo đảm |
|---|---|
| Ưu tiên mise | Không làm sai lệch Receipt |
| Ưu tiên stable release | Không ghi đè tài nguyên không sở hữu |
| Ưu tiên binary tương thích | Không tự nhận quản lý Unmanaged |
| Ưu tiên phương pháp đã hỗ trợ | Không tự cấp quyền |
| Xác minh sau khi sửa | Không khai báo sai trạng thái Installer |

Guidance được truyền bằng instructions. Invariant được bảo đảm bằng các cơ chế kỹ thuật khi DotCode thực hiện thao tác.

---

❓ **Q7 — DotCode có cần phát triển khả năng giải quyết từng loại sự cố cụ thể không?**

Ví dụ hiện tại backend đã có những logic đặc thù như:

- Nhận diện lỗi 9router thiếu `--tray`.
- Repair launcher AppImage.
- Khôi phục companion command.
- Phát hiện một số trường hợp cần repair.

Nếu ngày mai xuất hiện một phần mềm mới với lỗi hoàn toàn mới, chúng ta có đồng ý rằng **không cần thêm code vào DotCode chỉ để Assistant có thể giải quyết lỗi đó** không?

Thay vào đó, DotCode cung cấp các công cụ đủ tổng quát để agent có thể tự giải quyết.

Ví dụ, thay vì liên tục bổ sung:

```text
repair-9router
repair-ollama
repair-llama-server
repair-orca
repair-...
```

Chúng ta tập trung vào các thao tác có thể tái sử dụng:

```text
inspect_service
read_service_logs
update_service
restart_service
inspect_component
update_activation
```

Danh sách này chỉ để minh họa, chưa phải thiết kế API.

➡️ **Đề xuất: Có.** Chỉ bổ sung logic đặc thù khi nó thực sự thuộc trách nhiệm của Installer hoặc là một tính năng độc lập hữu ích cho sản phẩm, không phải vì agent cần một kịch bản sửa lỗi được viết sẵn.

---

❓ **Q8 — Tiêu chí đánh giá Assistant thành công**

Chúng ta có đồng ý sử dụng trải nghiệm Claude Code/Codex bên ngoài làm baseline để đánh giá DotCode Assistant không?

Ví dụ cùng một nhiệm vụ:

> Sửa service 9router đang bị crash.

| Tiêu chí | Kỳ vọng với DotCode |
|---|---|
| Khả năng giải quyết vấn đề | Không kém agent chạy trực tiếp |
| Khả năng sử dụng công cụ | Không bị hạn chế vô lý |
| Số lần hỏi người dùng | Ít hơn nhờ context |
| Số lần phải tự tìm thông tin máy | Ít hơn nhờ context |
| Hiểu nguồn gốc phần mềm | Tốt hơn |
| Hiểu quan hệ giữa các thành phần | Tốt hơn |
| Bảo toàn trạng thái DotCode | Tốt hơn |
| Khả năng xử lý vấn đề chưa từng gặp | Không phụ thuộc vào kịch bản đã lập trình |

➡️ **Đề xuất: Có.** Nếu sử dụng agent bên trong DotCode lại khó chịu hơn sử dụng trực tiếp trong terminal mà không mang lại lợi ích tương xứng, đó là một thất bại về thiết kế.

---

## Cây quyết định hiện tại

```text
Assistant
├── Bản chất sản phẩm                Q1
├── Phạm vi sử dụng                  Q2
├── Quyền tự quyết của agent         Q3
├── Trách nhiệm verification         Q4
├── Native experience                Q5
├── Guidance và invariants           Q6
├── Khả năng xử lý sự cố mới         Q7
└── Tiêu chí thành công              Q8
```

Sau khi thống nhất vòng này, các nhánh tiếp theo sẽ liên quan đến:

- Native runtime, configuration và permissions.
- Context, Attach và khả năng tự khám phá thông tin.
- Instructions và domain knowledge.
- Tools, Installer và ownership boundaries.
- Conversation UI và session lifecycle.
- Những phần cần giữ, bỏ hoặc thay đổi trong roadmap hiện tại.

**Chưa thay đổi code hay tài liệu ở giai đoạn này.** Bạn có thể trả lời từng câu hoặc đồng ý toàn bộ và chỉ nêu những điểm muốn điều chỉnh.

---

## Người dùng

đồng ý hết

---

## Assistant

Đã chốt 8 nguyên tắc của vòng 1.

**Định hướng sản phẩm: Native Agent, enhanced by DotCode.**

DotCode không xây dựng một AI agent mới, không xây dựng workflow engine, không cạnh tranh với harness của OpenAI hay Anthropic. DotCode làm cho những agent đó hiểu rõ hơn về môi trường mà chúng đang hoạt động.

# Vòng 2 — Native runtime, configuration & permissions

Vòng này rất quan trọng vì nó quyết định chúng ta có thực sự đạt được native experience hay chỉ đang mô phỏng nó.

Có một nguyên tắc cần phân biệt trước: **sử dụng native agent không nhất thiết đồng nghĩa với cấp toàn quyền cho agent.**

---

❓ **Q9 — Sử dụng chính bản Claude Code và Codex đã cài trên máy**

DotCode có nên sử dụng trực tiếp bản Claude Code và Codex mà người dùng đã cài đặt, thay vì đóng gói hoặc duy trì một phiên bản agent riêng?

Ví dụ, người dùng cập nhật Claude Code bằng npm hoặc mise thì DotCode cũng sử dụng phiên bản mới đó, miễn là tương thích với integration hiện tại.

Nếu chưa cài đặt, DotCode hướng dẫn cài đặt hoặc cung cấp lựa chọn cài đặt, không tự động thay thế bằng một runtime khác.

➡️ **Đề xuất: Có.** Sử dụng executable của người dùng thông qua Claude Agent SDK và Codex app-server. Kiểm tra compatibility khi phiên bản thay đổi, không duy trì một bản fork hoặc một runtime song song.

---

❓ **Q10 — Kế thừa cấu hình cá nhân**

Giả sử người dùng đã dành nhiều thời gian để cấu hình:

```text
~/.claude/
├── CLAUDE.md
├── settings.json
├── skills/
├── agents/
└── plugins/

~/.codex/
├── AGENTS.md
├── config.toml
└── skills/
```

Họ đã thiết lập MCP servers, hooks, custom instructions, providers và những workflow cá nhân.

Khi mở Assistant trong DotCode, những cấu hình này có nên tiếp tục hoạt động như khi mở agent từ terminal không?

Điều này cũng có nghĩa là nếu người dùng đã cài một skill để làm việc với NixOS, DotCode không cần tự triển khai lại năng lực đó.

➡️ **Đề xuất: Có.** Mặc định hướng tới việc tái sử dụng cấu hình cá nhân đã được người dùng tin cậy, trong phạm vi runtime hỗ trợ. Không sao chép cấu hình, không tạo một hệ sinh thái skills, hooks hay plugins riêng của DotCode.

---

❓ **Q11 — Trust đối với project configuration**

Đây là vấn đề khác với cấu hình cá nhân.

Giả sử người dùng mở một repository vừa clone từ GitHub. Repository đó có thể chứa:

```text
project/
├── CLAUDE.md
├── AGENTS.md
├── .claude/
│   └── settings.json
└── .mcp.json
```

Một số cấu hình có thể làm agent chạy hook hoặc khởi động MCP server của bên thứ ba.

Chúng ta có nên giữ nguyên cơ chế trust của native agent thay vì tự động tin cậy mọi thư mục mà người dùng mở trong DotCode không?

➡️ **Đề xuất: Có.** Tôn trọng quyết định trust có sẵn nếu runtime cung cấp được thông tin đáng tin cậy. Nếu chưa có, yêu cầu người dùng xác nhận trước khi kích hoạt cấu hình có khả năng thực thi code.

Chọn một thư mục làm working directory không đồng nghĩa với việc tin cậy mọi cấu hình bên trong nó.

---

❓ **Q12 — Ai quản lý permission?**

Hiện tại DotCode đang tự xây dựng một phần permission system thông qua Ask before changes, Read only và các approval card.

Trong khi đó, Claude Code và Codex đã có cơ chế permission và sandbox riêng.

Có hai hướng:

**A. Native permission làm nguồn quyết định chính**

- Claude Code sử dụng permission mechanism của Claude Code.
- Codex sử dụng permission mechanism của Codex.
- DotCode hiển thị các yêu cầu approval mà runtime gửi đến.
- Không yêu cầu duyệt lại cùng một native action hai lần.

**B. DotCode xây dựng permission system thống nhất**

- Mọi agent phải tuân theo một bộ permission chung.
- DotCode chịu trách nhiệm ánh xạ và kiểm soát hành vi của từng agent.
- Có thể đồng nhất UX hơn nhưng cần theo sát sự thay đổi của từng runtime.

➡️ **Đề xuất: A.** Native runtime chịu trách nhiệm về native actions. DotCode chịu trách nhiệm về quyền truy cập các operation riêng của DotCode.

Không tự xây lại permission engine mà các harness đã có.

---

❓ **Q13 — Có cần đồng nhất permission mode giữa các agent không?**

Claude Code và Codex có những khái niệm permission không hoàn toàn tương đương.

Ví dụ:

- Claude Code có các permission mode liên quan đến planning, tự chấp nhận chỉnh sửa và những mức quyền khác.
- Codex kết hợp sandbox policy và approval policy.

Chúng ta có muốn hiển thị những lựa chọn riêng của từng agent, thay vì cố ép chúng vào cùng một bộ mode của DotCode không?

Ví dụ giao diện có thể thay đổi theo agent đang chọn:

```text
Claude Code
  Model
  Effort
  Permission mode

Codex
  Model
  Effort
  Sandbox
  Approval policy
```

➡️ **Đề xuất: Có.** Thống nhất bố cục giao diện, không cố đồng nhất những semantics vốn khác nhau. Chỉ hiển thị mode mà integration thực sự hỗ trợ.

Điều này cũng giúp DotCode dễ thích ứng hơn khi OpenAI hoặc Anthropic bổ sung capability mới.

---

❓ **Q14 — Có tiếp tục phát triển Protected mode riêng của DotCode không?**

Đây có lẽ là quyết định ảnh hưởng lớn nhất đến roadmap hiện tại.

Trong #111 và #109, chúng ta có định hướng Protected, tức là DotCode kiểm soát dữ liệu được đưa tới provider, thay vì để agent trực tiếp đọc và gửi thông tin như bình thường.

Ví dụ:

```text
Native
  Agent đọc journalctl
  Agent nhận output
  Output có thể được gửi đến provider

Protected
  DotCode đọc journalctl
  DotCode lọc dữ liệu
  Agent nhận output đã xử lý
```

Protected có giá trị về privacy. Nhưng để bảo đảm đúng nghĩa, chúng ta phải kiểm soát cả những đường đọc dữ liệu khác của agent, bao gồm shell, file tools, MCP, plugins và hooks. Điều này có thể làm mất nhiều lợi ích của native experience.

➡️ **Đề xuất: Tạm đưa Protected ra khỏi critical path, chưa xóa vĩnh viễn.**

Ưu tiên Native experience trước. DotCode vẫn cần:

- Không tự động đưa secrets vào context.
- Không tự động đính kèm toàn bộ logs.
- Không lưu credentials không cần thiết.
- Minh bạch về provider và dữ liệu mà DotCode chủ động cung cấp.
- Không tuyên bố native agent được bảo vệ bởi cơ chế lọc mà DotCode không thực sự kiểm soát.

Protected có thể trở thành một capability độc lập trong tương lai nếu có nhu cầu thực tế.

---

❓ **Q15 — Working directory mặc định**

Agent thông thường luôn hoạt động trong một working directory. Nhưng DotCode khác IDE ở chỗ người dùng có thể mở Assistant mà không đứng trong một project nào.

Ví dụ:

- Đang xem Library.
- Đang xem service 9router.
- Đang tìm phần mềm mới.
- Muốn hỏi về cấu hình NixOS.
- Muốn sửa một project cụ thể.

Chúng ta nên chọn working directory mặc định như thế nào?

| Lựa chọn | Ưu điểm | Nhược điểm |
|---|---|---|
| Home directory (`~`) | Tự nhiên khi quản lý máy cá nhân | Phạm vi truy cập rộng |
| Workspace riêng của DotCode | Phạm vi khởi đầu nhỏ, độc lập | Không có sẵn context project cá nhân |
| Thư mục gần nhất | Tiện khi tiếp tục công việc | Có thể vô tình làm việc sai project |
| Luôn yêu cầu chọn | Rõ ràng | Tạo friction không cần thiết |

➡️ **Đề xuất: Workspace riêng của DotCode làm mặc định cho Session mới, cho phép chọn thư mục bất kỳ.** Session cũ giữ nguyên working directory của nó.

Đặc biệt, việc attach một Service hay một Library Card không tự động đổi working directory. Đó là hai khái niệm độc lập:

- **Working directory:** nơi agent đang làm việc.
- **Attached context:** đối tượng người dùng đang nói đến.

---

❓ **Q16 — Người dùng có được sử dụng các mức quyền cao mà native agent hỗ trợ không?**

Giả sử một người dùng có kinh nghiệm đã quen với việc chạy agent trong môi trường sandbox riêng hoặc sử dụng chế độ tự động phê duyệt một số thao tác.

DotCode có nên cho phép họ lựa chọn các mức quyền tương ứng mà native runtime cung cấp không?

Hay DotCode luôn buộc người dùng duyệt từng thay đổi, kể cả khi họ không muốn?

➡️ **Đề xuất: Có, cho phép lựa chọn các mức quyền native mà integration thực sự hỗ trợ**, với những điều kiện:

- Không mặc định bật mức quyền nguy hiểm.
- Việc nâng quyền phải có chủ đích và hiển thị rõ.
- Không hiểu nhầm quyền thực thi của native agent với quyền quản trị OS.
- Không tự động biến native permission thành quyền phê duyệt các Installer Plan.

Không cần DotCode tự phát minh thêm một chế độ Full access để mô phỏng những gì native agent đã làm được.

---

❓ **Q17 — Có chấp nhận rằng native agent có thể thay đổi hệ thống bên ngoài DotCode không?**

Đây là câu hỏi khó nhất của vòng này vì nó liên quan trực tiếp đến ownership.

Ví dụ người dùng yêu cầu:

> Cài ripgrep giúp tôi.

Agent có thể lựa chọn:

**Cách 1 — Thông qua DotCode Installer**

```text
DotCode quản lý installation
Có Receipt
Có Activation
Có update / uninstall
```

**Cách 2 — Thông qua native terminal**

```bash
mise use -g ripgrep
```

```text
Phần mềm được cài bên ngoài DotCode
Không có DotCode Receipt
Có thể được phát hiện dưới dạng Unmanaged
```

Nếu chúng ta thực sự muốn native experience, agent có thể thực hiện cách thứ hai khi quyền native cho phép.

Một trường hợp khác là người dùng yêu cầu agent chỉnh sửa trực tiếp một service mà DotCode đang quản lý. Nếu agent thực hiện qua shell, DotCode có thể không ngăn được thay đổi đó trong Native mode.

Chúng ta cần quyết định liệu DotCode có phải là **con đường duy nhất** để thay đổi hệ thống hay chỉ là **con đường được ưu tiên** khi thao tác với những tài nguyên mà nó quản lý.

➡️ **Đề xuất: Chấp nhận thay đổi bên ngoài DotCode.**

- Hướng dẫn agent ưu tiên DotCode tools cho các thao tác được hỗ trợ.
- Tôn trọng yêu cầu rõ ràng của người dùng khi họ muốn thao tác bên ngoài DotCode.
- Không tự tạo Receipt cho những thay đổi bên ngoài.
- Phát hiện trạng thái không khớp khi kiểm tra lại tài nguyên đang quản lý.
- Không âm thầm ghi đè thay đổi bên ngoài để khôi phục trạng thái cũ.
- Không tuyên bố có thể ngăn mọi thay đổi nếu native runtime thực sự có quyền thực hiện chúng.

Nói cách khác, DotCode phải bảo đảm tính đúng đắn của **những gì DotCode thực hiện và ghi nhận**, thay vì cố kiểm soát mọi thay đổi trên máy của người dùng.

---

## Cây quyết định sau vòng 1

```text
Native Agent, enhanced by DotCode
│
├── Product philosophy                         Đã chốt
│   ├── General-purpose agent
│   ├── Native agent loop
│   ├── Agent-owned problem solving
│   ├── Agent-owned goal verification
│   └── Guidance vs invariants
│
├── Runtime & configuration                    Vòng 2
│   ├── User-installed runtime                 Q9
│   ├── Personal configuration                 Q10
│   ├── Project trust                          Q11
│   ├── Native permissions                     Q12
│   ├── Agent-specific permission modes        Q13
│   ├── Protected mode                         Q14
│   ├── Working directory                      Q15
│   ├── Elevated permissions                   Q16
│   └── External modifications                 Q17
│
├── Context & Attach                           Chưa bàn
├── Instructions & domain knowledge            Chưa bàn
├── Tools & Installer                          Chưa bàn
├── Conversation & Session                     Chưa bàn
└── Roadmap reconciliation                     Chưa bàn
```

Trong vòng này, ba quyết định có ảnh hưởng kiến trúc lớn nhất là **Q12, Q14 và Q17**. Chúng quyết định DotCode là một lớp bổ sung năng lực cho agent hay một môi trường kiểm soát agent.

---

## Người dùng

đồng ý hết

---

## Assistant

Đã chốt toàn bộ vòng 2 (Q9–Q17).

Có ba thay đổi kiến trúc lớn so với định hướng cũ:

- **Native-first:** sử dụng runtime, configuration, skills, MCP và permission mechanism của chính agent.
- **Protected không còn nằm trên critical path:** chưa cần phát triển một môi trường thực thi bị kiểm soát riêng của DotCode.
- **DotCode không độc quyền quản lý máy:** chấp nhận thay đổi bên ngoài, phát hiện sự khác biệt và bảo toàn tính đúng đắn của dữ liệu mà nó quản lý.

# Vòng 3 — Context & Attach

Đây là phần mình cho rằng **quan trọng nhất để tạo nên giá trị khác biệt của DotCode**.

Claude Code và Codex vốn đã có thể đọc file, chạy command, tìm hiểu hệ thống. Nhưng chúng không tự nhiên biết:

- Người dùng đang đề cập đến installation nào.
- Phần mềm được cài bằng phương pháp gì.
- Service nào phụ thuộc vào CLI nào.
- Những gì DotCode đang quản lý.
- Những thay đổi nào đã xảy ra trước đó.
- Ý định đằng sau cấu hình hiện tại.

Chúng ta cần thiết kế cách cung cấp những thông tin này mà không làm context window bị quá tải.

---

❓ **Q18 — Context mặc định khi mở Assistant**

Giả sử người dùng mở Assistant, không attach bất kỳ thứ gì và hỏi:

> Máy tôi có chạy được model 30B không?

Hoặc:

> Có cách nào cài Docker phù hợp với máy tôi không?

Agent có nên ngay từ đầu biết một số thông tin cơ bản về môi trường mà nó đang hoạt động không?

Ví dụ:

```yaml
environment:
  os: NixOS
  architecture: x86_64-linux
  shell: bash

hardware:
  cpu: AMD Ryzen 9
  memory: 64 GiB
  gpu:
    - NVIDIA RTX 4090
  vram: 24 GiB

available_package_managers:
  - nix
  - mise

dotcode:
  capabilities:
    - library
    - installer
    - services
    - inventory
```

Đây là ví dụ minh họa, không phải thông tin máy thực tế.

➡️ **Đề xuất: Có.** Cung cấp một **Environment Context** nhỏ gọn khi bắt đầu Session, gồm những thông tin ổn định, thường xuyên hữu ích.

Không tự động đưa toàn bộ danh sách phần mềm, process, environment variables, logs hoặc cấu hình cá nhân vào context.

Agent có thể chủ động truy vấn thêm khi cần.

---

❓ **Q19 — Agent có nên biết người dùng đang xem gì trong UI?**

Giả sử người dùng đang mở trang chi tiết service 9router, sau đó mở Assistant và hỏi:

> Sao cái này không chạy?

Có ba cách thiết kế:

**A. Explicit context**

Người dùng bắt buộc phải attach service trước. Agent không biết UI đang hiển thị gì.

**B. Ambient context**

Agent tự động biết người dùng đang xem service 9router, nhưng không tự động nhận toàn bộ thông tin của service.

**C. Automatic attachment**

Mỗi khi người dùng chuyển sang một đối tượng khác, DotCode tự động attach toàn bộ context tương ứng.

➡️ **Đề xuất: B — Ambient context.**

Ví dụ:

```yaml
current_view:
  page: services
  selected_item:
    kind: service
    name: 9router
    id: service-123
```

Agent có thể hiểu từ "cái này" mà không cần người dùng thao tác thêm.

Tuy nhiên, nên có những nguyên tắc:

- Chỉ lấy thông tin tại thời điểm gửi tin nhắn.
- Không liên tục cập nhật context khi người dùng chuyển tab.
- Hiển thị rõ đối tượng đang được tham chiếu.
- Không tự thay đổi mục tiêu của một tác vụ đang chạy.
- Không coi việc đang xem một đối tượng là quyền sửa đối tượng đó.

---

❓ **Q20 — Attach có vai trò gì khi đã có Ambient Context?**

Nếu agent đã biết người dùng đang xem gì, nút Attach vẫn cần thiết không?

Ví dụ người dùng muốn:

> So sánh hai bản cài đặt này, xem bản nào nên giữ.

Hoặc:

> Kiểm tra xem service này có đang dùng đúng CLI kia không.

Họ cần đính kèm nhiều đối tượng, kể cả những đối tượng không còn xuất hiện trên màn hình.

➡️ **Đề xuất: Có, giữ Attach và phân biệt hai loại context.**

| | Ambient context | Explicit Attach |
|---|---|---|
| Nguồn | UI hiện tại | Người dùng chủ động chọn |
| Mục đích | Hiểu người dùng đang đề cập đến gì | Xác định đối tượng cần làm việc |
| Nội dung | Thông tin nhận diện tối thiểu | Thông tin chi tiết và quan hệ |
| Số lượng | Đối tượng đang được xem | Nhiều đối tượng |
| Ưu tiên | Thấp hơn | Cao hơn |
| Có thể loại bỏ | Có | Có |

Nếu hai loại context mâu thuẫn nhau thì ưu tiên đối tượng được attach rõ ràng, trừ khi nội dung tin nhắn cho thấy ý định khác.

---

❓ **Q21 — Attach những loại đối tượng nào?**

Prototype và roadmap cũ chủ yếu tập trung vào Library Card, Service và Unmanaged installation.

Nhưng nếu định hướng mới là một general-purpose agent, chúng ta có thể mở rộng khả năng attach.

| Đối tượng | Ví dụ |
|---|---|
| Library Card | `ggml-org/llama.cpp` |
| Installed Component | CLI `llama-server` được cài qua mise |
| Service | `llama-server.service` |
| Unmanaged installation | CLI được cài bằng npm bên ngoài |
| GitHub repository | URL chưa có trong Library |
| File | `configuration.nix` |
| Folder | `~/projects/my-app` |
| Image | Screenshot lỗi |
| Log hoặc output được chọn | Một đoạn journal |
| Error | Lỗi xảy ra trong DotCode |
| Installer operation | Một lần update thất bại |

Không nhất thiết tất cả phải được implement ngay trong phiên bản đầu tiên.

➡️ **Đề xuất: Có, thiết kế Attach như một cơ chế chung để tham chiếu đối tượng, không giới hạn ở các loại phần mềm.**

Ưu tiên ban đầu:

1. Các domain object mà DotCode đã quản lý.
2. GitHub repository, file, folder và image.
3. Error, log và kết quả operation.

Không cần tự xây một hệ thống quản lý file mới nếu native agent đã hỗ trợ khả năng đọc file và thư mục.

---

❓ **Q22 — Attach là gửi dữ liệu hay gửi tham chiếu?**

Giả sử người dùng attach service 9router.

Có ba cách cung cấp context.

**A. Chỉ gửi ID**

```yaml
service_id: service-123
```

Agent phải gọi tool để tìm hiểu mọi thứ.

**B. Gửi toàn bộ dữ liệu**

Bao gồm unit file, logs, process, cấu hình, dependency, lịch sử, thông tin CLI, repository README...

Agent có đủ dữ liệu ngay từ đầu nhưng có thể tốn hàng nghìn token cho những thông tin không cần thiết.

**C. Gửi một bản tóm tắt có cấu trúc và cung cấp khả năng đọc sâu hơn**

```yaml
service:
  id: service-123
  name: 9router
  state: failed
  manager: systemd-user
  managed_by: dotcode
  autostart: true
  expected_port: 20128

component:
  name: 9router
  backend: mise
  version: 0.x.x

source:
  repository: decolua/9router
```

Khi cần thêm thông tin, agent gọi tools hoặc sử dụng native tools của nó.

➡️ **Đề xuất: C — Progressive disclosure.**

Cung cấp đủ thông tin để agent bắt đầu làm việc có chất lượng mà không phải tự khám phá lại mọi thứ, nhưng không biến Attach thành hành động dump dữ liệu vào context window.

---

❓ **Q23 — Context có nên bao gồm quan hệ giữa các đối tượng không?**

Đây chính là phần đáng giá trong prototype HTML cũ.

Giả sử người dùng attach Library Card `llama.cpp`.

Trên máy có thể tồn tại:

```text
GitHub: ggml-org/llama.cpp
│
├── CLI: llama-server
│   ├── Backend: mise
│   ├── Variant: CUDA
│   └── Service: llama-server.service
│
├── CLI: llama-cli
│   └── Backend: Nix
│
└── Unmanaged installation
    └── ~/.local/bin/llama-server
```

Nếu người dùng hỏi:

> Update cái này giúp tôi.

Agent cần hiểu rằng update một CLI có thể ảnh hưởng đến service đang chạy, hoặc có thể tồn tại một binary khác đứng trước nó trên PATH.

Chúng ta có muốn DotCode cung cấp các mối quan hệ đó không?

➡️ **Đề xuất: Có.** Đây nên là một năng lực cốt lõi của DotCode.

Tuy nhiên:

- Chỉ khẳng định những quan hệ có bằng chứng xác thực.
- Phân biệt quan hệ đã xác minh với ứng viên có khả năng liên quan.
- Không giả định hai binary cùng tên là cùng một installation.
- Không giả định service thuộc quyền quản lý của DotCode chỉ vì nó sử dụng CLI được DotCode cài.
- Mặc định chỉ cung cấp các quan hệ trực tiếp (one hop), cho phép agent truy vấn sâu hơn.

Không nhất thiết phải sử dụng graph database. Đây là mô hình quan hệ về mặt domain, không phải quyết định công nghệ.

---

❓ **Q24 — Agent có được tự khám phá toàn bộ inventory mà không cần Attach không?**

Giả sử người dùng hỏi:

> Máy tôi có những phần mềm AI nào đang được cài?

Hoặc:

> Tôi có đang cài trùng Node.js bằng nhiều cách khác nhau không?

Hoặc:

> Tìm xem service nào đang sử dụng port 8080.

Người dùng không biết phải attach đối tượng nào vì chính họ đang cần agent tìm ra đối tượng đó.

➡️ **Đề xuất: Có.** Attach chỉ là cách cung cấp context nhanh, không phải điều kiện để agent được tìm hiểu hệ thống.

Agent có thể:

- Truy vấn Library.
- Liệt kê Components.
- Tìm Unmanaged installations.
- Kiểm tra Services.
- Tìm kiếm theo tên, repository hoặc đường dẫn.
- Khám phá thêm thông qua native tools trong phạm vi quyền hiện tại.

DotCode tools nên hữu ích ngay cả trong một cuộc hội thoại chưa attach bất cứ thứ gì.

---

❓ **Q25 — Context nên được cập nhật như thế nào khi trạng thái máy thay đổi?**

Giả sử lúc bắt đầu cuộc hội thoại:

```yaml
service:
  name: 9router
  state: failed
```

Sau đó agent chạy một số thao tác và service chuyển sang `active`.

Hoặc người dùng tự sửa bằng terminal bên ngoài trong lúc agent đang làm việc.

Chúng ta không muốn agent tiếp tục dựa vào thông tin cũ.

Có hai hướng:

**A. Reactive context**

DotCode liên tục theo dõi và chủ động inject mọi thay đổi vào cuộc hội thoại.

**B. Snapshot + on-demand refresh**

DotCode cung cấp snapshot tại thời điểm gửi, agent có thể đọc lại trạng thái khi cần.

➡️ **Đề xuất: B.**

- Context có thời điểm thu thập rõ ràng.
- Phân biệt dữ liệu ổn định và dữ liệu có thể thay đổi.
- Agent có thể đọc lại trạng thái hiện tại bất kỳ lúc nào.
- Operation của DotCode trả về kết quả thực tế sau khi hoàn thành.
- Installer tự kiểm tra lại các điều kiện quan trọng trước khi thực hiện thay đổi mà nó quản lý.

Không cần xây dựng một hệ thống đồng bộ hai chiều giữa toàn bộ trạng thái máy và context window của agent.

---

❓ **Q26 — Có nên cho phép người dùng xem chính xác context được DotCode gửi cho agent không?**

Đây là một tính năng có thể rất hữu ích, đặc biệt với người dùng kỹ thuật.

Ví dụ khi attach service, người dùng nhìn thấy:

```text
[9router.service ×]  [llama-server ×]
```

Khi bấm vào attachment:

```text
9router.service

  Status          Failed
  Managed by      DotCode
  CLI             9router
  Backend         mise
  Autostart       Enabled
  Port            20128

  Related
    9router CLI
    decolua/9router

  View context
```

Nút `View context` cho phép xem nội dung thực tế mà DotCode chuẩn bị gửi.

➡️ **Đề xuất: Có.** Context mà DotCode chủ động bổ sung nên minh bạch và có thể kiểm tra, nhưng không yêu cầu người dùng duyệt context mỗi lần gửi tin nhắn.

Cần phân biệt rõ đây là context do DotCode bổ sung, không phải toàn bộ prompt nội bộ, memory hoặc dữ liệu mà native agent có thể tự đọc sau đó.

---

❓ **Q27 — Context có nên chứa lịch sử hoạt động của DotCode không?**

Giả sử người dùng hỏi:

> Hôm qua nó vẫn chạy bình thường, sao hôm nay lại lỗi?

Những thông tin sau có thể rất hữu ích:

```text
Yesterday, 14:30
  Installed 9router 0.3.1 via mise

Yesterday, 15:10
  Created 9router.service

Today, 08:20
  Updated 9router 0.3.1 → 0.4.0

Today, 08:21
  Service failed to start
```

Agent có thể nhanh chóng nhận ra vấn đề có khả năng liên quan đến một lần update gần đây.

Nhưng đây cũng là một capability có thể khiến chúng ta phải xây thêm hệ thống lưu trữ lịch sử operation nếu dữ liệu hiện tại chưa đủ.

➡️ **Đề xuất: Có, nhưng chưa xây dựng một hệ thống event sourcing riêng.**

Ưu tiên khai thác những dữ liệu đã tồn tại:

- Receipt.
- Version hiện tại và version trước đó.
- Thời điểm installation.
- Kết quả Installer operation còn khả dụng.
- Thông tin từ service manager và journal khi cần.

Chỉ bổ sung operation history bền vững khi có nhu cầu sản phẩm rõ ràng. Không tự suy diễn lịch sử mà DotCode không thực sự ghi nhận.

---

❓ **Q28 — Agent có được tự tìm hiểu những thông tin mà DotCode chưa hỗ trợ không?**

Ví dụ DotCode chưa có domain model cho Docker, Podman, PostgreSQL hoặc Home Manager.

Người dùng hỏi:

> Kiểm tra giúp tôi tại sao PostgreSQL không khởi động sau khi rebuild NixOS.

Chúng ta có đồng ý rằng agent vẫn phải có khả năng xử lý vấn đề này bằng những native tools của nó, mà không cần chờ DotCode implement PostgreSQL integration không?

➡️ **Đề xuất: Có.** Những gì DotCode biết chỉ là một tập con của những gì agent có thể khám phá.

Không cần xây dựng:

```text
PostgreSQL integration
Docker integration
Redis integration
Home Manager integration
...
```

chỉ để Assistant biết cách làm việc với chúng.

Nếu một domain mới đáng để DotCode quản lý như một tính năng sản phẩm độc lập thì mới cân nhắc xây integration tương ứng.

---

## Mô hình context sau vòng này nếu được thông qua

```text
Native agent context
│
├── Native configuration
│   ├── Personal instructions
│   ├── Skills
│   ├── MCP servers
│   └── Project context
│
└── DotCode additions
    │
    ├── Environment context
    │   └── Thông tin cơ bản của máy
    │
    ├── Ambient context
    │   └── Đối tượng đang được xem trong UI
    │
    ├── Explicit attachments
    │   ├── Đối tượng người dùng chọn
    │   └── Quan hệ trực tiếp đã xác minh
    │
    └── On-demand discovery
        ├── DotCode tools
        └── Native tools
```

Một nguyên tắc xuyên suốt ở đây là **không biến DotCode thành một bản sao của hệ điều hành trong context window của AI.** Chỉ cung cấp những gì giúp agent hiểu nhanh hơn, chính xác hơn, hoặc những gì nó khó tự tìm ra.

Bạn có thể đồng ý toàn bộ như hai vòng trước, hoặc điều chỉnh từng câu. Riêng **Q19 (Ambient context), Q22 (progressive disclosure) và Q23 (quan hệ giữa các đối tượng)** sẽ ảnh hưởng trực tiếp đến thiết kế trải nghiệm người dùng.

---

## Người dùng

đồng ý hết

---

## Assistant

Đã chốt toàn bộ vòng 3 (Q18–Q28).

Đến đây, chúng ta đã xác định được ba lớp nền tảng:

| Lớp | Trách nhiệm |
|---|---|
| Native runtime | Cung cấp intelligence, agent loop, tools và hệ sinh thái cá nhân |
| Context | Giúp agent hiểu máy tính, phần mềm và đối tượng người dùng đang làm việc |
| DotCode | Cung cấp kiến thức và khả năng thao tác đặc thù mà agent không có sẵn |

# Vòng 4 — Instructions & Domain Knowledge

Vòng này đi thẳng vào ý tưởng ban đầu của bạn:

> Vì chúng ta đã xác định một số kỹ thuật cụ thể như dùng mise, Nix, v.v. nên có thể thêm instructions cho nó.

Mình muốn chúng ta phân biệt ba thứ:

- **Context:** máy này đang có gì?
- **Instructions:** nên làm việc với máy này như thế nào?
- **Tools:** có thể thực hiện những thao tác gì thông qua DotCode?

Nếu không phân biệt rõ, chúng ta rất dễ tạo ra một system prompt khổng lồ chứa mọi kiến thức mà chúng ta nghĩ agent có thể cần.

---

❓ **Q29 — Instructions của DotCode có nên đóng vai trò tương tự CLAUDE.md hoặc AGENTS.md không?**

Thay vì viết một system prompt cố định kiểu:

```text
You are a system repair assistant.
Follow these steps for every request:
1. Diagnose
2. Propose
3. Wait for approval
4. Apply
5. Verify
```

Chúng ta có thể cung cấp một bộ hướng dẫn giống như khi một developer viết `AGENTS.md` cho repository của mình.

Ví dụ:

```md
# Working with DotCode

DotCode manages software installations and services
on this machine.

## Environment
- This machine runs NixOS.
- Prefer user-level installations where appropriate.
- Do not modify generated Nix store files.

## Software installation
- Prefer mise for compatible CLI tools.
- Consider Nix when mise is unsuitable.
- Check existing installations before adding another.

## Managed resources
- Use DotCode tools for managed installations.
- Preserve user modifications.
- Distinguish managed and unmanaged resources.
```

Agent vẫn giữ nguyên identity, khả năng và phương pháp làm việc gốc của nó.

➡️ **Đề xuất: Có.** Xem DotCode instructions như một bộ kiến thức bổ sung về môi trường làm việc, không phải một agent persona mới.

Không thay thế native system prompt và không ghi đè file cấu hình cá nhân của người dùng.

---

❓ **Q30 — Có nên sử dụng chung một nguồn instructions cho tất cả agent không?**

Claude Code và Codex có cơ chế tiếp nhận instructions khác nhau, nhưng kiến thức về DotCode không phụ thuộc vào model.

Chúng ta có hai lựa chọn:

**A. Duy trì instructions riêng**

```text
claude-instructions.md
codex-instructions.md
```

**B. Một nguồn kiến thức chung**

```text
dotcode-instructions.md
```

Sau đó truyền cho từng runtime bằng cơ chế tương ứng:

- Claude Code: append vào system prompt.
- Codex: developer instructions.
- Agent khác trong tương lai: cơ chế tương đương.

➡️ **Đề xuất: B.** Một nguồn kiến thức chung, chỉ có adapter khác nhau ở những điểm runtime thực sự yêu cầu.

Hiện tại `backend/chat.mjs` đã gần với hướng này, nhưng vẫn có logic thay thế chuỗi để điều chỉnh hướng dẫn giữa Claude và Codex. Có thể làm sạch phần đó khi triển khai.

---

❓ **Q31 — Instructions nên luôn được đưa vào context hay tải theo nhu cầu?**

Giả sử chúng ta có kiến thức về:

- NixOS.
- Nix flakes.
- Home Manager.
- mise.
- AppImage.
- systemd.
- MCP servers.
- Claude Code plugins.
- Codex skills.
- GPU acceleration.
- Software migration.
- DotCode Installer.

Nếu tất cả đều nằm trong system prompt, người dùng chỉ hỏi một câu đơn giản cũng phải mang theo rất nhiều token không liên quan.

Có ba hướng:

**A. Luôn đưa toàn bộ vào prompt.**

**B. DotCode phân loại yêu cầu rồi lựa chọn instructions tương ứng.**

**C. Một bộ instructions cốt lõi nhỏ, phần kiến thức chuyên sâu được agent tự tìm đọc khi cần.**

Ví dụ:

```text
Core instructions
├── DotCode terminology
├── Ownership boundaries
├── Installation preferences
└── Available capabilities

On-demand knowledge
├── Installing CLI tools
├── Managing services
├── AppImage integration
├── Software migration
├── NixOS conventions
└── Troubleshooting managed resources
```

➡️ **Đề xuất: C.** Không xây một bộ phân loại intent để quyết định agent cần biết gì.

Agent đủ khả năng lựa chọn kiến thức cần đọc nếu chúng ta mô tả rõ những tài liệu và công cụ mà nó có thể sử dụng.

---

❓ **Q32 — Có nên tận dụng khái niệm Skills cho kiến thức chuyên sâu không?**

Claude Code và Codex đều có hệ sinh thái skills. Đây là cơ chế khá phù hợp với định hướng ở Q31.

Ví dụ về mặt tổ chức:

```text
dotcode/
├── instructions.md
└── skills/
    ├── software-installation/
    │   └── SKILL.md
    ├── service-management/
    │   └── SKILL.md
    ├── appimage-integration/
    │   └── SKILL.md
    └── software-migration/
        └── SKILL.md
```

Một skill về installation có thể chứa:

- Cách đọc Detector results.
- Khi nào chọn mise.
- Khi nào chọn Nix.
- Cách xử lý installation trùng.
- Cách chọn release variants.
- Cách sử dụng Installer tools.
- Những giới hạn thực tế của DotCode.

Điểm khác biệt là skill chỉ cung cấp kiến thức cho agent khi cần, không chạy một workflow bắt buộc.

➡️ **Đề xuất: Có.** Ưu tiên mô hình skill cho kiến thức chuyên sâu, tái sử dụng cơ chế native khi runtime hỗ trợ.

Tuy nhiên:

- Không bắt buộc phải cài skills vào `~/.claude` hay `~/.codex`.
- Không tự ý sửa global configuration.
- Không xây skill engine riêng.
- Nếu integration chưa hỗ trợ nạp skill theo Session, có thể cung cấp cùng nội dung qua một công cụ đọc tài liệu.

Cách phân phối skill cụ thể sẽ cần kiểm chứng kỹ thuật sau.

---

❓ **Q33 — DotCode nên hướng dẫn agent đến mức độ nào về NixOS?**

Claude Code và Codex vốn đã biết khá nhiều về NixOS. Chúng ta không cần dạy lại toàn bộ Nix language, flakes, derivations hay systemd.

Nhưng DotCode có thể biết những điều mà model không thể tự suy ra.

Ví dụ:

```md
- DotCode prefers user-level installations for
  independently managed CLI tools.

- DotCode-managed mise installations are isolated
  from the user's personal mise configuration.

- A binary in /nix/store is not proof that it is
  managed by DotCode.

- Do not treat a user-managed Home Manager package
  as a DotCode installation.

- Check the authoritative configuration before
  modifying declaratively managed resources.
```

➡️ **Đề xuất: Chỉ bổ sung kiến thức đặc thù của DotCode và những convention của môi trường hiện tại.**

Không xây dựng một bộ tài liệu NixOS tổng quát cho AI. Agent có thể sử dụng kiến thức có sẵn, tài liệu upstream và công cụ tìm kiếm của nó.

Chúng ta nên dành công sức cho những điều mà agent khó có thể tự biết.

---

❓ **Q34 — Có nên xác định một chiến lược ưu tiên cài đặt phần mềm không?**

Đây là quyết định có ảnh hưởng trực tiếp đến chất lượng câu trả lời và hành vi của Assistant.

Ví dụ người dùng nói:

> Cài giúp tôi ripgrep.

Có rất nhiều phương pháp:

```bash
mise use -g ...
nix profile install ...
nix shell ...
cargo install ...
```

Hoặc thêm package vào NixOS configuration hay Home Manager.

Nếu không có guidance, mỗi model có thể chọn một phương pháp khác nhau.

Mình đề xuất một bộ ưu tiên theo **ý định người dùng**, thay vì một thứ tự package manager cứng nhắc.

| Ý định | Phương pháp ưu tiên |
|---|---|
| Cài CLI lâu dài do DotCode quản lý | mise nếu tương thích, sau đó Nix |
| Cài desktop app do DotCode quản lý | Recipe phù hợp mà Installer hỗ trợ |
| Chạy thử một CLI | Môi trường tạm thời, ví dụ `nix shell` |
| Thêm dependency cho project | Package manager hoặc dev environment của project |
| Cài phần mềm declarative | NixOS configuration hoặc Home Manager |
| Quản lý service | Tôn trọng service manager và nguồn cấu hình hiện tại |
| Phần mềm đã tồn tại | Kiểm tra installation hiện tại trước |
| Người dùng yêu cầu phương pháp cụ thể | Tôn trọng phương pháp đó nếu khả thi và an toàn |

➡️ **Đề xuất: Có.** Xây dựng installation guidance nhất quán, nhưng coi đây là preference chứ không phải thuật toán bắt buộc.

Không phải mọi yêu cầu cài đặt đều cần đi qua DotCode Installer.

---

❓ **Q35 — Khi người dùng chỉ nói “cài giúp tôi X”, DotCode-managed có nên là mặc định không?**

Câu này cần tách riêng khỏi Q34.

Giả sử người dùng không nói rõ:

> Cài giúp tôi GitHub CLI.

Agent có thể:

- Cài thông qua DotCode để phần mềm xuất hiện trong Library và được quản lý.
- Cài trực tiếp bằng mise cá nhân.
- Thêm vào Home Manager.
- Thêm vào NixOS configuration.

Theo hướng native-first, tất cả đều có thể hợp lệ.

Nhưng DotCode vẫn là một sản phẩm quản lý phần mềm. Nếu người dùng yêu cầu cài đặt ngay bên trong DotCode mà kết quả lại là một Unmanaged installation, trải nghiệm có thể khó hiểu.

➡️ **Đề xuất: Có.** Khi người dùng yêu cầu cài phần mềm lâu dài mà không chỉ định phương pháp, ưu tiên DotCode-managed installation nếu:

- Có Recipe phù hợp.
- Không xung đột với installation hiện tại.
- Không trái với cấu hình hoặc preference rõ ràng của người dùng.
- Không làm thay đổi phạm vi công việc ngoài dự kiến.

Nếu không có phương pháp managed phù hợp, agent có thể đề xuất phương pháp khác và giải thích rằng installation đó sẽ nằm ngoài phạm vi quản lý của DotCode.

Không hỏi lại người dùng chỉ vì có nhiều phương pháp tương đương.

---

❓ **Q36 — Có nên cho phép người dùng định nghĩa preference riêng cho DotCode Assistant không?**

Ví dụ một người dùng thích:

```md
- Prefer Home Manager over imperative installation.
- Never modify configuration.nix directly.
- Prefer unstable nixpkgs for development tools.
- Use CUDA builds when available.
- Prefer Podman over Docker.
- Always respond in Vietnamese.
```

Một người khác có thể thích:

```md
- Prefer mise for all supported CLI tools.
- Avoid modifying personal dotfiles.
- Install desktop applications via AppImage.
- Ask before changing login autostart.
```

Chúng ta có nên cho phép họ bổ sung instructions riêng trong DotCode không?

Điều này khác với native personal instructions vì họ có thể muốn các preference này chỉ áp dụng khi sử dụng DotCode.

➡️ **Đề xuất: Có, nhưng tối giản.**

Cung cấp một trường văn bản Markdown trong Settings kiểu:

```text
Assistant
  Additional instructions

  ┌──────────────────────────────────────┐
  │ Prefer mise for CLI installations.   │
  │ Never modify my system flake unless  │
  │ I explicitly request it.             │
  └──────────────────────────────────────┘
```

Không cần xây dựng một giao diện tùy chỉnh với hàng chục checkbox cho từng loại package manager và tình huống khác nhau.

Ưu tiên tái sử dụng native personal instructions trước. Đây là phần có thể triển khai sau nếu thực sự cần.

---

❓ **Q37 — Xử lý xung đột giữa DotCode guidance và instructions của người dùng như thế nào?**

Ví dụ:

**DotCode guidance:**

```md
Prefer mise for compatible CLI installations.
```

**Personal instructions:**

```md
Always manage my development tools through Home Manager.
```

**Yêu cầu hiện tại:**

> Lần này cài bằng nix profile giúp tôi, tôi chỉ đang thử nghiệm.

Chúng ta cần một nguyên tắc rõ ràng để tránh DotCode trở nên cứng nhắc.

➡️ **Đề xuất: DotCode guidance có mức ưu tiên thấp hơn ý định rõ ràng của người dùng.**

Về mặt hành vi mong muốn:

1. Các giới hạn kỹ thuật, bảo mật và quyền thực thi thực sự có hiệu lực.
2. Yêu cầu cụ thể hiện tại của người dùng.
3. Preference cá nhân và convention liên quan của project.
4. Preference mặc định của DotCode.
5. Phán đoán thông thường của agent.

Đây là nguyên tắc để viết guidance, không phải tự xây một instruction hierarchy thay thế cơ chế của model. Các instruction cấp cao và chính sách của native runtime vẫn được tôn trọng.

---

❓ **Q38 — Có nên hướng dẫn agent chủ động làm việc thay vì chỉ đưa ra hướng dẫn cho người dùng?**

Một trải nghiệm phổ biến với chatbot thông thường:

> Bạn hãy mở terminal và chạy `systemctl --user status ...`, sau đó gửi kết quả cho tôi.

Nhưng chúng ta đã có native agent chạy trên chính máy đó.

Trải nghiệm mong muốn hơn:

> Tôi sẽ kiểm tra service và journal để tìm nguyên nhân.

Sau đó agent thực hiện trong phạm vi quyền được cấp.

Hoặc người dùng nói:

> Cài giúp tôi phần mềm này.

Agent nên tự tìm repository, kiểm tra compatibility, kiểm tra installation hiện có và chuẩn bị thao tác cần thiết, thay vì đưa cho người dùng một bài hướng dẫn dài.

➡️ **Đề xuất: Có.** Hướng dẫn agent:

- Chủ động sử dụng công cụ có sẵn.
- Không hỏi những thông tin nó có thể tự kiểm tra.
- Không yêu cầu người dùng copy-paste command nếu có thể tự thực hiện hoặc yêu cầu quyền thực hiện.
- Chỉ hỏi khi có quyết định thực sự thuộc về người dùng.
- Phân biệt giữa yêu cầu giải thích và yêu cầu thực hiện.
- Không tự mở rộng phạm vi thay đổi ngoài ý định ban đầu.

Đây là behavioral guidance, không phải một workflow bắt buộc.

---

❓ **Q39 — Có nên biến kiến thức của DotCode thành thứ có thể sử dụng bên ngoài DotCode không?**

Đây là một cơ hội sản phẩm khá thú vị.

Giả sử người dùng không mở DotCode UI mà chạy:

```bash
claude
```

Hoặc:

```bash
codex
```

Nếu họ chủ động kết nối DotCode MCP server và sử dụng DotCode skills, họ có thể nhận được:

- Kiến thức về cách DotCode quản lý phần mềm.
- Quyền truy vấn inventory.
- Khả năng đọc Service và Component context.
- Khả năng đề xuất Installer Plan.
- Installation guidance.
- Domain-specific skills.

Điều này có nghĩa là DotCode không chỉ là một UI chứa AI Assistant, mà còn có thể trở thành **một bộ năng lực quản lý máy tính dành cho coding agents**.

Thực tế, chúng ta đã có external MCP server, nên hướng này không hoàn toàn mới.

➡️ **Đề xuất: Có về mặt kiến trúc, chưa cần biến nó thành một dự án riêng.**

Thiết kế domain instructions, skills và tools sao cho có thể tái sử dụng bên ngoài DotCode mà không phụ thuộc chặt vào panel.

Không tự động cài đặt vào môi trường cá nhân của người dùng. External integration luôn là opt-in, với cơ chế xác thực và quyền hạn riêng.

---

## Mô hình kiến thức nếu vòng này được thông qua

```text
Native Claude Code / Codex
│
├── Native system instructions
├── Personal instructions
├── Project instructions
├── Personal skills
│
└── DotCode knowledge
    │
    ├── Core instructions
    │   ├── Domain vocabulary
    │   ├── Installation preferences
    │   ├── Ownership conventions
    │   └── Behavioral guidance
    │
    ├── On-demand skills
    │   ├── Software installation
    │   ├── Service management
    │   ├── Migration
    │   └── Other domain knowledge
    │
    └── Optional user preferences
```

## Tiến độ grilling

| Vòng | Chủ đề | Trạng thái |
|---|---|---|
| 1 | Product philosophy | Đã chốt |
| 2 | Native runtime & permissions | Đã chốt |
| 3 | Context & Attach | Đã chốt |
| **4** | **Instructions & domain knowledge** | **Đang thảo luận** |
| 5 | Tools, Installer & ownership | Chưa bàn |
| 6 | Conversation UI & Session | Chưa bàn |
| 7 | Roadmap và xử lý implementation hiện tại | Chưa bàn |

Trong vòng này, mình đặc biệt quan tâm đến **Q32, Q35 và Q39**. Ba câu này sẽ quyết định DotCode chỉ là một ứng dụng sử dụng AI hay còn là một bộ công cụ và kiến thức mà các AI agent khác cũng có thể sử dụng.

---

## Người dùng

đồng ý hết

---

## Assistant

Đã chốt toàn bộ vòng 4 (Q29–Q39).

Đặc biệt, chúng ta đã thống nhất một hướng khá thú vị: **DotCode có thể cung cấp năng lực quản lý phần mềm cho AI agent ngay cả khi người dùng không sử dụng giao diện DotCode**, thông qua MCP, skills và instructions.

Điều này mở ra khả năng tái sử dụng rất lớn mà không cần xây dựng thêm một agent riêng.

# Vòng 5 — Tools, Installer & Ownership

Đây là vòng quyết định ranh giới giữa AI và phần mềm truyền thống.

Chúng ta đã thống nhất rằng agent có khả năng tự giải quyết vấn đề. Nhưng một câu hỏi vẫn còn tồn tại:

**Nếu Claude Code và Codex có thể tự chạy command, đọc file, cài phần mềm và sửa service, vậy tại sao DotCode cần có tools riêng?**

Theo mình, câu trả lời nằm ở những năng lực mà native agent không thể tự thực hiện một cách đáng tin cậy nếu thiếu kiến thức nội bộ của DotCode.

---

❓ **Q40 — Nguyên tắc phát triển DotCode tools**

Chúng ta có đồng ý rằng chỉ nên xây dựng một tool riêng khi nó mang lại năng lực mà native agent chưa có, hoặc khó thực hiện chính xác bằng native tools không?

Ví dụ:

| Tool | Có cần DotCode tự xây? |
|---|---|
| Đọc file thông thường | Không |
| Chạy shell command | Không |
| Tìm kiếm trong filesystem | Không |
| Đọc tài liệu trên Internet | Không |
| Liệt kê Library Cards | Có |
| Truy vấn Receipt | Có |
| Xác định ownership | Có |
| Truy vấn quan hệ Component–Service | Có |
| Chuẩn bị managed installation | Có |
| Thực hiện managed update | Có |
| Kiểm tra tính nhất quán của Activation | Có |

➡️ **Đề xuất: Có.** Không bọc lại mọi CLI command dưới dạng MCP tool.

DotCode tools là nơi cung cấp domain capabilities, không phải một bản sao của Bash, filesystem hay hệ điều hành.

---

❓ **Q41 — Có nên để AI và giao diện sử dụng chung một business logic?**

Giả sử người dùng muốn update một CLI.

Họ có thể:

- Bấm Update trên Library.
- Yêu cầu Assistant update.
- Sử dụng Claude Code bên ngoài thông qua DotCode MCP.

Ba con đường này có nên đi vào cùng một implementation bên dưới không?

```text
DotCode UI ───────────┐
                      │
Built-in Assistant ───┼── Installer
                      │
External MCP ─────────┘
```

Cách xác thực và yêu cầu phê duyệt có thể khác nhau, nhưng việc kiểm tra, cập nhật, lưu Receipt và xử lý lỗi phải giống nhau.

➡️ **Đề xuất: Có.** Một business logic duy nhất.

Không có AI Installer riêng, không có phiên bản đơn giản hóa dành cho agent và không có hai implementation khác nhau cho cùng một thao tác.

Đây cũng là cơ hội để tận dụng phần lớn Installer hiện tại.

---

❓ **Q42 — AI có nên được tiếp cận đầy đủ các capability mà DotCode UI hỗ trợ không?**

Hiện tại những operation mà agent có thể sử dụng không hoàn toàn tương ứng với những gì Installer và UI có thể thực hiện.

Theo định hướng mới, nếu người dùng có thể thực hiện một thao tác bằng giao diện thì Assistant có nên có khả năng đề xuất hoặc thực hiện thao tác tương ứng không?

Ví dụ:

- Add to Library.
- Install.
- Update.
- Rollback.
- Enable / Disable.
- Uninstall.
- Create Service.
- Start / Stop / Restart Service.
- Thay đổi autostart.
- Thay đổi Service configuration.
- Register / Unregister.
- Kiểm tra installation.

Không có nghĩa là mọi thao tác đều được phép thực hiện mà không có sự đồng ý của người dùng.

➡️ **Đề xuất: Có.** Hướng tới capability parity giữa Assistant và UI đối với các nghiệp vụ quản lý phần mềm.

Không nhất thiết phải triển khai toàn bộ ngay. Nhưng khi xây dựng một domain capability mới, nên cân nhắc khả năng sử dụng từ cả UI và AI.

Các thao tác như xem credentials, thay đổi security settings hoặc cấp thêm quyền cho chính agent không mặc nhiên thuộc phạm vi này.

---

❓ **Q43 — Có nên giữ khái niệm Plan của DotCode không?**

Đây là điểm cần phân biệt với quyết định bỏ workflow cứng nhắc ở vòng 1.

Hiện nay chúng ta có khái niệm:

> Plan là một thay đổi đã được DotCode chuẩn bị và đang chờ người dùng phê duyệt.

Ví dụ khi cài một CLI:

```text
Install GitHub CLI

Source       cli/cli
Backend      mise
Version      2.x.x
Activation   ~/.local/bin/gh

[Approve] [Reject]
```

Khái niệm này khác với việc agent tự lên kế hoạch giải quyết vấn đề.

- **Agent plan:** cách agent dự định giải quyết yêu cầu.
- **Installer Plan:** một transaction cụ thể mà DotCode đã chuẩn bị.

Nếu loại bỏ Installer Plan hoàn toàn, chúng ta có thể phải để agent tự thực hiện và tự cập nhật database, Receipt, Activation... Điều đó không phù hợp với những quyết định về ownership trước đó.

➡️ **Đề xuất: Giữ Installer Plan.**

Nhưng giới hạn vai trò của nó:

- Chỉ dùng cho các operation thuộc DotCode.
- Không biến mọi native command thành Installer Plan.
- Không yêu cầu agent tạo Plan trước khi điều tra.
- Không bắt mọi cuộc hội thoại phải có Plan.
- Không dùng Installer Plan để điều khiển toàn bộ quá trình giải quyết vấn đề.

Về bản chất, đây là một cơ chế chuẩn bị và xác nhận transaction, không phải workflow AI.

---

❓ **Q44 — Có nên luôn yêu cầu người dùng phê duyệt Installer Plan không?**

Đây là một câu hỏi khá quan trọng khi kết hợp native permissions với DotCode.

Ví dụ người dùng nói:

> Cài giúp tôi GitHub CLI.

Agent tìm thấy Recipe thích hợp và gọi DotCode tool.

Có ba lựa chọn:

**A. Luôn yêu cầu xác nhận**

```text
User: Cài giúp tôi GitHub CLI.

Assistant: Đã tìm thấy bản cài phù hợp.

  Install GitHub CLI
  Backend: mise

  [Approve] [Reject]
```

**B. Cho phép tự thực hiện dựa trên native permission mode**

Nếu agent đang ở chế độ cho phép tự thực hiện, DotCode cũng tự động áp dụng Plan.

**C. Cho phép người dùng cấu hình quyền riêng cho DotCode operations**

Ví dụ tự động cho phép Start Service nhưng luôn xác nhận Uninstall.

➡️ **Đề xuất: A trong phiên bản đầu tiên.**

Lý do là chúng ta đã có cơ chế Plan approval, và cũng đã thống nhất ở Q16 rằng native permission không mặc nhiên cấp quyền phê duyệt Installer Plan.

Chưa cần xây thêm authorization policy engine.

Sau này nếu thực tế cho thấy có quá nhiều thao tác xác nhận, chúng ta có thể cân nhắc C cho những operation cụ thể.

---

❓ **Q45 — Approval nên xảy ra ngay trong native agent loop không?**

Đây là một thay đổi lớn so với cách implementation hiện tại xử lý một số Installer Plan.

Hiện tại có trường hợp:

```text
1. Agent đề xuất Plan.
2. Agent kết thúc lượt trả lời.
3. Người dùng duyệt Plan.
4. DotCode thực hiện Plan.
5. DotCode tạo một tin nhắn thay người dùng.
6. Bắt đầu một lượt mới để agent tiếp tục.
```

Trong `frontend/src/main.tsx`, hàm `reportPlan` đang tạo những tin nhắn kiểu:

```text
The user approved this DotCode Plan.
Continue from here...
```

Theo hướng native-first, trải nghiệm tự nhiên hơn sẽ là:

```text
1. Agent gọi Installer tool.
2. Tool chờ người dùng xác nhận.
3. UI hiển thị approval.
4. Người dùng xác nhận.
5. Installer thực hiện.
6. Tool trả kết quả về cho agent.
7. Agent tiếp tục công việc trong cùng agent loop.
```

Tương tự như khi Claude Code chờ người dùng cho phép chạy một Bash command.

➡️ **Đề xuất: Có.** Installer approval nên là một phần tự nhiên của tool invocation.

Không tạo tin nhắn giả từ người dùng, không kết thúc agent turn chỉ để chờ approval, không yêu cầu agent bắt đầu lại quá trình suy luận từ một bản tóm tắt.

External MCP vẫn có thể giữ cơ chế Plan ID và review link bất đồng bộ hiện tại để bảo đảm tương thích.

Cần kiểm chứng khả năng chờ, timeout, cancellation và reconnect của từng runtime trước khi triển khai.

---

❓ **Q46 — Khi người dùng từ chối một thao tác thì agent nên làm gì?**

Ví dụ:

```text
User: Cài giúp tôi Node.js.

Assistant:
  Install Node.js using mise

  [Approve] [Reject]
```

Người dùng chọn Reject.

Có thể vì họ:

- Không muốn sử dụng mise.
- Muốn version khác.
- Không muốn cài nữa.
- Muốn sử dụng Home Manager.
- Chỉ muốn agent giải thích thêm.

DotCode có nên tự quyết định rằng nhiệm vụ đã thất bại và chuyển sang `Unresolved` không?

➡️ **Đề xuất: Không.** Trả rejection về cho agent như một tool result.

Ví dụ:

```json
{
  "status": "rejected",
  "applied": false,
  "reason": "I prefer Home Manager."
}
```

Agent tự quyết định nên hỏi thêm, giải thích hoặc đề xuất phương án phù hợp.

Đồng thời:

- Cho phép người dùng nhập lý do khi reject, nhưng không bắt buộc.
- Không tự động thử lại cùng một thao tác.
- Không chuyển sang shell để thực hiện chính thay đổi vừa bị từ chối.
- Không cho rằng từ chối một hành động đồng nghĩa với hủy toàn bộ nhiệm vụ.

Trong Native mode, quy tắc không tìm đường vòng còn phụ thuộc vào hành vi agent và cơ chế permission của runtime; DotCode chỉ có thể bảo đảm Plan đã bị từ chối không được thực thi thông qua Installer.

---

❓ **Q47 — Có nên xây dựng các operation tổng quát thay vì repair riêng cho từng phần mềm?**

Ở Q7 chúng ta đã thống nhất không viết kịch bản sửa lỗi riêng cho mọi loại sự cố.

Bây giờ cần cụ thể hóa điều đó ở API.

Ví dụ hiện tại có một operation chuyên biệt để sửa 9router bằng cách thêm `--tray`.

Thay vì tiếp tục phát triển:

```text
repair-9router
repair-llama-server
repair-ollama
repair-...
```

Chúng ta có thể cung cấp khả năng tổng quát:

```text
update-service
```

Ví dụ payload minh họa:

```json
{
  "componentId": "service-123",
  "args": ["--tray", "--port", "20128"]
}
```

Installer chịu trách nhiệm:

- Kiểm tra service thuộc quyền quản lý nào.
- Validate arguments.
- Chuẩn bị thay đổi.
- Hiển thị diff.
- Bảo toàn các cấu hình không liên quan.
- Đồng bộ Receipt.
- Thực hiện thay đổi sau khi được duyệt.

Agent chịu trách nhiệm tìm ra lý do cần thêm `--tray`.

➡️ **Đề xuất: Có.** Ưu tiên operation theo domain thay vì theo tên phần mềm hoặc triệu chứng.

Những repair operation hiện tại chỉ nên được giữ nếu chúng có giá trị độc lập như một tính năng Installer, hoặc phục vụ tương thích trong quá trình chuyển đổi.

---

❓ **Q48 — Nếu DotCode chưa hỗ trợ một thao tác managed thì agent nên làm gì?**

Đây là một tình huống rất thực tế.

Giả sử agent cần sửa một tham số trong systemd unit do DotCode tạo, nhưng Installer chưa có operation `update-service`.

Agent hoàn toàn có thể dùng native tools để sửa trực tiếp unit file.

Tuy nhiên, việc sửa trực tiếp khiến Receipt và trạng thái thực tế không còn khớp nhau.

Có ba hướng:

**A. Không cho phép thực hiện**

Đợi DotCode hỗ trợ operation đó.

**B. Agent tự sửa trực tiếp**

Ưu tiên giải quyết vấn đề trước, chấp nhận trạng thái không đồng bộ.

**C. Giải thích giới hạn và cho người dùng lựa chọn**

Agent thông báo rằng thao tác chưa được DotCode hỗ trợ, đưa ra phương án bên ngoài và giải thích ảnh hưởng đến management.

➡️ **Đề xuất: C.**

Ví dụ:

> DotCode hiện chưa hỗ trợ thay đổi tham số này. Có thể sửa trực tiếp systemd unit, nhưng DotCode sẽ phát hiện cấu hình khác với Receipt và có thể không thực hiện được một số thao tác quản lý sau đó.

Nếu người dùng muốn tiếp tục, agent có thể thực hiện bằng native tools theo quyền được cấp.

Không nên biến việc DotCode chưa hỗ trợ một operation thành lý do khiến agent mất khả năng giải quyết vấn đề. Nhưng cũng không nên âm thầm làm hỏng trạng thái quản lý.

---

❓ **Q49 — DotCode nên xử lý configuration drift như thế nào?**

Configuration drift là khi trạng thái thực tế không còn giống trạng thái mà DotCode đã ghi nhận.

Ví dụ:

```text
Receipt:
  ExecStart = 9router --port 20128

Actual systemd unit:
  ExecStart = 9router --tray --port 20128
```

Điều này có thể xảy ra khi:

- Người dùng sửa bằng tay.
- Claude Code sửa trong terminal.
- Assistant sửa bằng native tool.
- Một công cụ quản lý khác thay đổi cấu hình.
- Người dùng restore backup.

Chúng ta có nên coi đây là một trạng thái bình thường mà DotCode cần hỗ trợ không?

➡️ **Đề xuất: Có.** Thay vì coi mọi sự khác biệt là dữ liệu bị hỏng, DotCode nên nhận biết và phân biệt:

- **Managed:** trạng thái khớp với những gì DotCode quản lý.
- **Modified externally:** tài nguyên đã bị thay đổi bên ngoài.
- **Missing:** tài nguyên được ghi nhận nhưng không còn tồn tại.
- **Unmanaged:** tài nguyên không thuộc quyền quản lý của DotCode.
- **Unknown:** chưa đủ bằng chứng để xác định.

Không tự động ghi đè những thay đổi bên ngoài. Chỉ chặn những operation không còn đủ điều kiện an toàn.

Đây là khả năng có ích cho cả UI lẫn Assistant, không phải một tính năng AI riêng.

---

❓ **Q50 — Có nên hỗ trợ reconcile những thay đổi bên ngoài không?**

Tiếp tục ví dụ trên. Agent đã sửa service thành công bằng cách thêm `--tray`. Service hoạt động bình thường, nhưng Receipt vẫn lưu cấu hình cũ.

Chúng ta có thể cung cấp một số lựa chọn:

```text
9router.service

Configuration modified externally.

[Review changes]
[Keep current configuration]
[Restore managed configuration]
[Stop managing]
```

Trong đó:

- **Keep current configuration:** cập nhật dữ liệu quản lý để phản ánh trạng thái thực tế, nếu trạng thái đó được Installer hỗ trợ và có thể xác thực.
- **Restore managed configuration:** khôi phục cấu hình mà DotCode đã ghi nhận.
- **Stop managing:** ngừng quản lý, không mặc nhiên xóa phần mềm hay dữ liệu.

➡️ **Đề xuất: Có về mặt mô hình, nhưng không yêu cầu triển khai toàn bộ ngay.**

Ưu tiên trước mắt:

1. Phát hiện sự khác biệt.
2. Giải thích sự khác biệt.
3. Không ghi đè ngoài ý muốn.
4. Cung cấp khả năng reconcile cho những loại tài nguyên có thể xác thực đáng tin cậy.

Không tự động cập nhật Receipt để hợp thức hóa bất kỳ thay đổi nào mà agent thực hiện.

---

❓ **Q51 — Assistant có được làm việc trực tiếp với Unmanaged installation không?**

Giả sử người dùng đã cài `ollama` bằng một phương pháp bên ngoài DotCode.

Sau đó họ attach installation đó và nói:

> Sửa giúp tôi, nó không chạy được.

Chúng ta có nên bắt buộc họ migration hoặc adopt vào DotCode trước khi agent có thể sửa không?

➡️ **Đề xuất: Không.**

Assistant có thể sử dụng native tools để:

- Kiểm tra installation.
- Đọc cấu hình.
- Điều tra lỗi.
- Sửa theo phương pháp tương ứng.
- Kiểm tra kết quả.

Sau khi hoàn thành, installation vẫn là Unmanaged.

Chỉ thực hiện adoption hoặc migration khi người dùng thực sự muốn DotCode quản lý nó, thông qua operation riêng có điều kiện rõ ràng.

Đây là một trong những giá trị lớn của general-purpose Assistant: **người dùng không cần đưa toàn bộ máy vào DotCode mới có thể sử dụng AI để quản lý máy.**

---

❓ **Q52 — Có nên cho phép agent tạo Recipe mới khi DotCode chưa biết cách cài một phần mềm không?**

Ví dụ người dùng đưa một GitHub repository hoàn toàn mới:

> Cài giúp tôi phần mềm này.

Detector không tìm được Recipe phù hợp.

Agent đọc README, GitHub Releases và nhận ra đây là một CLI có thể cài bằng mise hoặc một AppImage có thể tích hợp vào desktop.

Có ba hướng:

**A. Chỉ sử dụng Recipe mà Detector đã phát hiện.**

Nếu không có thì agent đề xuất cài bên ngoài DotCode.

**B. Agent tự tạo Recipe tùy ý, bao gồm các shell script cài đặt.**

Linh hoạt nhưng khó bảo đảm update, rollback và uninstall sau này.

**C. Agent có thể đề xuất Recipe mới dựa trên các backend và schema mà Installer đã hỗ trợ.**

Installer vẫn xác thực nguồn, artifact, compatibility, đường dẫn và những điều kiện cần thiết trước khi chấp nhận.

➡️ **Đề xuất: C về hướng phát triển lâu dài.**

Agent có thể giúp DotCode hiểu cách cài một phần mềm mới mà không cần chúng ta viết integration riêng cho repository đó.

Tuy nhiên, không cho phép agent tự tạo một shell script tùy ý rồi coi đó là managed Recipe hợp lệ.

Khả năng này cần được đánh giá riêng với ADR 0003 về Detector-first và AI fallback. Chưa nên đưa vào phạm vi bắt buộc của đợt redesign Assistant đầu tiên.

---

❓ **Q53 — Kết quả của DotCode tools nên phục vụ agent hay phục vụ giao diện?**

Ví dụ một operation cài đặt hoàn thành.

Nếu tool chỉ trả về:

```text
Installation successful.
```

Agent sẽ không biết binary nằm ở đâu, version nào đã được cài hoặc có cần cập nhật PATH không.

Thay vào đó, tool có thể trả về dữ liệu có cấu trúc:

```json
{
  "status": "applied",
  "component": {
    "id": "cli-123",
    "name": "gh",
    "version": "2.x.x",
    "backend": "mise",
    "managed": true
  },
  "activation": {
    "path": "~/.local/bin/gh",
    "onPath": true
  },
  "warnings": []
}
```

Agent có thể dùng kết quả này để quyết định bước tiếp theo.

Giao diện cũng có thể hiển thị một installation card đẹp hơn mà không cần parse câu trả lời của model.

➡️ **Đề xuất: Trả về structured result làm nguồn dữ liệu chính.**

- Agent nhận đủ thông tin để tiếp tục công việc.
- UI render những phần có giá trị với người dùng.
- Agent tự diễn đạt kết quả bằng ngôn ngữ tự nhiên.
- Không parse văn bản tự do do model sinh ra để xác định trạng thái hệ thống.
- Không báo `verified` chỉ vì operation đã `applied`.

Áp dụng tương tự cho failure, cancellation, rejection và conflict.

---

# Cây trách nhiệm sau vòng này

Nếu các đề xuất trên được thông qua, kiến trúc sẽ có sự phân chia khá rõ ràng:

```text
                    User
                      │
              Native AI Agent
                      │
         ┌────────────┴────────────┐
         │                         │
     Native tools             DotCode tools
         │                         │
     Shell                    Domain queries
     Filesystem               Inventory
     Web search               Relationships
     Personal MCP             Installer Plans
     Personal skills               │
         │                     Installer
         │                         │
         │                     Validation
         │                     Approval
         │                     Execution
         │                     Receipt
         │                         │
         └────────────┬────────────┘
                      │
                 User's machine
```

Agent có thể sử dụng cả hai nhóm công cụ trong cùng một nhiệm vụ. Không cần người dùng lựa chọn trước rằng đây là một nhiệm vụ DotCode hay một nhiệm vụ native.

## Tiến độ grilling

| Vòng | Chủ đề | Trạng thái |
|---|---|---|
| 1 | Product philosophy | Đã chốt |
| 2 | Native runtime & permissions | Đã chốt |
| 3 | Context & Attach | Đã chốt |
| 4 | Instructions & domain knowledge | Đã chốt |
| **5** | **Tools, Installer & ownership** | **Đang thảo luận** |
| 6 | Conversation UI & Session | Chưa bàn |
| 7 | Roadmap và xử lý implementation hiện tại | Chưa bàn |

Ba quyết định mình đánh giá quan trọng nhất trong vòng này là **Q43 (giữ Installer Plan), Q45 (approval trong cùng agent loop) và Q48 (xử lý giới hạn của Installer)**.

Chúng quyết định liệu chúng ta có thể giữ được những giá trị đã xây dựng trong DotCode mà vẫn mang lại trải nghiệm tự nhiên như khi sử dụng Claude Code và Codex trực tiếp.

---

## Người dùng

đồng ýt hết

---

## Assistant

Đã chốt toàn bộ vòng 5 (Q40–Q53).

Có một điểm rất đáng chú ý: chúng ta không cần loại bỏ phần lớn kiến trúc Installer đã xây dựng. Chúng ta chỉ cần **thay đổi cách AI tương tác với Installer**.

- Installer vẫn là một domain engine độc lập.
- AI sử dụng Installer như một nhóm công cụ.
- Approval diễn ra tự nhiên trong agent loop.
- Agent không bị giới hạn bởi những capability mà Installer hiện có.
- DotCode chấp nhận và nhận biết những thay đổi bên ngoài.

# Vòng 6 — Conversation UI & Session

Đây là lúc chúng ta xem xét lại trải nghiệm sử dụng Assistant dưới góc nhìn của người dùng.

Với định hướng mới, mình muốn đặt một câu hỏi xuyên suốt vòng này:

> Nếu một người đang sử dụng Claude Code hoặc Codex hằng ngày chuyển sang sử dụng Assistant trong DotCode, có những điều gì khiến họ cảm thấy bị hạn chế?

Chúng ta nên loại bỏ những hạn chế đó khi khả thi, đồng thời tận dụng những lợi thế mà giao diện đồ họa mang lại.

---

❓ **Q54 — Có tiếp tục sử dụng thiết kế Assistant panel hiện tại không?**

Chúng ta đã có prototype và implementation của docked Assistant panel trong #112.

Thiết kế này có ưu điểm:

- Làm việc với AI mà vẫn nhìn thấy Library hoặc Services.
- Có thể attach đối tượng trực tiếp từ giao diện.
- Không mất ngữ cảnh khi chuyển đổi giữa AI và thao tác thủ công.
- Có thể đóng panel mà không dừng agent.

Theo hướng mới, chúng ta có ba lựa chọn:

**A. Giữ docked panel làm giao diện duy nhất.**

**B. Chuyển Assistant thành một workspace toàn màn hình riêng biệt.**

**C. Giữ docked panel nhưng cho phép mở rộng thành workspace lớn hơn khi cần.**

➡️ **Đề xuất: C.**

Docked panel là trải nghiệm mặc định và là lợi thế đặc thù của DotCode. Nhưng khi người dùng thực hiện một nhiệm vụ phức tạp, đọc diff lớn hoặc làm việc với nhiều file, họ có thể cần nhiều không gian hơn.

Không cần xây hai giao diện độc lập. Cùng một conversation, cùng một Session, khác kích thước hiển thị.

---

❓ **Q55 — Có nên bỏ hệ thống trạng thái thiên về sửa lỗi hiện tại không?**

Hiện nay chúng ta đang hướng tới những trạng thái như:

```text
Investigating
Approval needed
Applying
Verifying
Verified
Unresolved
Stopped
```

Những trạng thái này phù hợp khi thực hiện repair, nhưng không phù hợp với một general-purpose agent.

Ví dụ:

> Giải thích sự khác nhau giữa Nix và mise.

Sau khi agent trả lời xong, hiển thị `Unresolved` là không hợp lý. Hiển thị `Verified` cũng không cần thiết.

➡️ **Đề xuất: Thay bằng trạng thái phản ánh agent lifecycle, không phản ánh mục tiêu nghiệp vụ.**

| Trạng thái | Ý nghĩa |
|---|---|
| Ready | Sẵn sàng nhận yêu cầu |
| Working | Agent đang làm việc |
| Input needed | Agent cần người dùng trả lời |
| Approval needed | Có thao tác cần xác nhận |
| Completed | Agent đã hoàn thành lượt trả lời |
| Stopped | Người dùng đã dừng |
| Failed | Runtime hoặc lượt thực thi gặp lỗi |
| Disconnected | Mất kết nối với Session |

Các hoạt động cụ thể được hiển thị riêng:

```text
Working · Reading service logs
Working · Searching GitHub
Working · Editing configuration.nix
Working · Running tests
```

`Completed` chỉ có nghĩa là agent đã hoàn thành lượt làm việc, không mặc nhiên khẳng định vấn đề đã được giải quyết.

Kết quả nghiệp vụ thuộc về câu trả lời của agent và kết quả tools.

---

❓ **Q56 — Conversation có nên hiển thị quá trình làm việc giống native coding agent không?**

Thay vì một chatbot chỉ gồm các đoạn văn bản, chúng ta có thể hiển thị hoạt động thực tế của agent.

Ví dụ:

```text
You
Sao service 9router không chạy được?

Assistant
Để tôi kiểm tra trạng thái service và journal.

  ✓ Read service status
  ✓ Read 42 lines from journal
  ✓ Read systemd unit
  ✓ Search upstream documentation

9router đang cố mở interactive terminal trong
môi trường systemd.

  ◉ Update service configuration
    + --tray

    [Approve] [Reject]

  ✓ Updated service
  ✓ Restarted service
  ✓ Checked HTTP endpoint

Service đã hoạt động trở lại tại localhost:20128.
```

Các hoạt động có thể mở rộng để xem chi tiết.

➡️ **Đề xuất: Có.** Hiển thị các observable events mà runtime cung cấp:

- Text streaming.
- Tool invocation.
- Commands.
- File reads và searches.
- File edits và diffs.
- Tool results.
- Errors và retries.
- Subagent activity nếu runtime hỗ trợ.
- Approval requests.

Không hiển thị private reasoning, không giả lập quá trình suy nghĩ, không tự tạo các bước mà agent chưa thực hiện.

---

❓ **Q57 — Mức độ chi tiết mặc định của activity**

Một agent có thể gọi hàng chục đến hàng trăm tools trong một nhiệm vụ.

Nếu hiển thị tất cả, conversation sẽ rất dài. Nếu ẩn quá nhiều, người dùng lại không biết agent đang làm gì.

Có ba hướng:

**A. Terminal-like**

Hiển thị gần như mọi event, command và output.

**B. Chatbot-like**

Chỉ hiển thị câu trả lời và những approval bắt buộc.

**C. Coding-agent-like**

Hiển thị hoạt động có ý nghĩa dưới dạng ngắn gọn, tự nhóm các thao tác liên quan và cho phép mở rộng.

Ví dụ:

```text
  ✓ Explored 8 files, 3 searches                 ›
  ✓ Checked 2 services                          ›
  ✓ Ran systemctl --user status 9router         ›
  ✓ Edited 2 files                         +12 −4
  ✓ Ran 14 tests                                ›
```

➡️ **Đề xuất: C.**

Ưu tiên khả năng đọc conversation, nhưng vẫn giữ khả năng kiểm tra bằng chứng.

Các lỗi, thao tác thay đổi hệ thống và yêu cầu approval không nên bị ẩn trong một nhóm activity khó tìm.

---

❓ **Q58 — Có nên hỗ trợ người dùng can thiệp khi agent đang làm việc không?**

Đây là một phần rất quan trọng của trải nghiệm native.

Ví dụ agent đang tìm cách cài Node.js bằng mise. Người dùng nhận ra mình muốn dùng Home Manager và gửi:

> Khoan, dùng Home Manager nhé.

Chúng ta không muốn người dùng phải đợi agent làm xong rồi mới được nói.

Có ba hành vi khác nhau:

- **Steer:** gửi hướng dẫn bổ sung vào lượt đang chạy.
- **Queue:** xếp tin nhắn để agent xử lý sau lượt hiện tại.
- **Interrupt:** dừng lượt đang chạy và cho phép thay đổi hướng.

➡️ **Đề xuất: Hỗ trợ cả ba khi native runtime cho phép.**

Ưu tiên Steer nếu runtime có khả năng thực hiện đúng nghĩa. Nếu chỉ hỗ trợ Queue thì phải thể hiện rõ tin nhắn đang chờ.

Đặc biệt, không được làm người dùng tưởng rằng agent đã nhận được chỉ dẫn mới trong khi nó vẫn đang tiếp tục thực hiện chỉ dẫn cũ.

Claude follow-up queue mà chúng ta vừa làm ở #115 có thể giữ lại như một phần của capability này.

---

❓ **Q59 — Agent có được chủ động đặt câu hỏi bằng giao diện tương tác không?**

Ví dụ agent phát hiện ba installation của Node.js:

```text
Bạn muốn nâng cấp bản Node.js nào?

○ Node.js 22 — mise
  Managed by DotCode

○ Node.js 20 — Home Manager
  Managed externally

○ Node.js 18 — System PATH
  Ownership unknown

[Continue]
```

Hoặc:

```text
Bạn muốn sử dụng GPU nào?

○ NVIDIA RTX 4090
○ AMD Radeon
○ CPU only
```

Nếu runtime hỗ trợ structured questions, chúng ta có thể render thành các lựa chọn tương tác thay vì bắt người dùng gõ lại.

➡️ **Đề xuất: Có.**

- Sử dụng structured input request từ native agent khi có.
- Cho phép người dùng nhập câu trả lời khác.
- Giữ khả năng trả lời bằng văn bản bình thường.
- Không tự động tạo form cho mọi câu hỏi.
- Không parse văn bản tự do để đoán agent đang yêu cầu lựa chọn gì.

Đặc biệt, phân biệt rõ **trả lời câu hỏi** và **phê duyệt một thao tác**. Chọn một installation không đồng nghĩa với việc đồng ý uninstall nó.

---

❓ **Q60 — Có nên hỗ trợ những native capability nâng cao không?**

Ví dụ:

- Plan mode của coding agent.
- Slash commands.
- Gọi skills.
- Subagents.
- Background tasks.
- Context compaction.
- Session resume.
- Model switching.
- Token usage.
- Context window usage.

Người dùng quen CLI có thể muốn nhập:

```text
/compact
```

Hoặc:

```text
/plan
```

Hoặc gọi một skill cá nhân.

Tuy nhiên, mỗi agent có tập capability khác nhau, và SDK/app-server không nhất thiết cung cấp toàn bộ tính năng của CLI.

➡️ **Đề xuất: Có, theo nguyên tắc capability-driven.**

DotCode hiển thị những gì runtime thực sự hỗ trợ, không tự xây bản mô phỏng các tính năng native.

Nếu Claude Code hỗ trợ một capability mà Codex không hỗ trợ, không cần loại bỏ capability đó chỉ để đồng nhất giao diện.

Đặc biệt, **native Plan mode hoàn toàn khác với Installer Plan** đã chốt ở vòng 5.

---

❓ **Q61 — Session có nên tương ứng trực tiếp với native agent session không?**

Đây là quyết định kiến trúc quan trọng.

Hiện tại integration có những đặc điểm như:

- Codex sử dụng ephemeral thread.
- Claude sử dụng `persistSession: false`.
- Một phần lịch sử được DotCode lưu và đưa lại vào prompt.

Cách này có thể gây mất những thông tin mà agent đã tích lũy trong quá trình làm việc.

Ví dụ agent đã:

- Đọc 15 file.
- Nghiên cứu một repository.
- Gọi nhiều tools.
- Thử một số giải pháp.
- Compact context.

Nếu người dùng gửi tin nhắn tiếp theo, họ kỳ vọng vẫn đang nói chuyện với chính agent đó, với những kiến thức agent vừa thu thập.

➡️ **Đề xuất: Có. Một DotCode Session nên liên kết với một native conversation có thể tiếp tục được, khi runtime hỗ trợ.**

```text
DotCode Session
├── Agent identity
├── Native session/thread ID
├── Working directory
├── Connection profile
├── Attachment references
└── Presentation metadata
```

Native runtime chịu trách nhiệm chính về conversation continuity.

DotCode không nên liên tục tạo Session mới rồi dựng lại lịch sử bằng một vài tin nhắn trước đó.

Nếu không thể resume thật, phải thông báo rõ thay vì giả lập khả năng resume.

---

❓ **Q62 — Có nên cho phép resume Session từ terminal và ngược lại không?**

Đây là một khả năng khá hấp dẫn nếu chúng ta thực sự hướng đến native experience.

Ví dụ:

1. Người dùng bắt đầu công việc trong DotCode Assistant.
2. Agent đã tìm hiểu một vấn đề phức tạp.
3. Người dùng muốn tiếp tục làm việc trong terminal bằng Claude Code.
4. Họ resume chính conversation đó.

Hoặc ngược lại, người dùng đã làm việc trong terminal trước và muốn mở conversation đó trong DotCode để tận dụng Attach.

➡️ **Đề xuất: Có về định hướng, chưa coi là yêu cầu bắt buộc của phiên bản đầu tiên.**

Chỉ hỗ trợ khi native runtime có cơ chế chính thức và chúng ta xác minh được:

- Session format tương thích.
- Đúng working directory và identity.
- Không có hai agent cùng ghi vào một conversation.
- Không vô tình kế thừa quyền hoặc credentials.
- Người dùng chủ động lựa chọn Session muốn mở.

Không tự đọc hay import toàn bộ lịch sử Claude Code/Codex trên máy vào DotCode.

---

❓ **Q63 — Có nên hỗ trợ nhiều Session chạy song song không?**

Ví dụ:

```text
Assistant
├── Fix 9router service          Working
├── Evaluate llama.cpp          Approval needed
├── Configure Neovim            Working
└── Compare package managers    Completed
```

Người dùng có thể chuyển đổi giữa các conversation mà không làm agent khác dừng lại.

Đây cũng là một phần của #117 và #118 hiện tại.

➡️ **Đề xuất: Có.** Mỗi Session độc lập về:

- Agent.
- Native conversation.
- Working directory.
- Model và cấu hình liên quan.
- Attachments.
- Activity.
- Pending approvals.
- Cancellation.

Tuy nhiên, không cần xây dựng multi-agent orchestration hay một hệ thống phân công nhiệm vụ giữa các Session.

Đây chỉ là nhiều conversation độc lập mà người dùng có thể sử dụng đồng thời.

---

❓ **Q64 — Khi nhiều Session cùng sửa một tài nguyên thì DotCode có cần điều phối không?**

Ví dụ:

```text
Session A: Update llama.cpp
Session B: Uninstall llama.cpp
```

Hoặc:

```text
Session A: Sửa configuration.nix
Session B: Sửa cùng file configuration.nix
```

Theo roadmap cũ, #117 hướng đến conflict coordination.

Nhưng sau khi chốt native-first, chúng ta cần xem xét phạm vi trách nhiệm của DotCode.

➡️ **Đề xuất: Chỉ bắt buộc điều phối những operation mà DotCode quản lý.**

| Tình huống | Trách nhiệm |
|---|---|
| Hai Installer Plan thay đổi cùng Component | Installer kiểm soát |
| Update CLI khi Service phụ thuộc đang hoạt động | Installer kiểm tra dependency |
| Hai Session đọc cùng tài nguyên | Cho phép |
| Hai native agent chỉnh cùng file | Native tools và người dùng xử lý |
| Native agent sửa file mà Installer sắp thay đổi | Installer kiểm tra lại trạng thái trước khi áp dụng |

Không xây dựng một global filesystem lock manager, không giám sát mọi command mà agent chạy trên máy.

Có thể cảnh báo khi phát hiện hai Session đang làm việc trong cùng thư mục, nhưng không mặc nhiên chặn.

Điều này sẽ thu hẹp đáng kể phạm vi #117.

---

❓ **Q65 — Đóng panel, đóng browser và tắt DotCode có ý nghĩa gì?**

Đây là ba hành động khác nhau.

| Hành động | Hành vi đề xuất |
|---|---|
| Đóng Assistant panel | Agent tiếp tục chạy |
| Chuyển sang Session khác | Agent tiếp tục chạy |
| Chuyển Library sang Services | Agent tiếp tục chạy |
| Reload browser | Kết nối lại Session |
| Đóng browser | Agent tiếp tục nếu backend còn chạy và chính sách Session cho phép |
| Mất kết nối tạm thời | Reconnect, không tự gửi lại yêu cầu |
| Tắt backend DotCode | Dừng an toàn hoặc đánh dấu interrupted |
| Mở lại DotCode | Resume nếu native runtime thực sự hỗ trợ |

➡️ **Đề xuất: Đồng ý với bảng trên.**

Đặc biệt, phân biệt:

- **UI lifecycle:** giao diện đang mở hay đóng.
- **Agent lifecycle:** agent đang chạy hay đã dừng.
- **Conversation lifecycle:** lịch sử còn tồn tại và có thể tiếp tục hay không.

Không cần xây dựng một daemon mới chỉ để agent có thể sống qua mọi tình huống. Có thể tận dụng backend hiện tại trước.

---

❓ **Q66 — DotCode có cần lưu lịch sử conversation riêng không?**

Nếu native agent đã có session persistence, DotCode có thể không cần lưu một bản sao đầy đủ của toàn bộ transcript.

Có ba hướng:

**A. DotCode lưu mọi thứ.**

Dễ render lại nhưng trùng dữ liệu, tăng trách nhiệm về privacy và đồng bộ.

**B. Chỉ sử dụng native session history.**

Đơn giản nhưng có thể thiếu thông tin về attachment, Installer Plan và các UI-specific events.

**C. Native history kết hợp DotCode metadata.**

Ví dụ DotCode chỉ lưu những thông tin phục vụ việc tìm và hiển thị Session:

```yaml
session:
  title: Fix 9router service
  agent: claude-code
  native_session_id: ...
  cwd: ...
  created_at: ...
  last_active_at: ...
  attachments: [...]
  installer_plan_references: [...]
```

➡️ **Đề xuất: C.**

Native runtime là nguồn chính cho conversation continuity. DotCode lưu metadata và những event cần thiết mà native runtime không cung cấp lại được.

Không lưu trùng credentials, raw provider payload hoặc toàn bộ tool output nếu không cần thiết.

Nếu một runtime không cung cấp khả năng đọc lại lịch sử cần thiết, chỉ bổ sung phần lưu trữ tối thiểu phù hợp với policy mà người dùng lựa chọn.

---

❓ **Q67 — Có nên hỗ trợ Temporary Session không?**

Một số người dùng có thể muốn hỏi nhanh một vấn đề, làm việc với dữ liệu nhạy cảm hoặc không muốn conversation xuất hiện trong lịch sử.

Ví dụ:

```text
New session
New temporary session
```

➡️ **Đề xuất: Có, khi runtime thực sự hỗ trợ những bảo đảm tương ứng.**

Temporary Session nên:

- Không xuất hiện trong lịch sử lâu dài của DotCode.
- Không yêu cầu native runtime lưu conversation nếu có thể cấu hình.
- Không tự đưa nội dung vào memory lâu dài.
- Được dọn dẹp khi Session kết thúc theo chính sách đã công bố.

Nhưng không được quảng cáo là hoàn toàn không lưu dấu vết nếu provider, native hooks, plugins hoặc hệ điều hành vẫn có thể ghi nhận dữ liệu.

Tạm thời không đồng nghĩa với riêng tư tuyệt đối.

---

❓ **Q68 — Có nên cho phép đổi agent giữa một conversation không?**

Ví dụ người dùng đang làm việc với Claude Code:

> Hãy đọc và phân tích repository này.

Sau đó họ muốn chuyển cho Codex:

> Bây giờ implement phương án vừa thống nhất.

Chúng ta có thể:

**A. Cho đổi agent ngay trong cùng Session**

DotCode tự chuyển lịch sử và context sang agent khác.

**B. Mỗi Session gắn với một agent cố định**

Muốn chuyển agent thì tạo Session mới.

**C. Hỗ trợ handoff có chủ đích**

Tạo Session mới và cho người dùng lựa chọn context muốn chuyển tiếp.

➡️ **Đề xuất: B kết hợp C.**

Một Session gắn với một native runtime identity.

Người dùng có thể:

```text
Continue with Codex…
```

Sau đó xem và lựa chọn những gì được chuyển:

- Tóm tắt công việc.
- Mục tiêu.
- Attachments.
- Những quyết định đã thống nhất.
- File liên quan.

Không âm thầm gửi toàn bộ conversation từ provider này sang provider khác. Không giả vờ hai runtime chia sẻ cùng một native context.

Handoff có thể triển khai sau khi native session continuity hoạt động ổn định.

---

❓ **Q69 — Có nên giữ thông báo ở ngoài panel không?**

Nếu agent tiếp tục làm việc trong background, người dùng cần biết khi nào agent cần họ.

Ví dụ:

```text
Assistant (2)
```

Trong đó có:

- Một Session đang chờ approval.
- Một Session đang chờ người dùng trả lời.

Khi mở panel, người dùng có thể nhảy đến đúng Session và đúng vị trí cần thao tác.

➡️ **Đề xuất: Có.**

Ưu tiên thông báo cho những event cần hành động:

- Approval needed.
- Input needed.
- Runtime failure.
- Session bị gián đoạn bất thường.

Completion notification có thể nhẹ nhàng hơn và tùy chỉnh sau.

Không cần xây notification center riêng ngay từ đầu. Indicator trên Assistant toggle và Session tabs là đủ cho phiên bản đầu tiên.

Phần indicator đã làm trong #116 vẫn có giá trị theo hướng này.

---

❓ **Q70 — Có nên sử dụng chính Assistant cho cả những hành động bắt đầu từ UI không?**

Ví dụ người dùng đang xem một Library Card và bấm:

```text
Install with Assistant
```

Hoặc tại một service:

```text
Ask Assistant
```

Hoặc khi một operation thất bại:

```text
Investigate with Assistant
```

DotCode có thể chuẩn bị sẵn context và một tin nhắn gợi ý.

Nhưng chúng ta không muốn tạo thêm các workflow AI riêng biệt như:

```text
Install Assistant
Repair Assistant
Migration Assistant
Service Assistant
```

➡️ **Đề xuất: Có. Chỉ có một Assistant duy nhất.**

Các entry point từ giao diện chỉ khác nhau ở:

- Context được đính kèm.
- Nội dung yêu cầu ban đầu.
- Session được lựa chọn.

Ví dụ:

| UI action | Context | Suggested prompt |
|---|---|---|
| Ask Assistant | Library Card | Để trống |
| Install with Assistant | Library Card | Install this software |
| Investigate | Service + error | Find out why this service failed |
| Migrate | Unmanaged installation | Help me migrate this installation |
| Explain error | Operation result | Explain this error and suggest a fix |

Người dùng vẫn có thể chỉnh sửa yêu cầu trước khi gửi đối với các hành động chuẩn bị context. Những nút có ý nghĩa gửi yêu cầu ngay phải thể hiện rõ hành vi đó.

Không tạo một agent mode riêng cho từng entry point.

---

# Trải nghiệm tổng thể mà chúng ta đang hướng tới

Nếu vòng này được thông qua, người dùng có thể bắt đầu một cuộc hội thoại như sau:

```text
┌──────────────────────────────────────────────┐
│ Assistant                              ⤢   × │
│                                              │
│ [9router] [Neovim] [New +]                   │
│                                              │
│ ● Working · Reading service logs             │
│──────────────────────────────────────────────│
│                                              │
│ You                                          │
│ Sao cái này không chạy?                      │
│                                              │
│ [9router.service]                            │
│                                              │
│ Assistant                                    │
│ Tôi sẽ kiểm tra service và journal.          │
│                                              │
│  ✓ Read service status                       │
│  ✓ Read journal logs                         │
│  ✓ Checked upstream documentation            │
│                                              │
│ Nguyên nhân là 9router đang yêu cầu          │
│ interactive terminal.                        │
│                                              │
│  Update service configuration                │
│  ─────────────────────────────               │
│  + --tray                                    │
│                                              │
│  [Approve] [Reject]                          │
│                                              │
│──────────────────────────────────────────────│
│                                              │
│ Ask anything…                                │
│                                              │
│ [+]  Claude Code ▾  Model ▾  Effort ▾    [↑] │
└──────────────────────────────────────────────┘
```

Đây chỉ là minh họa hành vi, chưa phải đề xuất redesign visual mới. Chúng ta vẫn có thể tận dụng phần lớn panel hiện tại.

## Tiến độ grilling

| Vòng | Chủ đề | Trạng thái |
|---|---|---|
| 1 | Product philosophy | Đã chốt |
| 2 | Native runtime & permissions | Đã chốt |
| 3 | Context & Attach | Đã chốt |
| 4 | Instructions & domain knowledge | Đã chốt |
| 5 | Tools, Installer & ownership | Đã chốt |
| **6** | **Conversation UI & Session** | **Đang thảo luận** |
| 7 | Roadmap và xử lý implementation hiện tại | Chưa bàn |

Trong vòng này, những quyết định có ảnh hưởng lớn nhất là **Q55 (bỏ repair-centric status), Q61 (native session continuity), Q64 (thu hẹp conflict coordination) và Q66 (không tự xây lại conversation persistence)**.

Sau vòng này, chúng ta sẽ có đủ cơ sở để đánh giá lại từng issue trong roadmap, những phần code nên giữ lại, những phần nên bỏ và thứ tự triển khai mới.

---

## Người dùng

đồng ý hết

---

## Assistant

Đã chốt toàn bộ vòng 6 (Q54–Q70).

Chúng ta đã thống nhất **70 quyết định thiết kế**, từ bản chất sản phẩm đến kiến trúc runtime, context, instructions, tools và trải nghiệm người dùng.

Bây giờ đến vòng cuối cùng: chuyển những quyết định này thành một roadmap thực tế.

# Vòng 7 — Roadmap & Implementation Strategy

Trước tiên, cần nhìn lại những gì chúng ta đã có. Không phải mọi thứ trong roadmap cũ đều sai hoặc cần làm lại.

## 1. Đánh giá lại roadmap hiện tại

Đã kiểm tra trạng thái các issue trên GitHub.

| Issue | Nội dung | Trạng thái | Đánh giá theo hướng mới |
|---|---|---|---|
| [#91](https://github.com/t1end4t/dotcode/issues/91) | Design DotCode as an AI System Assistant | Open | Cần viết lại roadmap |
| [#107](https://github.com/t1end4t/dotcode/issues/107) | Codex access | Open | Giữ bằng chứng, đánh giá lại mục tiêu |
| [#108](https://github.com/t1end4t/dotcode/issues/108) | Claude Agent SDK access | Closed | Giữ |
| [#109](https://github.com/t1end4t/dotcode/issues/109) | Protected access | Open | Đưa khỏi critical path |
| [#110](https://github.com/t1end4t/dotcode/issues/110) | Authentication và distribution | Closed | Giữ |
| [#111](https://github.com/t1end4t/dotcode/issues/111) | AI System Assistant spec | Open | Cần thay thế hoặc viết lại |
| [#112](https://github.com/t1end4t/dotcode/issues/112) | Docked Assistant panel | Closed | Giữ |
| [#113](https://github.com/t1end4t/dotcode/issues/113) | Legacy chat và Plan links | Open | Đối chiếu với implementation |
| [#114](https://github.com/t1end4t/dotcode/issues/114) | Codex Session | Open | Điều chỉnh theo native-first |
| [#115](https://github.com/t1end4t/dotcode/issues/115) | Claude Code Session | Closed | Giữ làm nền tảng |
| [#116](https://github.com/t1end4t/dotcode/issues/116) | Scoped Assistant repair | Open | Thay đổi đáng kể |
| [#117](https://github.com/t1end4t/dotcode/issues/117) | Conflict coordination | Open | Thu hẹp phạm vi |
| [#118](https://github.com/t1end4t/dotcode/issues/118) | Session retention | Open | Thiết kế lại dựa trên native persistence |
| [#119](https://github.com/t1end4t/dotcode/issues/119) | Runtime switch và rollback | Open | Giữ, điều chỉnh tiêu chí |
| [#120](https://github.com/t1end4t/dotcode/issues/120) | Development Session | Open | Đánh giá lại sự cần thiết |

## 2. Điều gì đã thực sự thay đổi?

| Hướng cũ | Hướng mới |
|---|---|
| AI System Assistant | Native coding agent, enhanced by DotCode |
| Repair-centric workflow | General-purpose conversation |
| DotCode điều phối nhiệm vụ | Native agent điều phối nhiệm vụ |
| DotCode xác minh mục tiêu | Agent xác minh mục tiêu |
| Permission abstraction chung | Native permission semantics |
| Protected-first | Native-first |
| Session history do DotCode dựng lại | Native conversation continuity |
| Repair riêng cho từng sự cố | Domain tools có thể tái sử dụng |
| Context enhancement làm sau | Context là giá trị cốt lõi |
| Kiểm soát mọi thay đổi | Bảo toàn những gì DotCode quản lý |

Thay đổi này đủ lớn để chúng ta cần xem xét lại roadmap chứ không chỉ chỉnh sửa một vài acceptance criteria.

---

❓ **Q71 — Có nên tạo một spec mới thay thế #111 không?**

Chúng ta có hai lựa chọn:

**A. Viết lại trực tiếp #111.**

Ưu điểm là giữ nguyên issue ID và các liên kết hiện tại. Nhược điểm là những trao đổi, quyết định và implementation trước đây có thể trở nên khó hiểu khi nội dung issue thay đổi đáng kể.

**B. Tạo một spec mới và đánh dấu #111 là superseded.**

Ví dụ:

> Spec: Native AI Agents Enhanced by DotCode

Spec mới ghi nhận toàn bộ những quyết định từ quá trình grilling này, đồng thời dẫn chiếu đến #111 để giữ lịch sử thiết kế.

➡️ **Đề xuất: B.**

Đây không phải một lần tinh chỉnh nhỏ. Chúng ta đang thay đổi trách nhiệm cốt lõi của sản phẩm.

Giữ #91 làm issue bản đồ tổng thể, nhưng cập nhật vision, dependency và implementation sequence để trỏ đến spec mới.

Không xóa lịch sử thiết kế cũ.

---

❓ **Q72 — Có nên ghi nhận những quyết định kiến trúc quan trọng bằng ADR không?**

Một số quyết định vừa thông qua sẽ ảnh hưởng lâu dài đến codebase và cần tránh việc các agent trong tương lai vô tình đưa chúng ta trở lại hướng cũ.

Ví dụ:

- Native agent sở hữu agent loop.
- DotCode không xây workflow engine thứ hai.
- Native configuration và permissions được ưu tiên.
- DotCode chịu trách nhiệm về domain invariants, không kiểm soát toàn bộ máy.
- Context được cung cấp theo progressive disclosure.
- Installer operations và native actions có ranh giới riêng.

Hiện tại repository đã có ADR 0005 về AI through MCP và ADR 0007 về Claude native sessions. Cần đối chiếu những điều khoản còn phù hợp trước khi thay đổi.

➡️ **Đề xuất: Có.**

Tạo một ADR mới về kiến trúc native-first, supersede những điều khoản thực sự mâu thuẫn trong ADR cũ.

Không tạo 70 ADR tương ứng với 70 câu hỏi. Không đưa toàn bộ chi tiết UI vào ADR.

Phân chia tài liệu:

| Nơi lưu | Nội dung |
|---|---|
| GitHub Spec | Hành vi sản phẩm và yêu cầu |
| GitHub Issues | Các lát cắt triển khai |
| ADR | Quyết định kiến trúc dài hạn |
| GLOSSARY.md | Từ vựng domain |
| UI-DESIGN-NOTES.md | Quyết định thiết kế giao diện |

---

❓ **Q73 — Xử lý hai commit #116 hiện tại như thế nào?**

Chúng ta đang có hai commit chưa push:

- `7b854ff` — Review, apply and verify scoped repairs.
- `c454eaa` — Review fixes.

Sau khi thống nhất định hướng mới, có thể đánh giá chúng như sau:

| Thay đổi | Hướng xử lý đề xuất |
|---|---|
| Approval indicator | Giữ |
| Focus tới approval/result | Giữ |
| Hiển thị target và effect | Giữ ý tưởng |
| Hardcoded 9router goal verification | Không tiếp tục |
| Hardcoded AppImage goal verification | Không tiếp tục |
| Trạng thái Verified/Unresolved | Thay bằng lifecycle status |
| Automatic follow-up sau Plan | Thay bằng native tool result |
| Recovery hướng dẫn theo từng repair | Không mở rộng |
| Installer ownership checks | Giữ |

Có ba lựa chọn:

**A. Merge như hiện tại rồi refactor sau.**

**B. Dừng PR này, giữ branch làm tài liệu tham khảo và triển khai lại những phần hữu ích theo spec mới.**

**C. Chỉnh sửa ngay branch hiện tại để trở thành implementation đầu tiên của roadmap mới.**

➡️ **Đề xuất: B.**

Không đưa thêm code mà chúng ta đã biết là không phù hợp vào `main`. Hai commit vẫn tồn tại để tham khảo hoặc lấy lại những thay đổi hữu ích.

Chưa cần reset, revert hay xóa branch.

---

❓ **Q74 — Có nên đưa Context & Attach lên sớm hơn trong roadmap không?**

Đây là thay đổi thứ tự triển khai quan trọng nhất.

Roadmap hiện tại yêu cầu:

```text
Native integrations
Shared repair workflow
Conflict coordination
Session retention
Enhanced context
```

Nhưng theo định hướng mới, Context chính là lý do chính đáng để người dùng sử dụng agent bên trong DotCode thay vì terminal.

Nếu tiếp tục để Context ở cuối, chúng ta có thể mất nhiều thời gian hoàn thiện hạ tầng mà chưa kiểm chứng được giá trị khác biệt của sản phẩm.

➡️ **Đề xuất: Có.**

Sau khi xác minh nền tảng native runtime tối thiểu, ưu tiên sớm:

- Environment Context.
- Ambient Context.
- Explicit Attach.
- Verified relationships.
- On-demand discovery.
- Core instructions.

Không chờ hoàn thiện multi-session, history management hay mọi capability nâng cao rồi mới làm Context.

---

❓ **Q75 — Có nên bắt đầu bằng một technical spike để xác minh native experience không?**

Chúng ta đã thống nhất muốn sử dụng gần như đầy đủ trải nghiệm native. Nhưng không phải mọi tính năng của CLI đều được hỗ trợ qua SDK hoặc app-server.

Những câu hỏi kỹ thuật cần xác minh bao gồm:

- Có thể nạp personal configuration đáng tin cậy đến mức nào?
- Skills, plugins và hooks có hoạt động qua integration không?
- Custom MCP servers được kế thừa như thế nào?
- Native permission requests có thể chuyển đến UI đầy đủ không?
- Resume Session có giữ được context thực sự không?
- Có thể inject DotCode skills mà không sửa global configuration không?
- Agent tool có thể chờ Installer approval rồi tiếp tục cùng lượt không?
- Có thể steer, interrupt và reconnect đến mức nào?
- Có thể hiển thị usage và context consumption hay không?
- Những giới hạn authentication và distribution nào vẫn được áp dụng?

Chúng ta đã có bằng chứng từ #107, #108 và code đã merge. Không nên lặp lại toàn bộ nghiên cứu.

➡️ **Đề xuất: Có.** Thực hiện một **native capability gap assessment** ngắn trước khi xây thêm abstraction.

Kết quả mong muốn là một capability matrix có bằng chứng thực tế:

| Capability | Claude Code | Codex |
|---|---|---|
| Personal configuration | Cần xác minh | Cần xác minh |
| Skills | Cần xác minh | Cần xác minh |
| Hooks | Cần xác minh | Cần xác minh |
| Native MCP | Cần xác minh | Cần xác minh |
| Permission forwarding | Đã có một phần | Đã có một phần |
| Native resume | Cần xác minh | Cần xác minh |
| Tool approval continuation | Cần xác minh | Cần xác minh |
| Mid-turn steering | Cần xác minh | Cần xác minh |

Chỉ nghiên cứu những khoảng trống ảnh hưởng đến quyết định triển khai. Không biến spike thành một dự án kéo dài vô hạn.

---

❓ **Q76 — Có nên phát triển đồng thời Claude Code và Codex ngay từ đầu không?**

Chúng ta đã quyết định sử dụng native capabilities thay vì cố đồng nhất hai agent. Tuy nhiên, phát triển mọi tính năng cho cả hai cùng lúc có thể làm tăng đáng kể độ phức tạp.

Có ba hướng:

**A. Claude Code trước, Codex sau.**

**B. Codex trước, Claude Code sau.**

**C. Phát triển domain capability chung, sau đó tích hợp từng runtime theo từng lát cắt.**

Ví dụ khi làm Enhanced Attach:

```text
1. Xây context resolver dùng chung.
2. Tích hợp vào một runtime.
3. Kiểm chứng trải nghiệm.
4. Tích hợp runtime còn lại.
5. Ghi nhận khác biệt nếu có.
```

➡️ **Đề xuất: C.**

Không tạo một abstraction lý thuyết cho tất cả agent trước khi có nhu cầu thực tế.

Mỗi capability nên có một đường đi hoàn chỉnh từ UI đến runtime trước khi mở rộng cho runtime khác.

Ưu tiên runtime có bằng chứng tốt hơn cho capability đang thực hiện. Không bắt buộc mọi thứ phải luôn bắt đầu với cùng một agent.

---

❓ **Q77 — Có nên sử dụng một số tình huống thực tế làm tiêu chuẩn kiểm chứng sản phẩm không?**

Thay vì đánh giá Assistant bằng việc nó có đi qua đủ các trạng thái Diagnosis, Review, Apply và Verify hay không, chúng ta đánh giá bằng khả năng giải quyết nhiệm vụ thực tế.

Mình đề xuất một số tình huống tiêu biểu:

| Tình huống | Điều cần kiểm chứng |
|---|---|
| Hỏi một câu kiến thức thông thường | Không bị ép vào repair workflow |
| Sửa một Python script | Native coding capability hoạt động |
| Gọi một personal skill | Native ecosystem hoạt động |
| Kiểm tra khả năng chạy model | Environment Context hữu ích |
| Hỏi “Sao cái này không chạy?” | Ambient Context hoạt động |
| Attach 9router và yêu cầu sửa | Agent tận dụng context và tools |
| Cài một GitHub CLI | Agent ưu tiên managed installation phù hợp |
| Phát hiện hai bản cài trùng | Agent hiểu inventory và ownership |
| Sửa Unmanaged installation | Không tự động tạo Receipt |
| Xử lý phần mềm chưa từng hỗ trợ | Không phụ thuộc hardcoded repair |
| Tiếp tục conversation sau khi mở lại | Native continuity hoạt động |
| Thay đổi ý định khi agent đang chạy | Steer, Queue hoặc Interrupt đúng semantics |

Đặc biệt, vẫn giữ 9router và Orca AppImage làm những tình huống thực tế để kiểm chứng chất lượng, nhưng không thiết kế toàn bộ kiến trúc quanh hai trường hợp này.

➡️ **Đề xuất: Có.** Sử dụng sanitized fixtures, môi trường thử nghiệm và những nhiệm vụ chưa được lập trình trước.

Phân biệt:

- **Automated tests:** kiểm tra logic xác định được như context resolution, tool contracts, ownership và lifecycle.
- **Agent evaluation:** kiểm tra khả năng giải quyết nhiệm vụ thực tế.
- **Native baseline comparison:** so sánh với việc sử dụng agent trực tiếp trong điều kiện tương đương.

Không biến câu trả lời cụ thể của model thành một snapshot test cứng nhắc.

---

❓ **Q78 — Có nên tiếp tục phát triển #120 như một Development Session riêng không?**

Roadmap cũ có một hướng phát triển dành riêng cho trường hợp Assistant sửa chính source code của DotCode.

Nhưng theo Q2, Assistant đã là general-purpose coding agent.

Nếu người dùng chọn thư mục repository DotCode và yêu cầu:

> Implement issue #123.

Về bản chất, đó là một nhiệm vụ coding bình thường.

Có còn cần một loại Session riêng cho development không?

➡️ **Đề xuất: Không cần một agent hoặc Session type riêng chỉ để viết code.**

Tuy nhiên, vẫn cần phân biệt giữa:

- Agent chỉnh sửa một repository do người dùng lựa chọn.
- Agent tự sửa source của DotCode trong lúc đang xử lý một sự cố hệ thống.
- Agent build, deploy hoặc thay thế chính DotCode đang chạy.

Hai trường hợp sau cần sự đồng ý rõ ràng và có thể cần một workflow riêng về deployment, nhưng không cần một AI harness mới.

Đề xuất thu hẹp hoặc supersede #120 theo ranh giới này.

---

❓ **Q79 — Có nên giữ các thay đổi navigation và Model management độc lập với Assistant redesign không?**

Roadmap #91 còn có những công việc khác:

- ADR 0006 về navigation theo lifecycle.
- Đưa Unmanaged vào Library.
- Cải thiện Services.
- Loại bỏ Model management như một khu vực quản lý riêng.
- Xây dựng quan hệ giữa Service và Component.

Một số thay đổi có liên quan tới Context nhưng không nhất thiết phải hoàn thành trước toàn bộ Assistant.

➡️ **Đề xuất: Có, giữ độc lập.**

Assistant không phải chờ một cuộc redesign toàn bộ ứng dụng.

Chỉ đưa những domain dependency thực sự cần thiết vào critical path, ví dụ:

- Xác định Service đang sử dụng Component nào.
- Xác định ownership.
- Cung cấp identity ổn định để Attach.
- Phân biệt trạng thái runtime và management.

Navigation, visual polish và việc loại bỏ Model management có thể tiến hành riêng.

---

❓ **Q80 — Có nên chia roadmap thành các milestone mang lại giá trị sử dụng độc lập không?**

Đây là implementation sequence mới mà mình đề xuất.

## Milestone 0 — Rebaseline

**Mục tiêu:** thống nhất lại kiến trúc và kiểm chứng những giả định kỹ thuật.

- Viết spec mới.
- Cập nhật ADR và glossary.
- Đối chiếu các issue hiện tại.
- Đánh giá native capability gaps.
- Chốt những capability thực sự được từng runtime hỗ trợ.

Không xây thêm hệ thống orchestration.

## Milestone 1 — Native Agent Experience

**Mục tiêu:** sử dụng Claude Code và Codex bên trong DotCode mà không bị gò vào repair workflow.

- Native configuration và trust.
- Native permission forwarding.
- Runtime-specific capabilities.
- Conversation lifecycle status.
- Working directory.
- Native conversation continuity tối thiểu.
- Streaming và observable activity hiện có.
- Loại bỏ những hành vi repair-centric không cần thiết.

**Tiêu chí:** có thể sử dụng Assistant như một coding agent thông thường cho những nhiệm vụ không liên quan đến DotCode.

## Milestone 2 — DotCode Intelligence

**Mục tiêu:** làm cho Assistant trong DotCode hữu ích hơn khi sử dụng trực tiếp ngoài terminal.

- Core instructions.
- Environment Context.
- Ambient Context.
- Enhanced Attach.
- Verified Service–Component relationships.
- Inventory discovery.
- Context inspection.
- On-demand domain knowledge.

**Tiêu chí:** người dùng có thể hỏi về một đối tượng đang xem mà không cần tự tìm và paste thông tin kỹ thuật cho agent.

## Milestone 3 — Managed Actions

**Mục tiêu:** agent có thể thao tác với các tài nguyên của DotCode một cách tự nhiên và nhất quán.

- Installer tool capability parity theo nhu cầu thực tế.
- Approval trong cùng native agent loop.
- Structured tool results.
- Domain-level operations.
- Service configuration updates.
- Ownership và drift detection cần thiết.
- External MCP compatibility.

**Tiêu chí:** agent có thể tự điều tra, đề xuất thay đổi, chờ xác nhận, thực hiện và tiếp tục làm việc mà không cần DotCode tổ chức một repair workflow riêng.

## Milestone 4 — Session Productivity

**Mục tiêu:** sử dụng Assistant cho những công việc dài và nhiều nhiệm vụ song song.

- Multiple Sessions.
- Background execution.
- Queue, Steer và Interrupt theo capability.
- Session history và retention.
- Temporary Sessions.
- Reconnect và resume.
- Session-level notifications.
- Managed operation coordination.
- Expanded workspace.

**Tiêu chí:** người dùng có thể làm việc với nhiều nhiệm vụ mà không mất conversation hoặc vô tình chạy lại thao tác.

## Milestone 5 — Extended Ecosystem

**Mục tiêu:** mở rộng giá trị của DotCode ra ngoài giao diện chính.

- Reusable DotCode skills.
- External agent integration.
- Session handoff khi khả thi.
- Personal DotCode instructions.
- AI-assisted Recipe proposals.
- Advanced reconciliation.
- Protected mode nếu có nhu cầu và đủ bằng chứng kỹ thuật.

Đây là nhóm mở rộng, không phải điều kiện để phát hành phiên bản Assistant hữu ích đầu tiên.

➡️ **Đề xuất: Đồng ý với thứ tự trên.**

Tuy nhiên, Milestone 1 không cần đạt feature parity tuyệt đối với CLI trước khi bắt đầu Milestone 2. Chỉ cần nền tảng native đủ tốt để kiểm chứng context trong một conversation thực tế.

---

❓ **Q81 — Có nên xác định MVP ở cuối Milestone 3 không?**

Nếu chúng ta cố hoàn thiện mọi thứ vừa thảo luận trước khi sử dụng sản phẩm, phạm vi sẽ trở nên rất lớn.

Mình đề xuất MVP có thể được mô tả bằng một câu:

> Người dùng có thể sử dụng Claude Code hoặc Codex trong DotCode như một coding agent bình thường, được bổ sung context về máy tính và khả năng quản lý phần mềm thông qua DotCode Installer.

MVP cần:

- Native agent loop.
- Conversation liên tục.
- Context hữu ích.
- Instructions phù hợp.
- Native tools.
- DotCode tools.
- Managed operation approval.
- UI đủ tốt để theo dõi công việc.
- Những bảo đảm thiết yếu về trust, ownership và khả năng khôi phục khi gián đoạn.

MVP chưa cần:

- Protected runtime hoàn chỉnh.
- Multi-agent orchestration.
- Session handoff giữa providers.
- Advanced Recipe generation.
- Full configuration drift reconciliation.
- Mọi native capability nâng cao.
- Feature parity tuyệt đối giữa hai runtime.

➡️ **Đề xuất: Có.** Milestone 3 là mốc đánh giá MVP.

Không trì hoãn các yêu cầu an toàn thiết yếu sang milestone sau, nhưng cũng không để những tính năng nâng cao ngăn chúng ta sớm sử dụng và đánh giá sản phẩm thực tế.

---

# Tổng kết toàn bộ cây quyết định

```text
DotCode Assistant
│
├── 1. Product philosophy                       ✓
│   ├── General-purpose coding agent
│   ├── Native agent loop
│   ├── Agent-owned problem solving
│   └── Agent-owned verification
│
├── 2. Runtime & permissions                     ✓
│   ├── User-installed runtime
│   ├── Personal configuration
│   ├── Native permissions
│   ├── Native-first access
│   └── External modifications
│
├── 3. Context & Attach                          ✓
│   ├── Environment Context
│   ├── Ambient Context
│   ├── Explicit Attach
│   ├── Verified relationships
│   └── Progressive disclosure
│
├── 4. Instructions & knowledge                  ✓
│   ├── Shared core instructions
│   ├── On-demand skills
│   ├── Installation preferences
│   └── Reusable domain knowledge
│
├── 5. Tools & Installer                         ✓
│   ├── Shared business logic
│   ├── Installer Plans
│   ├── In-loop approval
│   ├── Structured results
│   └── Ownership boundaries
│
├── 6. Conversation & Session                    ✓
│   ├── Conversation-first UI
│   ├── Native continuity
│   ├── Multiple Sessions
│   ├── Runtime-specific capabilities
│   └── Minimal persistence duplication
│
└── 7. Roadmap & implementation                 Đang chốt
    ├── Supersede old spec
    ├── Record architecture decisions
    ├── Retire unsuitable implementation
    ├── Prioritize native experience
    ├── Bring context forward
    └── Define MVP
```

**Đây là vòng grilling cuối cùng về định hướng sản phẩm và kiến trúc.** Sau khi bạn chốt vòng này, bước tiếp theo sẽ là tổng hợp thành một bản thiết kế thống nhất để bạn review trước khi thay đổi GitHub Issues, ADR, glossary hoặc codebase.

Hiện tại chưa thay đổi bất kỳ tài liệu, issue hay commit nào trong quá trình grilling.

---

## Người dùng

mình nghĩ roadmap hiện tại nên đóng (cũ), và toàn bộ issue với lý đo thiết kế lại, đây là vòng grilling rất dài nên cần thiết roadmap, spec và sub isssue riêng, tránh làm lại những cái cũ, một điều nữa là claude và codex đã có trong code này, về logic thì app này là một phiên bản version đầu, chúng ta thiết kế lại nên sẽ là version sau, sau đó mới bàn đến những cái này 

và đặc biệt là phần grilling này rất dài chia thành 6 (hiện tại là 7) mình muốn bạn lưu nguyên các cuộc trò chuyện (không viết lại theo ý mình) vì mình sợ bạn sẽ lưu nhầm
