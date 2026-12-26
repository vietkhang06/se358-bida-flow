# BidaFlow Phase 1 — backend handoff contract

Các API dùng session cookie hiện hữu và trả `{ok:true,data:...}`; lỗi `{error:string}` có thể kèm `code`. Mọi API ghi kiểm tra Origin bằng guard hiện tại. Settings/provider/display JSON giới hạn 8KiB. Không có thay đổi table-board/UI Phase 2.

## Cấu hình thanh toán

- `GET /api/payments/settings`: chỉ ADMIN có PAYMENTS_MANAGE. Trả version, schemaReady, source, environment, masked configured flags, masked account numbers, metadata ngân hàng và các cờ readiness. `runtime` chỉ có boolean về presence, không trả secret.
- `PUT /api/payments/settings`: cùng quyền; JSON `{expectedVersion:number, environment?, merchantId?, merchantSecret?, ipnSecret?, ipnHmacSecret?, ipnMaxAgeSeconds?, payeeAccount?, payeeBank?, returnUrl?, cancelUrl?, bank?:{name?,code?,accountNumber?,accountHolder?,qrImageId?,active?}}`.
- Fields vắng mặt giữ nguyên. Chuỗi credential rỗng giữ nguyên giá trị cũ; replacement dùng chuỗi mới không rỗng. Không có API xóa credential hoặc toggle auto verification. URL là HTTPS, không username/password/fragment. `ipnMaxAgeSeconds` từ 30 đến 3600, mặc định 300. Môi trường mặc định Sandbox.
- Cần `expectedVersion` đúng để tránh ghi đè. Phiên bản bất biến dùng random 96-bit nonce, AES-256-GCM, AAD chứa format/key/config version. Cấu hình ngân hàng và toàn bộ secrets được mã hóa cùng payload. Audit chỉ ghi version/outcome.
- Không cho lưu khi có bất kỳ request PENDING/REVIEW hoặc display token còn hiệu lực: trả 409. Đây là chính sách bảo vệ in-flight có chủ ý; không rotate credentials tự động. Checkout INSERT kiểm tra configuration version để chặn race với settings save.
- QR image phải tồn tại, purpose BANK_QR. Các phiên bản cấu hình giữ FK tới QR đã tham chiếu; không xóa vật lý các QR này để tránh làm hỏng lịch sử.

Thứ tự nguồn cấu hình: luôn xác thực bản ghi DB trước nếu có. Nếu env có bất kỳ Merchant ID/Secret hoặc IPN/HMAC secret hiện hành/previous, **toàn bộ cấu hình gateway lấy từ env**, không trộn Merchant ID env với Merchant Secret DB. Manual bank settings vẫn lấy DB. Nếu env credential group rỗng, dùng DB; không có DB thì unconfigured. `SEPAY_ENV=sandbox` hoặc biến approval riêng không tự chiếm precedence của DB. Ciphertext hỏng, sai/mất key hoặc key version không khả dụng đều fail closed; không fallback env. Legacy DB chưa có bảng mới có `schemaReady:false`, vẫn đọc được env/IPN theo cấu hình cũ; cần 0009 trước khi dùng backend persistence mới.

`POST /api/payments/settings/verify`: ADMIN, cùng Origin. Gọi GET read-only `/v1/order?per_page=1&page=1` trên hostname Sandbox/production cố định, Basic Auth server-side, timeout 8s, không follow redirect. Hủy response body, không trả đơn hàng/PII. Codes: `SEPAY_NOT_CONFIGURED` (503), `PROVIDER_CREDENTIALS_REJECTED` (422), `PROVIDER_RATE_LIMITED` (429), `PROVIDER_ERROR`/`PROVIDER_NETWORK_UNCERTAIN` (502), `PROVIDER_VERIFIED` (200). Không tạo payment request hoặc payment.

Phân biệt `checkoutConfigured`, `ipnConfigured`, `providerVerified`, `ipnVerified`, `autoVerificationApproved`, `paymentReady`. Provider verification của DB gắn version qua audit, IPN evidence từ event SETTLED/DEDUPLICATED gắn payment request/version. `paymentReady` yêu cầu toàn bộ bằng chứng/cấu hình/payee/approval, không chỉ save thành công. Với env source, API không cache verification readiness vì thay đổi deployment không tạo DB version; verification API vẫn trả kết quả kiểm tra của lần gọi đó. Không coi false readiness là bằng chứng provider đã được gọi hoặc từ chối.

Nguồn provider chính thức: [API authentication](https://developer.sepay.vn/en/cong-thanh-toan/API/tong-quan), [read-only orders](https://developer.sepay.vn/en/cong-thanh-toan/API/don-hang/danh-sach-don-hang). Không có credentials hợp lệ trong local hiện tại nên chưa gọi thành công Sandbox thật.

## Bootstrap secrets và recovery

- Local: `node scripts/bootstrap-payment-key.mjs --local` chỉ thêm key/version vào `.dev.vars` đang ignore, không in key, không ghi đè key cũ. Script **chưa được chạy trên file người dùng**. Master key là 32 random bytes dạng base64, version ví dụ `local-v1`.
- Deployment: đặt `PAYMENT_SETTINGS_KEY` bằng Cloudflare Secret, `PAYMENT_SETTINGS_KEY_VERSION` ở server. Backup key riêng khỏi DB. Không đặt NEXT_PUBLIC, browser storage hay commit.
- Key mismatch/corruption: dừng ghi, khôi phục đúng key/version hoặc encrypted backup; không xóa bản ghi để ép fallback. Không đổi master key độc lập khi DB còn ciphertext dưới key cũ. Key version hỗ trợ phát hiện sai key; bulk re-encryption/key rotation cần quy trình bảo trì riêng.
- Env credential rotation phải do operator phối hợp: dừng tạo checkout, đối soát hết PENDING/REVIEW, revoke display tokens, rồi mới thay deployment secrets. API không thể khóa thao tác ngoài ứng dụng trong Cloudflare dashboard.
- 503 `SEPAY_NOT_CONFIGURED` của checkout chỉ được trả ở nhánh không mutation và không thấy request cùng key. Nếu có request cũ: `SEPAY_RECONCILIATION_REQUIRED`, giữ key và đối soát. Lỗi network/5xx khác tiếp tục uncertain. Không tự hủy/ghi PAID từ redirect.

## Checkout và ghi nhận tiền

`POST /api/billing/checkout` `{sessionId}` yêu cầu INVOICES_MANAGE, và quyền SESSIONS_MANAGE khi cần đóng phiên. Kết quả `{sessionId,invoiceId}`. Endpoint tái dùng `session.end` và `invoice.create`, không đổi giá từ client, không bỏ qua món chưa xong. Phiên CLOSED mà chưa có invoice có thể retry; invoice đã tạo sau response bị mất được recover. `GET /api/billing/checkout?sessionId=...` yêu cầu INVOICES_VIEW để phục hồi target. Không đánh PAID khi mở checkout.

Operational UI dùng `CASH | SEPAY_VIETQR | BANK_TRANSFER`. `SEPAY_VIETQR` gọi checkout SePay hiện hữu, không gửi như enum `invoice.pay`. Dữ liệu và API legacy CARD/EWALLET vẫn giữ tương thích báo cáo. `invoice.pay` manual transfer dùng `{invoiceId,method:"BANK_TRANSFER",amount,reference,idempotencyKey,recordingMode:"MANUAL_EXTERNAL",externalConfirmed:true}`. CASHIER bắt buộc own OPEN shift, được kiểm tra lại ngay trong INSERT. ADMIN/MANAGER được phép reconcile theo quyền hiện hữu. Amount nguyên VND và không vượt outstanding, reference normalized không được trùng. Partial giữ ISSUED, đủ tiền mới PAID; chỉ CASH tạo shift cash movement. Replay cùng key/intent sau đóng ca không ghi thêm tiền.

Split/merge có adjustment (discount, benefit, surcharge) hoặc request PENDING/REVIEW trả 409. Phân bổ discount/fee và cut-bill-on-transfer còn BLOCKED chờ owner policy; không di chuyển payment history hoặc tự đặt allocation.

## Customer display

- `POST /api/payments/display` session + PAYMENTS_MANAGE, JSON `{invoiceId}` → `{token,expiresAt,endpoint,authorization:"Bearer"}`. Token opaque 256-bit, DB chỉ lưu hash, TTL 10 phút, tối đa 20 token sống/actor.
- `GET /api/payments/display` với `Authorization: Bearer <token>` → chỉ `invoiceCode, amountDue, paymentAmount, bank, transferReference, paymentStatus`.
- Không dùng invoiceId làm quyền; query invoiceId không thay scope. Không PII khách hàng, IDs quản trị hay secret. Response private/no-store. Frontend giữ token trong bộ nhớ, không đặt query URL hoặc localStorage.
- `GET /api/payments/display?image=1` cùng Bearer → chỉ QR BANK_QR liên quan. Request SePay không hiển thị tài khoản/QR thủ công khác payee. Không có quyền truy cập image khác.
- `DELETE /api/payments/display` session + PAYMENTS_MANAGE, cùng Origin, `{invoiceId}` → revoke mọi display token của invoice. Bearer không thể thay payment status hoặc quản trị cấu hình. Các HTTP methods khác không được export.

## Images và thumbnails

- Hosting hiện `r2:null`: dùng D1 BLOB + metadata, persisted như D1; không dùng filesystem Worker tạm hoặc base64 snapshot. Khi cấu hình R2 binding `BUCKET`, originals dùng private R2 + D1 metadata. Chưa có R2 thật để smoke-test.
- `POST /api/images?purpose=PRODUCT&productId=<id>[&replaceId=<old-id>]`: PRODUCTS_MANAGE. Raw bytes, Content-Type chính xác `image/png|image/jpeg|image/webp`; không multipart/base64. BANK_QR dùng `purpose=BANK_QR`, chỉ ADMIN; upload QR mới rồi PUT settings để thay thế.
- Trả 201 `{id,purpose,productId,mimeType,byteLength,width,height,url}`. Server sinh ID/key, không nhận đường dẫn object từ client.
- Giới hạn original 256KiB, tối đa 2048×2048/4.194.304 pixels, toàn kho gồm soft-deleted/thumbnail 16MiB. Validate signature, MIME, PNG CRC/chunk bounds, JPEG marker/dimensions/end marker, WebP RIFF/chunk/dimensions; từ chối SVG/HTML, truncated hoặc header giả. Không claim có antivirus hay full codec decoding trong Worker.
- `PUT /api/images/:id/thumbnail`: cùng quyền asset, raw bytes đã resize/nén; ≤64KiB/512×512 và cùng validation. Backend lưu thumbnail riêng; lỗi thay thumbnail giữ ảnh trước. Frontend Phase 2 dùng canvas/codec để resize và nén trước upload. Backend không chạy native sharp/ImageMagick trong Worker.
- `GET /api/images` trả tối đa 500 product image metadata, không bytes; cần PRODUCTS_MANAGE hoặc ORDERS_MANAGE. Teammate có thể dùng độc lập, không cần sửa snapshot/UI hiện tại.
- `GET /api/images/:id[?variant=thumbnail]` cần quyền product/order cho ảnh product, PAYMENTS_MANAGE cho QR; thumbnail chưa có thì trả original. Header MIME cố định, nosniff, CSP sandbox, same-origin resource policy, private/no-store.
- `DELETE /api/images/:id`: cùng quyền ghi; QR thuộc version cấu hình không được xóa, không overwrite arbitrary IDs. Product replacement soft-delete old metadata trong batch sau validation; vẫn có thể purge old ID bằng DELETE. Product cũ không có ảnh vẫn hoạt động.
- R2 dùng durable cleanup intent trước put, xóa intent cùng commit metadata. Upload/metadata failure giữ ảnh cũ; object không có metadata không được phục vụ. `POST /api/images/cleanup` chỉ ADMIN retry tối đa 50 queued objects đã quá 1 giờ và không có metadata. R2 delete thất bại giữ queue. Không giả định bucket/list quyền đã có.
