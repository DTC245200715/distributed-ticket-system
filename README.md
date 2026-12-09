# Hệ Thống Hỗ Trợ Yêu Cầu Khách Hàng (Customer Support Ticket System)

> **Học phần:** Phát triển ứng dụng phân tán  
> **Đề tài số 07:** Hệ thống hỗ trợ yêu cầu khách hàng  
> **Nền tảng:** .NET 10 (ASP.NET Core Minimal API, Background Worker), RabbitMQ, SignalR, PostgreSQL, Nginx, Docker Compose.

---

## 1. Giới thiệu tổng quan

Hệ thống tiếp nhận và xử lý yêu cầu hỗ trợ khách hàng theo kiến trúc hướng sự kiện (**Event-Driven Microservices**):
- **Support API:** Tiếp nhận yêu cầu (REST Minimal API), lưu trữ cơ sở dữ liệu PostgreSQL và đẩy sự kiện vào RabbitMQ Message Broker.
- **Assignment Worker:** Lắng nghe hàng đợi `ticket.creation.queue`, tự động gán nhóm và nhân viên xử lý theo quy tắc ưu tiên (**Priority**) kết hợp vòng tròn (**Round-Robin**), cập nhật trạng thái `Assigned` trong Transaction (kèm kiểm soát Idempotency & Optimistic Concurrency) và phát sự kiện `ticket.status.changed`.
- **Notification Service:** Tiêu thụ sự kiện thay đổi trạng thái từ RabbitMQ (`ticket.notification.queue`) và đẩy thông báo tức thời (realtime) đến trình duyệt khách hàng thông qua **SignalR Hub** (`/hubs/notifications`) theo nhóm người dùng (`userId`).
- **Web Client:** Ứng dụng web tĩnh (HTML5/CSS3/Vanilla JS) phục vụ qua Nginx, kết nối REST API và nhận thông báo thời gian thực qua SignalR JS client.

---

## 2. Bảng truy vết yêu cầu (Traceability Matrix)

| STT | Chức năng / Yêu cầu đề tài | Thành phần đảm nhiệm | Giao thức / Cơ chế |
|:---|:---|:---|:---|
| 1 | Tạo yêu cầu hỗ trợ mới | **Support API** (`POST /tickets`), **Web Client** (Form tạo) | HTTP POST / REST |
| 2 | Tra cứu danh sách và chi tiết yêu cầu | **Support API** (`GET /tickets`, `GET /tickets/{id}`, `GET /users/{userId}/tickets`), **Web Client** | HTTP GET / REST |
| 3 | Đưa yêu cầu mới vào queue phân loại | **Support API** (Publisher) -> **RabbitMQ** (`ticket.exchange`) | AMQP (Durable Queue, Persistent Message) |
| 4 | Worker gán nhóm/nhân viên theo quy tắc | **Assignment Worker** (Consumer) | AMQP Manual Ack, Priority + Round-Robin |
| 5 | Cập nhật trạng thái hợp lệ (`New -> Assigned -> InProgress -> Resolved`) | **Support API** (`PATCH /tickets/{id}/status`), **Assignment Worker** (`New -> Assigned`) | State Machine Validation (EF Core -> PostgreSQL) |
| 6 | Phát sự kiện khi trạng thái/người xử lý thay đổi | **Support API** & **Assignment Worker** -> **RabbitMQ** | Event Publishing (`ticket.status.changed`) |
| 7 | Gửi thông báo realtime cho client liên quan | **Notification Service** (RabbitMQ Consumer -> SignalR Hub) -> **Web Client** (SignalR JS) | WebSockets / SSE qua SignalR Hub (theo Group `userId`) |
| 8 | Lưu lịch sử thay đổi của yêu cầu | **PostgreSQL** (`TicketHistories`), **Support API**, **Assignment Worker** | EF Core DbContext Transaction |

---

## 3. Kiến trúc hệ thống tổng thể

```mermaid
flowchart TB
    subgraph Browser["Trình duyệt Client (Host OS: http://localhost:3000)"]
        ClientApp["Client Web (HTML5/CSS3/Vanilla JS + SignalR Client)"]
    end

    subgraph DockerNet["Mạng Docker nội bộ (app-network)"]
        subgraph WebLayer["Web / Gateway Layer"]
            Nginx["Nginx Static Server\n(Port 3000:80)"]
        end

        subgraph CoreServices["Microservices"]
            SupportApi["Support API (.NET 10 Minimal API)\n(Port 5000:8080)"]
            Worker["Assignment Worker (.NET 10 Background Worker)"]
            NotificationSvc["Notification Service (.NET 10 Minimal API + SignalR)\n(Port 5001:8080)"]
        end

        subgraph Middleware["Hạ tầng trung gian (Middleware)"]
            RabbitMQ[("RabbitMQ Broker\n(Port 5672, Mgmt: 15672)")]
            Postgres[("PostgreSQL Database\n(Port 5432)")]
        end
    end

    ClientApp -->|"1. Tải static file"| Nginx
    ClientApp -->|"2. REST API: GET, POST, PATCH"| SupportApi
    ClientApp <-->|"3. SignalR WebSockets (withCredentials)"| NotificationSvc

    SupportApi -->|"Ghi dữ liệu ticket & history ban đầu"| Postgres
    SupportApi -->|"Publish: ticket.created"| RabbitMQ

    RabbitMQ -->|"Consume: ticket.created (Manual Ack)"| Worker
    Worker -->|"Gán nhóm/nhân viên, đổi sang Assigned, ghi history"| Postgres
    Worker -->|"Publish: ticket.status.changed"| RabbitMQ

    SupportApi -->|"Publish: ticket.status.changed khi user PATCH"| RabbitMQ

    RabbitMQ -->|"Consume: ticket.status.changed"| NotificationSvc
    NotificationSvc -->|"Push realtime theo group userId"| ClientApp

    classDef client fill:#e1f5fe,stroke:#0288d1,stroke-width:2px;
    classDef service fill:#e8f5e9,stroke:#388e3c,stroke-width:2px;
    classDef infra fill:#fff3e0,stroke:#f57c00,stroke-width:2px;
    class ClientApp client;
    class SupportApi,Worker,NotificationSvc,Nginx service;
    class RabbitMQ,Postgres infra;
```

---

## 4. Thiết kế Message & Sự kiện (RabbitMQ)

### 4.1. Topology RabbitMQ
- **Exchange chính:** `ticket.exchange` (kiểu `topic`, `durable = true`)
- **Dead-Letter Exchange:** `ticket.dlx` (kiểu `direct`, `durable = true`)

| Queue Name | Exchange & Routing Key | Mục đích | Consumer | Cấu hình độ bền |
|:---|:---|:---|:---|:---|
| `ticket.creation.queue` | `ticket.exchange` (`ticket.created`) | Hàng đợi tiếp nhận ticket mới để phân công | **Assignment Worker** | `durable = true`, QoS `prefetch=10`, Manual Ack |
| `ticket.notification.queue` | `ticket.exchange` (`ticket.status.changed`) | Hàng đợi sự kiện đổi trạng thái để phát thông báo | **Notification Service** | `durable = true`, QoS `prefetch=10`, Manual Ack |
| `ticket.creation.dlq` | `ticket.dlx` (`ticket.creation.deadletter`) | Cách ly message lỗi của Worker sau 3 lần retry | Quản trị viên | `durable = true` |
| `ticket.notification.dlq` | `ticket.dlx` (`ticket.notification.deadletter`) | Cách ly message lỗi của Notification sau 3 lần retry | Quản trị viên | `durable = true` |

### 4.2. Cấu trúc Message Payload (`src/Contracts`)

#### a) `TicketCreatedEvent` (routing key: `ticket.created`)
```json
{
  "eventId": "b6a8df80-a614-4dc4-8da0-cf8a0026e632",
  "ticketId": "6c2017fc-ff6b-4e1b-b467-f3165b4033b0",
  "userId": "customer_01",
  "title": "Không thể thanh toán đơn hàng",
  "description": "Lỗi 500 khi nhấn nút thanh toán tại bước kiểm tra thẻ tín dụng",
  "priority": 4,
  "createdAt": "2026-11-13T10:30:00Z",
  "correlationId": "corr-1731493800-001"
}
```

#### b) `TicketStatusChangedEvent` (routing key: `ticket.status.changed`)
```json
{
  "eventId": "f781a7b4-3652-45e0-94a2-15f77864ce1a",
  "ticketId": "6c2017fc-ff6b-4e1b-b467-f3165b4033b0",
  "userId": "customer_01",
  "oldStatus": 1,
  "newStatus": 2,
  "assignedTo": "agent_hoang",
  "assignedGroup": "L3_Critical_Support",
  "reason": "Tự động phân công theo quy tắc Priority + Round-Robin",
  "changedBy": "AssignmentWorker",
  "changedAt": "2026-11-13T10:30:02Z",
  "correlationId": "corr-1731493800-001"
}
```
*(Ghi chú: Enum `TicketPriority`: `1=Low, 2=Medium, 3=High, 4=Urgent`; `TicketStatus`: `1=New, 2=Assigned, 3=InProgress, 4=Resolved`).*

---

## 5. Thiết kế Cơ sở dữ liệu (PostgreSQL)

```mermaid
erDiagram
    TICKETS ||--o{ TICKET_HISTORIES : "has histories"
    TICKETS {
        uuid Id PK
        string UserId "Khách hàng gửi yêu cầu"
        string Title "Tiêu đề yêu cầu"
        string Description "Mô tả chi tiết"
        string Priority "Low | Medium | High | Urgent"
        string Status "New | Assigned | InProgress | Resolved"
        string AssignedTo "Nhân viên xử lý (nullable)"
        string AssignedGroup "Nhóm xử lý (nullable)"
        timestamptz CreatedAt "Thời điểm tạo"
        timestamptz UpdatedAt "Thời điểm cập nhật cuối"
        uint Version "Khóa lạc quan (PostgreSQL xmin)"
    }
    TICKET_HISTORIES {
        uuid Id PK
        uuid TicketId FK "Khóa ngoại tham chiếu Tickets"
        string PreviousStatus "Trạng thái trước đó (nullable)"
        string NewStatus "Trạng thái mới"
        string AssignedTo "Nhân viên xử lý tại thời điểm ghi"
        string AssignedGroup "Nhóm xử lý tại thời điểm ghi"
        string ChangedBy "Tác nhân thay đổi (User hoặc Worker)"
        string Reason "Lý do thay đổi"
        timestamptz ChangedAt "Thời điểm thay đổi"
    }
```

---

## 6. Mô hình chuyển trạng thái (State Machine) & Quy tắc phân công

### 6.1. State Machine (`TicketStateMachine`)

```mermaid
stateDiagram-v2
    [*] --> New : POST /tickets (API lưu DB & bắn event)
    New --> Assigned : Assignment Worker tự động gán
    Assigned --> InProgress : Nhân viên bắt đầu xử lý (PATCH /status)
    InProgress --> Resolved : Hoàn thành xử lý (PATCH /status)
    Resolved --> [*]

    note right of New
      Quy tắc hợp lệ:
      - Không được nhảy từ New sang InProgress hoặc Resolved
      - Không được nhảy từ Assigned sang Resolved
      - Trạng thái Resolved là trạng thái kết thúc
    end note
```

### 6.2. Quy tắc phân công của Assignment Worker (Priority + Round-Robin)
1. **Phân nhóm theo mức độ ưu tiên (`Priority`)**:
   - `Urgent`: Nhóm `L3_Critical_Support` (`agent_hoang`, `agent_dung`)
   - `High`: Nhóm `L2_Senior_Support` (`agent_lan`, `agent_minh`)
   - `Medium` & `Low`: Nhóm `L1_Helpdesk_Support` (`agent_an`, `agent_binh`, `agent_chi`)
2. **Xoay vòng an toàn đa luồng & Khả năng chịu lỗi:**
   - Sử dụng chỉ lệnh nguyên tử `Interlocked.Increment` để xoay vòng công bằng giữa các nhân viên khả dụng trong nhóm.
   - Hỗ trợ lọc nhân viên vắng mặt và tự động leo thang (Fallback) sang nhóm lân cận khi nhóm chính rỗng.
   - Bọc Transaction PostgreSQL trong `CreateExecutionStrategy().ExecuteAsync(...)`, kiểm tra Idempotency (`Status != New`) và khóa lạc quan `xmin` trước khi `BasicAckAsync` và phát `TicketStatusChangedEvent`.

---

## 7. Các biểu đồ trình tự (Sequence Diagrams)

### 7.1. Trình tự Tạo Ticket & Tự động Phân công

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Khách hàng (Client Web)
    participant API as Support API
    participant DB as PostgreSQL
    participant Broker as RabbitMQ (ticket.exchange)
    participant Worker as Assignment Worker
    participant Notif as Notification Service
    participant Hub as SignalR (NotificationHub)

    Customer->>API: POST /tickets { userId, title, description, priority }
    Note over API: Kiểm tra hợp lệ dữ liệu (Validation)
    API->>DB: INSERT Ticket (Status = 'New') & INSERT TicketHistory
    API->>Broker: Publish 'ticket.created' message (Persistent)
    API-->>Customer: 201 Created { ticketId, status: 'New', ... }

    Broker->>Worker: Deliver 'ticket.created'
    Note over Worker: Áp dụng quy tắc Priority + Round-Robin
    Worker->>DB: UPDATE Ticket (Status='Assigned', AssignedTo, AssignedGroup) & INSERT TicketHistory
    Note over Worker: DB commit thành công
    Worker->>Broker: BasicAck (Xác nhận đã xử lý xong)
    Worker->>Broker: Publish 'ticket.status.changed'

    Broker->>Notif: Deliver 'ticket.status.changed'
    Notif->>Hub: Clients.Group(userId).SendAsync("ReceiveTicketNotification", event)
    Hub-->>Customer: Realtime Toast: "Ticket của bạn đã được gán cho agent_hoang"
```

### 7.2. Trình tự Cập nhật Trạng thái (`PATCH /tickets/{id}/status`)

```mermaid
sequenceDiagram
    autonumber
    actor Staff as Nhân viên / Quản trị (Client Web)
    participant API as Support API
    participant DB as PostgreSQL
    participant Broker as RabbitMQ (ticket.exchange)
    participant Notif as Notification Service
    participant Hub as SignalR (NotificationHub)
    actor Customer as Khách hàng (Client Web)

    Staff->>API: PATCH /tickets/{id}/status { newStatus: 'InProgress', changedBy: 'agent_hoang', reason: '...' }
    Note over API: Kiểm tra tính hợp lệ của luồng chuyển trạng thái
    API->>DB: UPDATE Ticket Status & INSERT TicketHistory
    API->>Broker: Publish 'ticket.status.changed'
    API-->>Staff: 200 OK { ticketId, status: 'InProgress', ... }

    Broker->>Notif: Deliver 'ticket.status.changed'
    Notif->>Hub: Clients.Group(userId).SendAsync("ReceiveTicketNotification", event)
    Hub-->>Customer: Realtime Toast: "Ticket #123 chuyển sang trạng thái InProgress"
```

---

## 8. Danh sách API Endpoints (Support API)

1. `POST /tickets`
   - Body: `{ "userId": "string", "title": "string", "description": "string", "priority": 1|2|3|4 }`
   - Response: `201 Created`
2. `GET /tickets`
   - Query: `?status=...&priority=...`
   - Response: `200 OK [ { ticket... }, ... ]`
3. `GET /tickets/{id}`
   - Path: `id` (GUID)
   - Response: `200 OK { ticket, histories: [ ... ] }` hoặc `404 Not Found`
4. `PATCH /tickets/{id}/status`
   - Path: `id` (GUID)
   - Body: `{ "newStatus": 2|3|4, "changedBy": "string", "reason": "string" }`
   - Response: `200 OK` hoặc `400 Bad Request` (nếu sai luồng trạng thái)
5. `GET /users/{userId}/tickets`
   - Path: `userId` (string)
   - Response: `200 OK [ { ticket... }, ... ]`
6. `GET /health`
   - Kiểm tra trạng thái hoạt động của `SupportApi` (tương tự trên `NotificationService`).

---

## 9. Cấu trúc thư mục dự án

```text
/
├── src/
│   ├── DistributedTicketSystem.sln                # Solution tổng .NET 10
│   ├── .dockerignore                              # Loại trừ bin/obj khi build Docker
│   ├── Contracts/                                 # Thư viện Message, Enum & Constants dùng chung
│   ├── SupportApi/                                # ASP.NET Core Minimal API + EF Core + Dockerfile
│   ├── AssignmentWorker/                          # Background Worker Service + Dockerfile
│   ├── NotificationService/                       # ASP.NET Core Minimal API + SignalR Hub + Dockerfile
│   └── Client/                                    # Web App tĩnh (HTML5/CSS3/JS, config.js, nginx.conf, Dockerfile)
├── tests/
│   ├── DistributedTicketSystem.AssignmentWorker.Tests/     # 12 Unit & Integration tests (xUnit)
│   └── DistributedTicketSystem.NotificationService.Tests/  # 6 Unit tests cho Hub & Dispatcher (xUnit)
├── docker-compose.yml                             # Khởi chạy toàn bộ 6 container bằng 1 lệnh duy nhất
├── .env.example                                   # Mẫu biến môi trường cấu hình cổng, connection strings
├── .gitignore                                     # Chuẩn .NET, IDE, temporary files
├── .editorconfig                                  # Quy ước code style C#
└── README.md                                      # Tài liệu kiến trúc, thiết kế và hướng dẫn vận hành
```

---

## 10. Hướng dẫn cài đặt, chạy thử và kiểm thử

### 10.1. Yêu cầu môi trường
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [.NET 10 SDK](https://dotnet.microsoft.com/) *(chỉ cần nếu chạy thủ công từng service hoặc chạy `dotnet test`)*

### 10.2. Khởi chạy toàn bộ hệ thống bằng 1 lệnh (Docker Compose — Khuyên dùng)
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

### 10.3. Chạy từng Microservice thủ công (Chế độ Development)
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

### 10.4. Kiểm thử tự động (Unit Test & Integration Test)
Chạy toàn bộ 18 test cases của Solution:
```powershell
dotnet test src/DistributedTicketSystem.sln
```
