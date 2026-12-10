# Prompt thực hiện BF-READY-03, BF-READY-04 và BF-READY-08

Bạn là agent chịu trách nhiệm triển khai và kiểm chứng ba task P0 của BidaFlow dưới đây. Làm đến khi hoàn tất các phần có thể thực hiện; lỗi phát hiện trong phạm vi phải được sửa và kiểm tra lại. Không dừng ở lập kế hoạch, viết tài liệu, chạy unit test hoặc nhìn trang chủ.

## Nguồn và bối cảnh

- Repo: `D:\UIT-2026_2027_HK1\QLDA_PM\DoAnCuoiKy\4.12.26\se358-bida-flow`.
- SRS: `D:\UIT-2026_2027_HK1\QLDA_PM\TÀI LIỆU ĐẶC TẢ YÊU CẦU HỆ THỐNG.pdf`, 75 trang, 47 UC.
- SG1B-105 / BF-READY-03: Chốt bàn, đặt chỗ, phiên chơi và tính giờ qua nhiều bảng giá.
- SG1B-106 / BF-READY-04: Nối order, phục vụ và kho cùng quy tắc hoàn/hủy.
- SG1B-110 / BF-READY-08: Chạy bộ nghiệm thu release bằng D1 thật và Playwright.
- Người dùng đã xác nhận chưa có bảng tiền kỳ vọng được owner duyệt, quy tắc hoàn kho được Zikenic xác nhận hoặc staging/D1 riêng. Tiếp tục toàn bộ công việc local; các yêu cầu này phải được ghi PENDING/BLOCKED riêng, không tự nhận đã được duyệt.
- Trước khi tạo PR phải fetch và đối chiếu `origin/main`. Bản main đã có typed action contract, idempotency thanh toán, hóa đơn 0 VND, nhiều migration, audit sanitization và bộ Playwright UX; tái sử dụng chúng và kiểm tra tương thích. Giữ quy tắc contract hiện hành `amount=0` thanh toán phần còn lại, không tự đổi chính sách thanh toán.

## Skill và cách làm

1. Đọc `AGENTS.md` áp dụng, trạng thái Git, package scripts, lockfile, các tài liệu contract/governance và SRS liên quan trước khi sửa.
2. Áp dụng `pdf` khi đọc SRS; `ponytail` full khi sửa để dùng lại cấu trúc/helper đang có; `ponytail-review` cho review độc lập. Với React dùng `vercel-react-best-practices`; với Workers dùng `workers-best-practices` và `workers-development`; với CLI D1 dùng `wrangler` theo config thực tế; không tự đổi framework hoặc nâng dependency.
3. Áp dụng `playwright-cli` cho yêu cầu Playwright. Dùng browser context riêng cho từng role/người dùng, không chỉ đổi giao diện cùng một cookie. Dùng `orca-cli` cho terminal/workspace và `orchestration` cho worker review trong Orca; đọc guide đúng phiên bản. Nếu công cụ không khả dụng, ghi lỗi chính xác và phương án thay thế, không giả danh một vòng review độc lập.
4. Tìm mọi caller, fixture, test, API consumer và export bị ảnh hưởng. Sửa gốc một lần, giữ error envelope và quyền tương thích. Không refactor ngoài phạm vi.
5. Tái sử dụng `scripts/e2e-d1.mjs`, `scripts/with-local-wrangler.mjs`, các test hiện có; phân biệt test mock với local D1 của Wrangler và remote Cloudflare D1.

## Bước 1: Lập baseline và tiêu chí nghiệm thu

- Tạo branch riêng; giữ nguyên thay đổi có sẵn của người dùng. Ghi SHA gốc, branch, trạng thái dirty, OS, Node và package manager.
- Cài theo lockfile, không tự nâng phiên bản. Liệt kê các lệnh thực tế cho unit, lint, typecheck, build, platform strict, local D1 E2E và Playwright. Không gọi tên script chưa tồn tại.
- Tạo ma trận `Task -> UC -> invariant -> case -> oracle -> môi trường -> kết quả -> evidence`.
- Đánh dấu rõ nguồn kỳ vọng: SRS, hành vi hiện hữu, hay chính sách còn chờ owner. Kỳ vọng kiểm thử phải được tính độc lập, không lấy kết quả của chính hàm đang kiểm thử làm oracle.
- UC13 có mâu thuẫn actor: trang 3 là Thu ngân/Phục vụ, trang 27 là Thu ngân/Quản lý. Code hiện tại hạn chế pause/resume/transfer cho ADMIN/MANAGER/CASHIER. Không tự mở rộng quyền; ghi quyết định còn chờ.

## Bước 2: BF-READY-03 - bàn, đặt chỗ, phiên và tính tiền

Đối chiếu UC07-20, nối sang UC28-29 và UC46.

- UC07-10: sơ đồ thể hiện đúng Trống/Đang chơi/Đã đặt/Bảo trì; không đổi bàn đang chơi thành Trống, không xóa bàn còn phiên/hóa đơn chưa hoàn tất.
- UC16-18: tạo/sửa/xác nhận/hủy/no-show/nhận bàn; kiểm tra cùng thời điểm bằng các timezone tương đương; hai khoảng kề nhau không xung đột; nhận booking đúng một lần; booking terminal không mở lại.
- UC11: gửi các request mở cùng bàn đồng thời, kiểm bằng D1 rằng chỉ có một phiên ACTIVE/PAUSED và segment hợp lệ; request thua phải trả lỗi nghiệp vụ, không tạo dữ liệu dở dang.
- UC13: pause/resume đúng quyền, không tạo pause mở trùng, không tính tiền khoảng pause, kết thúc khi PAUSED đóng đúng khoảng pause; thử double-click/retry và race với kết thúc/chuyển bàn.
- UC14: chuyển sang bàn trống, từ chối bàn bảo trì/đang chơi/booking hiệu lực; bảo toàn lịch sử, đơn hàng, khách và trạng thái pause; đồng bộ hai bàn nguyên tử; giá segment cũ không bị giá mới viết đè.
- UC12/20: fixture thời gian cố định cho ranh giới phút, khung giờ, ngày Việt Nam, thời điểm hiệu lực, giá 0, pause giao ranh giới và chuyển bàn khác giá. Liệt kê seconds, phút làm tròn, đơn giá và tiền từng segment cùng tổng.
- Chính sách hiện hữu là snapshot đơn giá khi mở segment và làm tròn lên phút trên mỗi segment. SRS chưa chốt cách đổi giá giữa phiên. Kiểm chứng chính sách hiện hữu qua khung giờ/qua ngày, nhưng không coi đó là owner đã duyệt yêu cầu đổi giá động. Nếu muốn đổi chính sách, cần nguồn quyết định cụ thể trước khi sửa nghiệp vụ.
- UC15: cảnh báo món chưa hoàn tất, kết thúc không lặp, chốt thời gian và tiền, hóa đơn khớp tổng segment. Không dùng clock trên client làm nguồn tin cậy tính tiền.
- Hai browser context độc lập phải thấy cập nhật bàn/phiên; đo thời gian đồng bộ theo poll hiện có. Khi xung đột, UI báo lỗi và tải lại dữ liệu mới, không giữ trạng thái cũ sai.

Nghiệm thu kỹ thuật: E2E qua Worker + local D1, đọc lại dữ liệu sau mutation; race có invariant đúng; phép tính cố định đúng tiền; UI hai context nhất quán. Owner duyệt oracle vẫn PENDING nếu chưa có bằng chứng.

## Bước 3: BF-READY-04 - order, phục vụ, kho và hoàn/hủy

Đối chiếu UC21-24, UC28-33, UC34-38, UC46; kiểm tra contract với module hóa đơn của Zikenic mà không tự gửi tin hoặc nhận đã được xác nhận.

- Viết bảng chuyển trạng thái order item, quyền tương ứng, thời điểm trừ kho, khi nào hoàn/không hoàn, ledger và ảnh hưởng hóa đơn. Ưu tiên hành vi có sẵn cho đến khi có chính sách owner.
- Hiện hữu: thêm/sửa/PREPARING chưa trừ kho; chuyển SERVED trừ kho một lần với hàng track_stock; hủy trước SERVED không phát sinh hoàn vì chưa trừ; SERVED/CANCELLED là terminal; sản phẩm dịch vụ không tạo stock movement. Hủy hóa đơn không tự suy ra hàng đã được trả về kho.
- SERVICE thêm/sửa quantity/notes, PREPARING/SERVED/CANCELLED; WAREHOUSE đọc/nhập/xuất và kiểm chứng tồn/ledger; CASHIER chốt tiền theo món hợp lệ. Món đã chốt hóa đơn không được sửa/serve bằng API trực tiếp.
- Thử quantity 0/âm/không hữu hạn, sản phẩm ngừng bán, tồn không đủ, tăng quantity vượt tồn; rejected request không thay đổi dữ liệu.
- Gửi SERVED đồng thời cho cùng item: chỉ một tác động stock, một SALE ledger; retry không trừ lần hai hoặc tạo audit thành công trùng.
- Hai item cạnh tranh lượng tồn cuối: chỉ lượng đủ được phục vụ, tồn không âm, món thất bại giữ trạng thái có thể xử lý lại. Kho nhập bổ sung rồi thử lại phải thành công đúng một lần.
- Fault injection chỉ trên DB local dùng một lần để buộc ghi ledger thất bại: trạng thái item, tồn và ledger phải rollback đồng bộ. Không thêm endpoint lỗi/test vào production.
- Kiểm actor/time/reference/before/after/quantity trong stock movement, audit và lượng món trên hóa đơn; giữ snapshot tên/giá khi catalog đổi.
- Case hủy trước phục vụ: giữ lịch sử, không trừ hoặc hoàn kho, không tính dòng bị hủy vào hóa đơn. Case sau phục vụ: kiểm chứng từ chối hiện hữu và ghi rõ quy tắc hoàn vật lý còn chờ Zikenic, không âm thầm thêm RETURN.

Nghiệm thu kỹ thuật: E2E SERVICE -> WAREHOUSE -> CASHIER với tài khoản riêng, tồn cuối/ledger/audit/hóa đơn khớp; các case lỗi và retry nhất quán. Xác nhận chính sách Zikenic vẫn PENDING nếu chưa có nguồn.

## Bước 4: BF-READY-08 - chạy nghiệm thu thực tế

- Chạy lần lượt unit, lint, typecheck, build, `node scripts/verify-pm-platform.mjs --strict`. Lỗi baseline cũng phải ghi nhận; sửa trong phạm vi hoặc báo blocker, không bỏ test, nới assert hoặc thay baseline để che lỗi.
- Khởi động Worker/app thật bằng terminal/cmd theo script thực tế. Ghi lệnh, URL, port, thời điểm ready và log. Trên Windows dùng đúng cú pháp PowerShell/CMD; không chép lệnh đặt env của Bash.
- Dùng D1 local riêng, áp migration đã có; không chỉnh migration từng triển khai và không reset DB người dùng. Seed bằng API cho luồng nghiệp vụ; fixture thời gian/fault injection phải được đánh dấu và giới hạn DB test.
- Chạy E2E API và Playwright UI riêng biệt. Không mock `/api/action`, `/api/app` hay DB để gọi đó là real D1 E2E. Chỉ mock lỗi có kiểm soát trong case được ghi riêng.
- Chuỗi bắt buộc: bàn -> booking/phiên -> order -> phục vụ/kho -> kết thúc -> hóa đơn -> thanh toán -> đóng ca -> báo cáo. Đọc lại D1 sau thao tác; reload và khởi động lại app trên cùng state để kiểm persistence.
- Ma trận 5 role thực tế: ADMIN, MANAGER, CASHIER, SERVICE, WAREHOUSE. Mỗi role có case cho phép, từ chối ở UI và API, lọc dữ liệu, auth hết hạn/đăng xuất. Ẩn nút không đủ chứng minh backend an toàn.
- Thử tiền thanh toán thiếu/không hợp lệ và hóa đơn đã trả, đối soát tiền đầu ca/thu tiền/đóng ca, báo cáo loại hóa đơn hủy và đúng ngày Việt Nam.
- Backup/restore rehearsal: export snapshot local, restore vào state riêng, so sánh dữ liệu nghiệp vụ/số liệu/khóa ngoại, khởi động Worker phục hồi và chạy smoke. Ghi rõ đây là local rehearsal, không tương đương staging.
- Remote D1/staging chỉ chạy khi có target được xác định và thông tin đã cấp. Không dùng placeholder ID làm database thật, không đụng production. Thiếu target thì ghi BLOCKED riêng, tiếp tục toàn bộ việc local.
- Giữ log và report có thể chạy lại; gate có PASS/FAIL/BLOCKED/NOT RUN, exit code, thời lượng, target loại DB và SHA/working diff. Không gọi branch SHA gốc là commit đã chứa sửa đổi.

## Bước 5: Multireview và sửa liên tục

- Sau từng phần logic, tự đối chiếu UC, đọc caller và chạy regression nhỏ tương ứng.
- Khi đã có diff và bằng chứng chạy thực tế, giao review độc lập ít nhất ba góc: (1) nghiệp vụ/tính tiền/UC, (2) code/RBAC/transaction/race/rollback, (3) test/Playwright/D1/evidence/release. Reviewer đọc cả code liên quan, không chỉ diff.
- Reviewer làm read-only, trả case tái hiện, mức độ, file/dòng và cách sửa nhỏ nhất. Agent chính giữ quyền tích hợp để tránh hai worker sửa chung file/schema.
- Mỗi finding có trạng thái OPEN/FIXED/RETESTED/DEFERRED, liên kết test/evidence. Finding nghiêm trọng phải sửa rồi yêu cầu review lại phần thay đổi; yêu cầu tính đúng tiền, dữ liệu và quyền không được bỏ vì tiết kiệm code.
- Sau sửa, chạy lại case thất bại và regression bị ảnh hưởng; khi diff cuối đã ổn chạy lại các gate bắt buộc. Không dùng kết quả của phiên bản trước để báo PASS cho phiên bản mới.
- Không có staging, phê duyệt con người hoặc công cụ độc lập thì báo thiếu chính xác; không tạo chữ ký hoặc nhận QA Khang/Zikenic đã duyệt.

## Đầu ra và điều kiện kết thúc

1. Code/test tối thiểu đủ yêu cầu, prompt này và tài liệu chính sách có trạng thái rõ.
2. Báo cáo từng task/UC/case/gate; lệnh chạy lại; môi trường và SHA; trước/sau sửa; bằng chứng test/browser/D1/backup/restore có đường dẫn thực.
3. Evidence gồm log, ảnh/trace Playwright cho các luồng chính, snapshot D1 đã bỏ secrets; không commit cookie, password, token hoặc state đăng nhập.
4. PR mô tả vấn đề, thay đổi, validation và giới hạn. Tạo draft PR khi có quyền GitHub; nếu không, để bản mô tả PR cùng lỗi chính xác. Không merge/deploy/tag release tự động.
5. Tách kết quả kỹ thuật local khỏi điều kiện release: chưa có remote staging, oracle owner duyệt, Khang duyệt QA và Zikenic xác nhận thì không kết luận release READY.
6. Cuối cùng báo URL app đang chạy, lệnh khởi động, tổng kết sửa/kiểm thử và những việc còn chờ; chỉ dừng process test do mình tạo, không tắt server người dùng.
