(() => {
    "use strict";

    // Conditional Popover polyfill cho trình duyệt cũ chưa hỗ trợ Native Popover API
    if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
        import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
    }

    const CONFIG = window.APP_CONFIG || {
        SUPPORT_API_URL: "http://localhost:5000",
        NOTIFICATION_HUB_URL: "http://localhost:5001/hubs/notifications"
    };

    // Ánh xạ Enum khớp với Contracts (.NET System.Text.Json mặc định serialize Enum dạng số 1..4)
    const PRIORITY_MAP = { 1: "Low", 2: "Medium", 3: "High", 4: "Urgent" };
    const PRIORITY_TO_INT = { Low: 1, Medium: 2, High: 3, Urgent: 4 };
    const STATUS_MAP = { 1: "New", 2: "Assigned", 3: "InProgress", 4: "Resolved" };
    const STATUS_TO_INT = { New: 1, Assigned: 2, InProgress: 3, Resolved: 4 };

    function normalizePriority(val) {
        if (typeof val === "number") return PRIORITY_MAP[val] || String(val);
        return PRIORITY_MAP[Number(val)] || val || "Medium";
    }

    function normalizeStatus(val) {
        if (typeof val === "number") return STATUS_MAP[val] || String(val);
        return STATUS_MAP[Number(val)] || val || "New";
    }

    function formatDateTime(isoString) {
        if (!isoString) return "—";
        return new Date(isoString).toLocaleString("vi-VN");
    }

    // Trạng thái ứng dụng
    let activeUserId = "customer_01";
    let hubConnection = null;
    let currentOpenTicketId = null;

    // DOM Elements
    const activeUserInput = document.getElementById("active-user-input");
    const applyUserBtn = document.getElementById("apply-user-btn");
    const signalrStatusEl = document.getElementById("signalr-status");
    const createForm = document.getElementById("create-ticket-form");
    const ticketUserIdInput = document.getElementById("ticket-user-id");
    const formFeedback = document.getElementById("form-feedback");
    const filterScope = document.getElementById("filter-scope");
    const filterStatus = document.getElementById("filter-status");
    const filterPriority = document.getElementById("filter-priority");
    const refreshBtn = document.getElementById("refresh-btn");
    const ticketsTbody = document.getElementById("tickets-tbody");
    const detailDialog = document.getElementById("ticket-detail-dialog");
    const closeDialogBtn = document.getElementById("close-dialog-btn");
    const dialogBody = document.getElementById("dialog-body");
    const toastContainer = document.getElementById("toast-container");
    const srLiveRegion = document.getElementById("sr-live-region");

    // =========================================================================
    // 1. SIGNALR REALTIME CONNECTION
    // =========================================================================
    function setSignalRStatus(isConnected, label) {
        signalrStatusEl.className = `status-pill ${isConnected ? "status-connected" : "status-disconnected"}`;
        signalrStatusEl.querySelector(".status-text").textContent = label;
    }

    async function initSignalR() {
        if (typeof window.signalR === "undefined") {
            setSignalRStatus(false, "SignalR: Không tải được thư viện");
            return;
        }

        const hubUrl = `${CONFIG.NOTIFICATION_HUB_URL}?userId=${encodeURIComponent(activeUserId)}`;
        hubConnection = new window.signalR.HubConnectionBuilder()
            .withUrl(hubUrl, { withCredentials: true })
            .withAutomaticReconnect([0, 2000, 5000, 10000])
            .build();

        // Lắng nghe sự kiện từ NotificationService
        hubConnection.on("ReceiveTicketNotification", async (event) => {
            const oldStatus = normalizeStatus(event.oldStatus);
            const newStatus = normalizeStatus(event.newStatus);
            const shortId = String(event.ticketId).slice(0, 8);
            const agentInfo = event.assignedTo ? ` • Nhân viên: ${event.assignedTo} (${event.assignedGroup || ""})` : "";

            showToast(
                `Ticket #${shortId}: ${oldStatus} ➔ ${newStatus}`,
                `${event.reason || "Trạng thái yêu cầu đã được cập nhật"}${agentInfo}`
            );

            await loadTickets();
            if (detailDialog.open && currentOpenTicketId === event.ticketId) {
                await openTicketDetail(event.ticketId, false);
            }
        });

        hubConnection.onreconnecting(() => setSignalRStatus(false, "SignalR: Đang kết nối lại..."));
        hubConnection.onreconnected(async () => {
            setSignalRStatus(true, `SignalR: Đã kết nối (${activeUserId})`);
            await hubConnection.invoke("JoinUserGroup", activeUserId).catch(() => {});
        });
        hubConnection.onclose(() => setSignalRStatus(false, "SignalR: Ngắt kết nối"));

        try {
            await hubConnection.start();
            setSignalRStatus(true, `SignalR: Đã kết nối (${activeUserId})`);
        } catch (err) {
            setSignalRStatus(false, "SignalR: Chưa kết nối được");
            console.error("Lỗi kết nối SignalR:", err);
        }
    }

    async function switchActiveUser() {
        const nextUser = activeUserInput.value.trim();
        if (!nextUser) {
            showToast("Cảnh báo", "Vui lòng nhập User ID hợp lệ.");
            return;
        }

        const prevUser = activeUserId;
        activeUserId = nextUser;
        ticketUserIdInput.value = activeUserId;

        if (hubConnection && hubConnection.state === window.signalR.HubConnectionState.Connected) {
            try {
                if (prevUser && prevUser !== activeUserId) {
                    await hubConnection.invoke("LeaveUserGroup", prevUser);
                }
                await hubConnection.invoke("JoinUserGroup", activeUserId);
                setSignalRStatus(true, `SignalR: Đã kết nối (${activeUserId})`);
                showToast("Đã chuyển User", `Đang lắng nghe thông báo cho '${activeUserId}'.`);
            } catch (err) {
                console.error("Lỗi chuyển group SignalR:", err);
            }
        } else {
            await initSignalR();
        }

        await loadTickets();
    }

    // =========================================================================
    // 2. TOAST NOTIFICATIONS (NATIVE POPOVER API)
    // =========================================================================
    function showToast(title, message) {
        const toast = document.createElement("div");
        toast.className = "toast";
        toast.setAttribute("popover", "manual");

        const content = document.createElement("div");
        const titleEl = document.createElement("div");
        titleEl.className = "toast-title";
        titleEl.textContent = title;

        const msgEl = document.createElement("div");
        msgEl.className = "toast-message";
        msgEl.textContent = message;

        content.append(titleEl, msgEl);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "btn-icon";
        closeBtn.setAttribute("aria-label", "Đóng thông báo");
        closeBtn.textContent = "✕";
        closeBtn.addEventListener("click", () => dismissToast(toast));

        toast.append(content, closeBtn);
        toastContainer.appendChild(toast);

        if (typeof toast.showPopover === "function") {
            toast.showPopover();
        } else {
            toast.classList.add(":popover-open");
        }

        // Thông báo cho trình đọc màn hình
        srLiveRegion.textContent = `${title}. ${message}`;

        // Tự ẩn sau 7 giây nếu người dùng không hover/focus bên trong
        const timer = setTimeout(() => {
            if (!toast.contains(document.activeElement)) {
                dismissToast(toast);
            }
        }, 7000);
        toast.dataset.timerId = String(timer);
    }

    function dismissToast(toast) {
        if (toast.dataset.timerId) {
            clearTimeout(Number(toast.dataset.timerId));
        }
        if (typeof toast.hidePopover === "function") {
            try { toast.hidePopover(); } catch {}
        }
        toast.remove();
    }

    // =========================================================================
    // 3. REST API CALLS (SUPPORT API)
    // =========================================================================
    async function loadTickets() {
        try {
            let url;
            const scope = filterScope.value;
            const statusFilter = filterStatus.value;
            const priorityFilter = filterPriority.value;

            if (scope === "mine") {
                url = `${CONFIG.SUPPORT_API_URL}/users/${encodeURIComponent(activeUserId)}/tickets`;
            } else {
                const params = new URLSearchParams();
                if (statusFilter) params.set("status", statusFilter);
                if (priorityFilter) params.set("priority", priorityFilter);
                const qs = params.toString();
                url = `${CONFIG.SUPPORT_API_URL}/tickets${qs ? `?${qs}` : ""}`;
            }

            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            let tickets = await res.json();

            // Áp dụng lọc phụ ở client khi xem theo scope "mine"
            if (scope === "mine") {
                if (statusFilter) tickets = tickets.filter((t) => normalizeStatus(t.status) === statusFilter);
                if (priorityFilter) tickets = tickets.filter((t) => normalizePriority(t.priority) === priorityFilter);
            }

            renderTicketsTable(tickets);
        } catch (err) {
            ticketsTbody.innerHTML = "";
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 7;
            td.className = "empty-cell";
            td.textContent = `Không thể tải danh sách từ Support API (${CONFIG.SUPPORT_API_URL}). Hãy kiểm tra service đã chạy chưa.`;
            tr.appendChild(td);
            ticketsTbody.appendChild(tr);
            console.error("Lỗi loadTickets:", err);
        }
    }

    function renderTicketsTable(tickets) {
        ticketsTbody.innerHTML = "";

        if (!tickets || tickets.length === 0) {
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 7;
            td.className = "empty-cell";
            td.textContent = "Chưa có yêu cầu hỗ trợ nào phù hợp bộ lọc.";
            tr.appendChild(td);
            ticketsTbody.appendChild(tr);
            return;
        }

        for (const t of tickets) {
            const priority = normalizePriority(t.priority);
            const status = normalizeStatus(t.status);

            const tr = document.createElement("tr");

            // Cột 1: Tiêu đề / ID (dùng th cho sticky row header)
            const th = document.createElement("th");
            th.textContent = t.title;
            const idSpan = document.createElement("span");
            idSpan.className = "ticket-id";
            idSpan.textContent = `#${String(t.id).slice(0, 8)}`;
            th.appendChild(idSpan);

            // Cột 2: Khách hàng
            const tdUser = document.createElement("td");
            tdUser.textContent = t.userId;

            // Cột 3: Ưu tiên
            const tdPriority = document.createElement("td");
            const pBadge = document.createElement("span");
            pBadge.className = `badge priority-${priority}`;
            pBadge.textContent = priority;
            tdPriority.appendChild(pBadge);

            // Cột 4: Trạng thái
            const tdStatus = document.createElement("td");
            const sBadge = document.createElement("span");
            sBadge.className = `badge status-${status}`;
            sBadge.textContent = status;
            tdStatus.appendChild(sBadge);

            // Cột 5: Nhân viên / Nhóm
            const tdAssign = document.createElement("td");
            tdAssign.textContent = t.assignedTo ? `${t.assignedTo} (${t.assignedGroup || ""})` : "Đang chờ phân công...";

            // Cột 6: Cập nhật
            const tdTime = document.createElement("td");
            tdTime.textContent = formatDateTime(t.updatedAt);

            // Cột 7: Thao tác
            const tdAction = document.createElement("td");
            const viewBtn = document.createElement("button");
            viewBtn.type = "button";
            viewBtn.className = "btn btn-secondary btn-sm";
            viewBtn.textContent = "Chi tiết";
            viewBtn.addEventListener("click", () => openTicketDetail(t.id, true));
            tdAction.appendChild(viewBtn);

            tr.append(th, tdUser, tdPriority, tdStatus, tdAssign, tdTime, tdAction);
            ticketsTbody.appendChild(tr);
        }
    }

    async function handleCreateTicket(e) {
        e.preventDefault();
        formFeedback.textContent = "";
        formFeedback.className = "form-feedback";

        const formData = new FormData(createForm);
        const userId = String(formData.get("userId") || "").trim();
        const title = String(formData.get("title") || "").trim();
        const description = String(formData.get("description") || "").trim();
        const priorityName = String(formData.get("priority") || "Medium");

        if (!userId || !title || !description) {
            formFeedback.textContent = "Vui lòng điền đầy đủ Mã khách hàng, Tiêu đề và Mô tả.";
            formFeedback.classList.add("error");
            return;
        }

        const submitBtn = document.getElementById("submit-ticket-btn");
        submitBtn.disabled = true;

        try {
            const res = await fetch(`${CONFIG.SUPPORT_API_URL}/tickets`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    userId,
                    title,
                    description,
                    priority: PRIORITY_TO_INT[priorityName] || 2
                })
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || `Lỗi HTTP ${res.status}`);
            }

            formFeedback.textContent = `Đã tạo Ticket #${String(data.id).slice(0, 8)} (Trạng thái: New). Worker đang phân công...`;
            formFeedback.classList.add("success");
            createForm.querySelector("#ticket-title").value = "";
            createForm.querySelector("#ticket-description").value = "";

            await loadTickets();
        } catch (err) {
            formFeedback.textContent = `Không thể tạo ticket: ${err.message}`;
            formFeedback.classList.add("error");
        } finally {
            submitBtn.disabled = false;
        }
    }

    // =========================================================================
    // 4. MODAL CHI TIẾT & STATE MACHINE TRANSITION
    // =========================================================================
    async function openTicketDetail(ticketId, shouldShowModal = true) {
        currentOpenTicketId = ticketId;
        dialogBody.textContent = "Đang tải chi tiết...";
        if (shouldShowModal && !detailDialog.open) {
            detailDialog.showModal();
        }

        try {
            const res = await fetch(`${CONFIG.SUPPORT_API_URL}/tickets/${ticketId}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const t = await res.json();

            const status = normalizeStatus(t.status);
            const priority = normalizePriority(t.priority);

            dialogBody.innerHTML = "";

            const titleHeading = document.createElement("h2");
            titleHeading.textContent = t.title;
            titleHeading.style.marginTop = "0";

            const descP = document.createElement("p");
            descP.textContent = t.description;

            const metaDiv = document.createElement("div");
            metaDiv.className = "detail-meta";
            metaDiv.append(
                createMetaItem("Mã Ticket", t.id),
                createMetaItem("Khách hàng", t.userId),
                createMetaItem("Mức ưu tiên", priority),
                createMetaItem("Trạng thái", status),
                createMetaItem("Nhóm xử lý", t.assignedGroup || "Chưa gán"),
                createMetaItem("Nhân viên", t.assignedTo || "Chưa gán")
            );

            dialogBody.append(titleHeading, descP, metaDiv);

            // Các nút chuyển trạng thái theo State Machine (Assigned -> InProgress -> Resolved)
            const actionBar = buildStateActionBar(t, status);
            if (actionBar) {
                dialogBody.appendChild(actionBar);
            }

            // Dòng thời gian lịch sử thay đổi
            const histTitle = document.createElement("h3");
            histTitle.textContent = "Lịch sử xử lý (TicketHistories)";
            histTitle.style.marginBottom = "0.4rem";
            dialogBody.appendChild(histTitle);

            const ul = document.createElement("ul");
            ul.className = "history-list";
            for (const h of t.histories || []) {
                const li = document.createElement("li");
                li.className = "history-item";
                const prev = h.previousStatus ? `${normalizeStatus(h.previousStatus)} ➔ ` : "";
                const next = normalizeStatus(h.newStatus);

                const strong = document.createElement("strong");
                strong.textContent = `${prev}${next}`;
                const info = document.createElement("div");
                info.textContent = `${h.reason || ""} • Bởi: ${h.changedBy} • ${formatDateTime(h.changedAt)}`;

                li.append(strong, info);
                ul.appendChild(li);
            }
            dialogBody.appendChild(ul);
        } catch (err) {
            dialogBody.textContent = `Lỗi khi tải chi tiết ticket: ${err.message}`;
        }
    }

    function createMetaItem(label, value) {
        const div = document.createElement("div");
        const strong = document.createElement("strong");
        strong.textContent = `${label}: `;
        const span = document.createElement("span");
        span.textContent = value;
        div.append(strong, span);
        return div;
    }

    function buildStateActionBar(ticket, currentStatus) {
        if (currentStatus !== "Assigned" && currentStatus !== "InProgress") {
            return null;
        }

        const bar = document.createElement("div");
        bar.className = "state-actions";

        const label = document.createElement("strong");
        label.textContent = "Chuyển trạng thái (State Machine):";
        bar.appendChild(label);

        if (currentStatus === "Assigned") {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn btn-primary btn-sm";
            btn.textContent = "Bắt đầu xử lý (InProgress)";
            btn.addEventListener("click", () =>
                updateTicketStatus(ticket.id, "InProgress", ticket.assignedTo || "SupportStaff", "Nhân viên bắt đầu tiếp nhận xử lý")
            );
            bar.appendChild(btn);
        } else if (currentStatus === "InProgress") {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn btn-primary btn-sm";
            btn.textContent = "Hoàn thành (Resolved)";
            btn.addEventListener("click", () =>
                updateTicketStatus(ticket.id, "Resolved", ticket.assignedTo || "SupportStaff", "Đã giải quyết xong yêu cầu hỗ trợ")
            );
            bar.appendChild(btn);
        }

        return bar;
    }

    async function updateTicketStatus(ticketId, newStatusName, changedBy, reason) {
        try {
            const res = await fetch(`${CONFIG.SUPPORT_API_URL}/tickets/${ticketId}/status`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    newStatus: STATUS_TO_INT[newStatusName],
                    changedBy,
                    reason
                })
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || `HTTP ${res.status}`);
            }

            await loadTickets();
            await openTicketDetail(ticketId, false);
        } catch (err) {
            showToast("Lỗi chuyển trạng thái", err.message);
        }
    }

    // =========================================================================
    // 5. SỰ KIỆN & KHỞI CHẠY
    // =========================================================================
    createForm.addEventListener("submit", handleCreateTicket);
    applyUserBtn.addEventListener("click", switchActiveUser);
    refreshBtn.addEventListener("click", loadTickets);
    filterScope.addEventListener("change", loadTickets);
    filterStatus.addEventListener("change", loadTickets);
    filterPriority.addEventListener("change", loadTickets);

    closeDialogBtn.addEventListener("click", () => detailDialog.close());
    detailDialog.addEventListener("close", () => {
        detailDialog.returnValue = "";
        currentOpenTicketId = null;
    });

    // Fallback light-dismiss cho trình duyệt chưa hỗ trợ <dialog closedby="any">
    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const isOutside = (e, dialog) => {
            const r = dialog.getBoundingClientRect();
            return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        detailDialog.addEventListener("pointerdown", (e) => {
            pressedOutside = isOutside(e, detailDialog);
        });
        detailDialog.addEventListener("pointerup", (e) => {
            if (pressedOutside && isOutside(e, detailDialog)) {
                detailDialog.close();
            }
        });
    }

    // Khởi chạy ban đầu
    loadTickets();
    initSignalR();
})();
