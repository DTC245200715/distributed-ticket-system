# Hệ Thống Hỗ Trợ Yêu Cầu Khách Hàng (Customer Support Ticket System)

> **Học phần:** Phát triển ứng dụng phân tán  
> **Đề tài số 07:** Hệ thống hỗ trợ yêu cầu khách hàng  
> **Nền tảng:** .NET 10 (ASP.NET Core Minimal API, Background Worker), RabbitMQ, SignalR, PostgreSQL, Nginx, Docker Compose.

---

## 1. Giới thiệu tổng quan

Hệ thống tiếp nhận và xử lý yêu cầu hỗ trợ khách hàng theo kiến trúc hướng sự kiện (Event-Driven Microservices):
- **Support API:** Tiếp nhận yêu cầu (REST API), lưu trữ cơ sở dữ liệu PostgreSQL và đẩy sự kiện vào RabbitMQ Message Broker.
- **Assignment Worker:** Lắng nghe hàng đợi `ticket.creation.queue`, tự động gán nhóm và nhân viên xử lý theo quy tắc ưu tiên (Priority) kết hợp vòng tròn (Round-Robin), cập nhật trạng thái `Assigned` trong Transaction (kèm kiểm soát Idempotency & Optimistic Concurrency) và phát sự kiện `ticket.status.changed`.
- **Notification Service:** Tiêu thụ sự kiện thay đổi trạng thái từ RabbitMQ (`ticket.notification.queue`) và đẩy thông báo tức thời (realtime) đến trình duyệt khách hàng thông qua **SignalR Hub** (`/hubs/notifications`) theo nhóm người dùng (`userId`).
- **Web Client:** Ứng dụng web tĩnh (HTML5/CSS3/Vanilla JS) phục vụ qua Nginx, kết nối REST API và nhận thông báo thời gian thực qua SignalR JS client.

---

## 2. Kiến trúc luồng dữ liệu & RabbitMQ Topology

```text
Client Web (HTML/JS)
  |-- (1) REST API (POST /tickets) ---------> Support API
  |                                                |-- (2) Ghi DB (Status: New) -> PostgreSQL
  |                                                |-- (3) Publish (ticket.created) -> RabbitMQ
  |                                                                                      |
  |                                                        Assignment Worker <-----------+
  |                                                            |-- (4) Gán nhân viên, đổi Status: Assigned -> PostgreSQL
  |                                                            |-- (5) Publish (ticket.status.changed) -> RabbitMQ
  |                                                                                                          |
  |                                                        Notification Service <----------------------------+
  |<-- (6) Push Realtime (SignalR WebSocket) ------------------+
```

### RabbitMQ Topology
- **Exchange chính:** `ticket.exchange` (kiểu `topic`, `durable = true`).
- **Hàng đợi xử lý tạo ticket:** `ticket.creation.queue` (bind routing key `ticket.created`, `durable = true`).
- **Hàng đợi thông báo:** `ticket.notification.queue` (bind routing key `ticket.status.changed`, `durable = true`).
- **Hàng đợi cách ly lỗi (DLQ):** `ticket.creation.dlq` và `ticket.notification.dlq` bind vào Dead-Letter Exchange `ticket.dlx` (lưu các message hỏng hoặc thất bại sau 3 lần retry).

---

## 3. Cấu trúc thư mục

- `/docs`: Tài liệu thiết kế hệ thống (`design.md`).
- `/src/Contracts`: Định nghĩa các sự kiện (Event), Enum và hằng số dùng chung.
- `/src/SupportApi`: Service Web Minimal API tiếp nhận và quản lý ticket (`Dockerfile`).
- `/src/AssignmentWorker`: Background Service tự động phân loại và phân công ticket (`Dockerfile`).
- `/src/NotificationService`: Service nhận sự kiện và phân phối thông báo realtime qua SignalR (`Dockerfile`).
- `/src/Client`: Giao diện Web tĩnh phục vụ bởi Nginx (`Dockerfile`, `nginx.conf`, `config.js`).
- `/tests/DistributedTicketSystem.AssignmentWorker.Tests`: Dự án Unit Test & Integration Test cho Assignment Worker.
- `/tests/DistributedTicketSystem.NotificationService.Tests`: Dự án Unit Test cho Notification Service.
- `docker-compose.yml`: Script khởi chạy toàn bộ 6 container bằng 1 lệnh duy nhất.
- `.env.example`: Biến môi trường mẫu.

---

## 4. Hướng dẫn cài đặt, chạy thử và kiểm thử

### 4.1. Yêu cầu môi trường
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [.NET 10 SDK](https://dotnet.microsoft.com/) *(chỉ cần nếu chạy thủ công từng service hoặc chạy `dotnet test`)*

### 4.2. Khởi chạy toàn bộ hệ thống bằng 1 lệnh (Docker Compose — Khuyên dùng)
```powershell
docker compose up --build -d
```
Sau khi 6 container khởi động xong, truy cập:
- **Web Client (Giao diện chính):** [http://localhost:3000](http://localhost:3000)
- **Support API (Health Check):** [http://localhost:5000/health](http://localhost:5000/health)
- **Notification Service (Health Check):** [http://localhost:5001/health](http://localhost:5001/health)
- **RabbitMQ Management UI:** [http://localhost:15672](http://localhost:15672) (Tài khoản: `guest` / Mật khẩu: `guest`)

Để dừng hệ thống:
```powershell
docker compose down
```

### 4.3. Chạy từng Microservice thủ công (Chế độ Development)
Khởi chạy hạ tầng PostgreSQL & RabbitMQ:
```powershell
docker compose up -d postgres rabbitmq
```
Mở 3 cửa sổ Terminal riêng biệt để chạy độc lập từng service:
- **Terminal 1 — Support API (`http://localhost:5000`):**
  ```powershell
  dotnet run --project src/SupportApi/DistributedTicketSystem.SupportApi.csproj
  ```
- **Terminal 2 — Assignment Worker:**
  ```powershell
  dotnet run --project src/AssignmentWorker/DistributedTicketSystem.AssignmentWorker.csproj
  ```
- **Terminal 3 — Notification Service (`http://localhost:5001`):**
  ```powershell
  dotnet run --project src/NotificationService/DistributedTicketSystem.NotificationService.csproj
  ```

### 4.4. Kiểm thử tự động (Unit Test & Integration Test)
Chạy toàn bộ 18 test cases của Solution (thuật toán Priority + Round-Robin, đa luồng, Transaction DB và SignalR Hub/Dispatcher):
```powershell
dotnet test src/DistributedTicketSystem.sln
```
