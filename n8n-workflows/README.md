# HelpMateAI — 9 workflow n8n

WF01–WF06 giữ nguyên. WF07, WF08, WF09 có đúng 12 node mỗi workflow; email đổi trạng thái được tích hợp vào WF07, không cần WF10. Các workflow vẫn nối theo thứ tự xử lý ticket:

`WF01 Intake → WF02 Classification → WF03 Priority → WF04 Assignment → WF05 Duplicate Detection → WF06 Support Response → WF07 High Priority Alert → WF08 SLA Monitoring → WF09 Audit Log`

## Import và chạy

1. Mở n8n tại `http://localhost:5678`.
2. Với dự án hiện tại, chỉ nhập lại WF07, WF08 và WF09 bằng **Import from File** vào ba workflow tương ứng. Không thay đổi WF01–WF06. Nếu đã từng kích hoạt WF10, tắt WF10 trước khi publish WF07 để tránh trùng URL webhook ticket-status-email.
3. Trong WF02, node `Classify with Ollama` gọi `http://10.0.2.2:11434/api/generate` dùng model `llama3.2`. Nếu Ollama chạy bên trong Arch VM, đổi URL thành `http://127.0.0.1:11434/api/generate`.
4. Trong WF09, node `Save Audit to MongoDB` ghi bản ghi vào database `helpdeskai`, collection `ticket_audit`. Mở node và tạo/chọn credential MongoDB trước khi chạy.
5. Lưu các workflow, cấu hình URL webhook, rồi kích hoạt WF09 ngược về WF01.
6. Dùng URL Production của Webhook WF01 để cấu hình `N8N_WEBHOOK_URL` trong `.env.local` của ứng dụng.

## Kết nối dịch vụ

- Trên máy Ollama, tải model bằng `ollama pull llama3.2`. Khi Ollama chạy trên Windows host, bật truy cập từ VM tới cổng 11434; địa chỉ `10.0.2.2` là gateway host của VirtualBox NAT. Nếu không muốn mở dịch vụ qua mạng VM, cài Ollama ngay trong Arch VM và dùng `127.0.0.1`.
- Tạo credential MongoDB trong n8n. Nếu MongoDB cùng chạy trong Arch VM, dùng `mongodb://127.0.0.1:27017`; nếu chạy trên Windows host, dùng `mongodb://10.0.2.2:27017`. Điền database `helpdeskai` và thông tin xác thực nếu bật authentication.

Các HTTP Request node gọi webhook kế tiếp qua `http://localhost:5678/webhook/...`. URL này phù hợp khi n8n và các workflow chạy cùng máy/VM. Nếu chạy n8n trong Docker hoặc truy cập từ máy khác, đổi URL sang địa chỉ mà tiến trình n8n có thể truy cập.

## Vai trò và giới hạn

- **WF01** chuẩn hóa dữ liệu đầu vào, kiểm tra trường bắt buộc và ghi nhận thông tin tiếp nhận.
- **WF02** gọi Ollama để phân loại ticket, sau đó dùng luật từ khóa làm phương án dự phòng nếu Ollama trả về category không hợp lệ.
- **WF03** ước lượng mức ưu tiên và ghi lại tín hiệu tác động.
- **WF04** gán nhóm hỗ trợ và hàng đợi theo category.
- **WF05** tạo fingerprint/keyword; cần nối với MongoDB hoặc API tra cứu để đối chiếu ticket đã lưu.
- **WF06** tạo gợi ý trả lời tiếng Việt và kiểm tra không yêu cầu mật khẩu/OTP.
- **WF07 (12 node)** có hai nhánh độc lập: (a) webhook high-priority-alert của WF06 chuẩn bị cảnh báo Critical/High đang mở rồi chuyển tới WF08; (b) webhook ticket-status-email có Header Auth, gửi SMTP cho người báo cáo khi trạng thái thực sự đổi. Nhánh (a) chỉ chuẩn bị cảnh báo đội IT, không gửi email tự động tới đội IT.
- **WF08 (12 node)** tính SLA: Critical 1h, High 4h, Medium 24h, Low 72h; ưu tiên hạn SLA đã lưu, tính thời gian còn lại và phân biệt on_track, due_soon (≤ 60 phút), breached, resolved, unknown. Đánh giá khi webhook chạy, chưa có Schedule Trigger giám sát định kỳ.
- **WF09 (12 node)** tạo bản ghi audit chỉ gồm mã ticket, trạng thái, phân loại, ưu tiên, trace, cảnh báo/SLA và thời gian; lưu thật vào MongoDB collection `ticket_audit`, xác nhận ID được trả về rồi phản hồi. Không lưu mô tả, email, OTP, token hay mật khẩu. Nếu MongoDB lỗi, không báo ghi thành công; các lần retry từ intake có thể tạo thêm bản ghi.

Các file được xuất ở trạng thái chưa kích hoạt. Chúng chưa tự cấu hình credential MongoDB hoặc kênh thông báo. Kiểm tra các URL webhook theo địa chỉ n8n của bạn trước khi bật workflow.


## WF07 — Tự động gửi email khi đổi trạng thái

Nhánh email trong WF07 độc lập với nhánh intake và không cần Ollama. API PATCH gọi webhook ticket-status-email sau khi MongoDB lưu trạng thái mới, lấy email từ tài khoản MongoDB `users` tương ứng với `ticket.createdBy`. Chỉ chuyển mã ticket, tiêu đề, trạng thái cũ/mới, thời gian và email người nhận; không chuyển mô tả sự cố hay mật khẩu.

### Cấu hình một lần

1. Import `WF07_high-priority-alert.json` vào WF07 hiện tại. Không kích hoạt WF10 cũ nếu đã import; hai webhook của WF07 có đường dẫn riêng (high-priority-alert và ticket-status-email).
2. Mở node **Status Change Webhook** (Authentication: Header Auth) và tạo credential Header Auth: Name = `Authorization`, Value = `Bearer <secret-ngẫu-nhiên>`. Tạo secret riêng bằng lệnh `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Không tắt xác thực webhook.
3. Mở node **Send Email to Reporter**: chọn/tạo credential SMTP, điền địa chỉ máy chủ, cổng, tài khoản gửi và mật khẩu ứng dụng/token SMTP theo nhà cung cấp. Ví dụ Gmail: host `smtp.gmail.com`, port 465, TLS/SSL bật, username là Gmail gửi, password là mật khẩu ứng dụng (nếu tài khoản hỗ trợ). Thay `sender@example.com` trong From Email bằng địa chỉ gửi được SMTP cho phép. Không ghi thông tin đăng nhập SMTP vào JSON, Git hoặc frontend.
4. Lưu và kích hoạt/publish workflow. Sao chép **Production URL** từ node Status Change Webhook (không phải Test URL).
5. Thêm vào `.env.local` của Next.js hoặc Environment Variables trên Vercel:

```env
N8N_STATUS_EMAIL_WEBHOOK_URL=http://localhost:5678/webhook/ticket-status-email
N8N_STATUS_EMAIL_WEBHOOK_SECRET=<secret-ngẫu-nhiên>
```

Giá trị secret ở Next.js không bao gồm chữ `Bearer `. URL ví dụ chỉ dùng khi Next.js truy cập được localhost của n8n; từ Vercel cần URL HTTPS của n8n có thể truy cập được và giữ nguyên xác thực Header Auth. Khi kết nối qua mạng, sử dụng HTTPS để bảo vệ thông tin người nhận và secret. Không thay đổi `N8N_WEBHOOK_URL` của WF01. Khởi động lại hoặc redeploy Next.js sau khi cấu hình.

### Kiểm thử

- Đăng nhập tài khoản nhân viên có email thử nghiệm do bạn sở hữu và tạo ticket.
- Đăng nhập admin, đổi Open → In Progress: tài khoản nhân viên phải nhận email cập nhật.
- Đổi In Progress → Resolved: người báo cáo phải nhận email đã xử lý.
- Đổi Resolved → Open: người báo cáo nhận email cập nhật mở lại.
- Chỉnh người phụ trách/tiêu đề mà không đổi trạng thái hoặc gửi lại PATCH cùng trạng thái: không có email mới.
- Tạm dùng secret sai cho nhánh email: ticket vẫn được cập nhật, giao diện cảnh báo chưa xác nhận gửi email. Khôi phục cấu hình sau khi thử.
- Ticket cũ không có `createdBy` hoặc không tìm được email hợp lệ: bỏ qua gửi, không gửi nhầm cho admin.
- Lịch sử ticket ghi `status_email_sent`, `status_email_failed`, `status_email_skipped` hoặc `status_email_disabled`. `sent` nghĩa là SMTP đã chấp nhận email, chưa bảo đảm đến hộp thư.
- WF07–WF09 mặc định không lưu nội dung execution để giảm lưu trữ email người dùng. Có thể tạm bật lưu execution để gỡ lỗi với tài khoản/ticket thử nghiệm, rồi tắt lại.

Mỗi lần chuyển trạng thái thực sự chỉ thử gửi một lần; timeout 15 giây được coi là chưa xác nhận thành công. Không tự retry vì SMTP có thể đã gửi trước khi kết nối mất. Nếu cần đảm bảo giao hàng kể cả khi server dừng hoặc cần gửi lại có kiểm soát, cần bổ sung hàng đợi bền vững và xử lý chống trùng. Để chỉ tái tạo WF07–WF09 mà không đụng vào WF01–WF06, chạy `node scripts/generate-n8n-workflows-7-9.mjs`. Các webhook intake giữ nguyên đường dẫn; hạn chế truy cập mạng vào các webhook intake, SLA và audit nếu n8n được công khai.

### Kiểm thử tự động (Node.js 22.18+)

Chạy `node --test tests/status-email.test.mjs tests/workflows-7-9.test.mjs` từ thư mục gốc. Test sử dụng địa chỉ giả và webhook mô phỏng, không gửi email thật. Vẫn cần kiểm thử thực tế với SMTP/n8n đã cấu hình.

### Kiểm thử chuỗi WF07 → WF08 → WF09

- Gửi ticket High hoặc Critical còn mở qua WF06: WF07 đánh dấu cảnh báo cần xử lý; WF08 tính SLA; WF09 lưu audit và trả về `processingComplete: true`.
- Gửi ticket Low: không cần cảnh báo. Ticket Resolved: không còn cảnh báo đang hoạt động và SLA là resolved.
- Kiểm tra `ticket_audit` trong MongoDB để xác nhận có bản ghi và ID. Không đưa dữ liệu thật vào test webhook công khai.
- Sau khi publish WF07, thử đổi trạng thái với tài khoản email thử nghiệm. Nếu chạy n8n khác máy/container thì cập nhật URL HTTP Request theo địa chỉ nội bộ; giữ nguyên đường dẫn WF07, WF08, WF09.
