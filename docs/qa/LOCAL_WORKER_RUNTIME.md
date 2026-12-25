# Worker BidaFlow trên Windows

Xem [hướng dẫn chạy và dừng](../handover/sepay/02-SETUP-AND-RUN.md) và [bảo mật](../handover/sepay/06-SECURITY-AND-CONFIGURATION.md). Chạy từ gốc repo, dùng .dev.vars gốc. Worker kiểm tra định dạng khóa 32 byte Base64 và phiên bản. Cần kiểm tra giải mã bằng phiên Admin sau khởi động.

Mặc định cũ dùng docs/qa/evidence/sepay-final-acceptance-20261224/latest-build-reconcile/server/wrangler.json và docs/qa/evidence/demo-seed-20261223/disposable-wrangler-state-v4. Hai thư mục không được phân phối qua Git. Đặt BIDAFLOW_WORKER_ARTIFACT và BIDAFLOW_LOCAL_D1_STATE theo hướng dẫn trên để chọn đúng bản build và dữ liệu. Tuyệt đối không tạo D1 rỗng thay dữ liệu sự cố.

Giữ cửa sổ PowerShell riêng đang chạy Wrangler trên 127.0.0.1:5190. Script kiểm tra cây tiến trình trước khi dừng. Tunnel được quản lý riêng. PID, log và cấu hình Wrangler cục bộ nằm trong docs/qa/evidence/local-worker-runtime/, không chia sẻ nội dung thô.
