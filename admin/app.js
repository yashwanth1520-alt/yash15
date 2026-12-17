const $ = (s) => document.querySelector(s);
const money = (n) => "₹" + Number(n || 0).toFixed(2);
const escapeHtml = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let currentTheme = localStorage.getItem("rb_theme") || "light";
function applyTheme(theme) {
  currentTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", currentTheme);
  localStorage.setItem("rb_theme", currentTheme);
  const btn = $("#admThemeToggleBtn");
  if (btn) btn.textContent = currentTheme === "dark" ? "☀️ Light" : "🌙 Dark";
}
window.__toggleAdminTheme = () => applyTheme(currentTheme === "dark" ? "light" : "dark");
applyTheme(currentTheme);

const state = {
  user: null,
  dashboard: null,
  slots: { used: 0, max: 5, remaining: 5 },
  activeTab: "overview",
  reqFilter: "PENDING",
  orderSearch: "",
  productSearch: "",
  userRoleFilter: "ALL",
  pollTimer: null
};

function showToast(msg) {
  const el = $("#adminToast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.hidden = true;
  }, 4000);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch("/api" + url, { credentials: "same-origin", ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Request failed.");
  return data;
}

function bindPasswordToggles(root = document) {
  root.querySelectorAll(".pwd-toggle").forEach((btn) => {
    btn.onclick = () => {
      const input = btn.parentElement?.querySelector("input");
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
    };
  });
}

function renderHeader() {
  const hc = $("#adminHeaderControls");
  if (!hc) return;
  const themeBtn = `<button type="button" class="btn btn-outline theme-toggle-btn" id="admThemeToggleBtn">${currentTheme === "dark" ? "☀️ Light" : "🌙 Dark"}</button>`;
  if (!state.user) {
    hc.innerHTML = `${themeBtn}<a class="btn btn-outline" href="/" id="admUserLoginNav">User Login</a><a class="btn btn-outline" href="/captain/" id="admCaptainLoginNav">Captain Login</a>`;
    $("#admThemeToggleBtn").onclick = window.__toggleAdminTheme;
    return;
  }
  hc.innerHTML = `
    ${themeBtn}
    <span class="pill pill-info">Admin (${state.dashboard?.stats?.adminCount ?? state.slots.used}/${state.slots.max})</span>
    <button class="btn btn-muted" id="admRefreshBtn">Refresh</button>
    <button class="btn btn-muted" id="admLogoutBtn">Log out</button>
  `;
  $("#admThemeToggleBtn").onclick = window.__toggleAdminTheme;
  $("#admRefreshBtn").onclick = loadDashboard;
  $("#admLogoutBtn").onclick = logout;
}

async function refreshAdminSlots() {
  try {
    state.slots = await api("/auth/admin-slots");
  } catch {}
}

async function logout() {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {}
  clearInterval(state.pollTimer);
  state.user = null;
  state.dashboard = null;
  await refreshAdminSlots();
  render();
}

function renderAuth(mode = "login") {
  $("#adminBottomNav").hidden = true;
  const app = $("#adminApp");
  const isReg = mode === "register";
  const isForgot = mode === "forgot";
  const slotsFull = state.slots.remaining <= 0;

  app.innerHTML = `
    <section class="auth-shell">
      <div class="auth-brand"><img src="/logo.png" alt="RetailBridge Admin"></div>
      <div class="auth-tabs">
        <button id="admTabLogin" class="${!isReg && !isForgot ? "active" : ""}">Admin Login</button>
        <button id="admTabRegister" class="${isReg ? "active" : ""}">Create Admin</button>
      </div>
      <h2>${isForgot ? "Reset Admin Password" : isReg ? "Create Admin Account" : "Admin Portal Login"}</h2>
      <p style="color:var(--muted);font-size:13px;margin-top:4px;">
        ${
          isForgot
            ? "Verify your registered admin mobile number to receive an OTP."
            : isReg
              ? "Monitor platform sales, wholesalers, orders, and approve product uploads."
              : "Sign in with your admin mobile number and password."
        }
      </p>
      <div class="slot-banner ${slotsFull && isReg ? "full" : ""}">
        <span>Admin Account Slots</span>
        <b>${state.slots.used} / ${state.slots.max} used (${state.slots.remaining} remaining)</b>
      </div>
      <form id="adminAuthForm">
        ${
          isForgot
            ? `<div class="field"><label>Registered Mobile Number *</label>
                 <div style="display:flex;gap:8px;">
                   <input name="mobile" id="admForgotMobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required placeholder="10-digit mobile">
                   <button type="button" class="btn btn-muted" id="admSendOtpBtn" style="white-space:nowrap;">Get OTP</button>
                 </div>
               </div>
               <div id="admOtpBox"></div>
               <div id="admOtpStep" hidden>
                 <div class="field"><label>Enter 6-digit OTP *</label><input name="otp" id="admForgotOtp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></div>
                 <div class="field"><label>New Password (8+ chars) *</label><div class="pwd-wrap"><input name="new_password" id="admForgotPwd" type="password" minlength="8"><button type="button" class="pwd-toggle">Show</button></div></div>
                 <button class="btn btn-primary btn-full" type="submit">Verify OTP &amp; Log in</button>
               </div>`
            : isReg
              ? (slotsFull
                  ? `<div class="slot-banner full">All 5 admin accounts are already registered. Please log in with an existing admin account.</div>`
                  : `<div class="form-grid">
                      <div class="field"><label>Full Name *</label><input name="owner_name" required></div>
                      <div class="field"><label>Mobile Number *</label><input name="mobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required></div>
                      <div class="field full"><label>Email *</label><input name="email" type="email" required></div>
                      <div class="field full"><label>Admin UPI ID (for receiving platform fees)</label><input name="upi_id" placeholder="e.g. admin@ybl or 9876543210@paytm"></div>
                      <div class="field full"><label>Password (8+ chars) *</label><div class="pwd-wrap"><input name="password" type="password" minlength="8" required><button type="button" class="pwd-toggle">Show</button></div></div>
                    </div>
                    <button class="btn btn-primary btn-full" type="submit">Create Admin Account</button>`)
              : `<div class="field"><label>Mobile Number *</label><input name="mobile" inputmode="numeric" maxlength="10" required></div>
                 <div class="field"><label>Password *</label><div class="pwd-wrap"><input name="password" type="password" required><button type="button" class="pwd-toggle">Show</button></div></div>
                 <div class="forgot-link-row"><button type="button" class="link-btn" id="admForgotBtn">Forgot password?</button></div>
                 <button class="btn btn-primary btn-full" type="submit">Log in to Admin</button>`
        }
      </form>
      ${isForgot ? `<p style="margin-top:12px;font-size:13px;"><button type="button" class="link-btn" id="admBackLogin">← Back to Admin Login</button></p>` : ""}
    </section>
  `;

  $("#admTabLogin").onclick = () => renderAuth("login");
  $("#admTabRegister").onclick = async () => {
    await refreshAdminSlots();
    renderAuth("register");
  };
  if ($("#admForgotBtn")) $("#admForgotBtn").onclick = () => renderAuth("forgot");
  if ($("#admBackLogin")) $("#admBackLogin").onclick = () => renderAuth("login");
  bindPasswordToggles(app);

  if (isForgot) {
    $("#admSendOtpBtn").onclick = async () => {
      const mobile = $("#admForgotMobile").value.trim();
      if (!/^[6-9]\d{9}$/.test(mobile)) {
        showToast("Enter a valid 10-digit mobile number.");
        return;
      }
      $("#admSendOtpBtn").disabled = true;
      try {
        const res = await api("/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ role: "admin", mobile })
        });
        $("#admOtpBox").innerHTML = `<div class="otp-box">Account verified (${escapeHtml(res.account?.owner_name || "Admin")}). Your OTP: <strong>${escapeHtml(res.otp)}</strong><br><small>Valid for ${res.expiresInMinutes} minutes.</small></div>`;
        $("#admOtpStep").hidden = false;
        $("#admForgotOtp").required = true;
        $("#admForgotPwd").required = true;
      } catch (err) {
        $("#admOtpBox").innerHTML = "";
        showToast(err.message);
      } finally {
        $("#admSendOtpBtn").disabled = false;
      }
    };

    $("#adminAuthForm").onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      body.role = "admin";
      try {
        const res = await api("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify(body)
        });
        if (res.user?.role !== "admin") {
          window.location.replace(res.user?.role === "captain" ? "/captain/" : "/");
          return;
        }
        state.user = res.user;
        showToast(res.message);
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };
    return;
  }

  if (isReg && slotsFull) return;

  $("#adminAuthForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.role = "admin";
    try {
      const res = await api(isReg ? "/auth/register" : "/auth/login", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (res.redirectTo || (res.user && res.user.role !== "admin")) {
        showToast(res.message || "Redirecting to your portal...");
        window.location.replace(res.redirectTo || (res.user?.role === "captain" ? "/captain/" : "/"));
        return;
      }
      state.user = res.user;
      showToast(res.message);
      await loadDashboard();
    } catch (err) {
      await refreshAdminSlots();
      showToast(err.message);
    }
  };
}

function renderProductRequestCard(p) {
  const status = String(p.approval_status || "APPROVED").toUpperCase();
  const pillClass = status === "APPROVED" ? "pill-approved" : status === "REJECTED" ? "pill-rejected" : "pill-pending";
  return `
    <article class="item-card">
      <div class="item-card-top">
        <div class="prod-req-main">
          ${p.image_url ? `<img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" class="prod-thumb">` : `<div class="prod-thumb">📦</div>`}
          <div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <strong>${escapeHtml(p.name)}</strong>
              <span class="pill ${pillClass}">${escapeHtml(status)}</span>
              <span class="pill pill-info">${escapeHtml(p.category)}</span>
            </div>
            <small style="display:block;color:var(--muted);margin-top:3px;">
              Wholesaler: <b>${escapeHtml(p.wholesaler_name || "Shop")}</b> (${escapeHtml(p.wholesaler_owner || "")}${p.wholesaler_mobile ? ` · ${escapeHtml(p.wholesaler_mobile)}` : ""})
              · Shop is <b>${p.wholesaler_online ? "ONLINE" : "OFFLINE"}</b>
            </small>
            <small style="display:block;color:var(--muted);margin-top:2px;">
              Price: <b>${money(p.price)} / ${escapeHtml(p.unit)}</b> · Min Qty: ${p.min_quantity} · Stock: ${p.stock_quantity}
            </small>
            ${p.description ? `<small style="display:block;margin-top:4px;">${escapeHtml(p.description)}</small>` : ""}
            ${p.rejection_reason && status === "REJECTED" ? `<small style="display:block;color:#dc2626;margin-top:4px;">Reason: ${escapeHtml(p.rejection_reason)}</small>` : ""}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${status !== "APPROVED" ? `<button class="btn btn-approve" onclick="window.__approveProduct(${p.id})">✓ Approve</button>` : ""}
          ${status !== "REJECTED" ? `<button class="btn btn-danger" onclick="window.__rejectProduct(${p.id})">✕ Reject</button>` : ""}
        </div>
      </div>
    </article>
  `;
}

function render() {
  renderHeader();
  if (!state.user) {
    renderAuth("login");
    return;
  }
  if (!state.dashboard) {
    $("#adminApp").innerHTML = `<div class="adm-loading">Loading admin analytics...</div>`;
    return;
  }

  const { stats, categorySales = [], topWholesalers = [], pendingProducts = [], products = [], orders = [], users = [] } = state.dashboard;

  const bottomNav = $("#adminBottomNav");
  bottomNav.hidden = false;
  bottomNav.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === state.activeTab);
    b.onclick = () => {
      state.activeTab = b.dataset.tab;
      render();
    };
  });

  const badge = $("#admPendingBadge");
  badge.textContent = String(stats.pendingProducts || 0);
  badge.hidden = !stats.pendingProducts;

  const app = $("#adminApp");

  if (state.activeTab === "overview") {
    app.innerHTML = `
      <div class="status-banner">
        <div>
          <strong style="font-size:19px;">Admin Control Center · ${escapeHtml(state.user.owner_name)}</strong>
          <small style="display:block;color:var(--muted);">Monitoring platform sales, product approvals (${stats.pendingProducts} pending), and ${stats.adminCount}/${stats.maxAdmins} admin accounts.</small>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${stats.pendingProducts > 0 ? `<button class="btn btn-primary" onclick="window.__goTab('requests')">Review ${stats.pendingProducts} Pending Product(s)</button>` : ""}
          <button class="btn btn-outline" onclick="window.__goTab('users')">Edit Admin Profile</button>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-card highlight"><small>Total Sales Revenue</small><strong>${money(stats.totalRevenue)}</strong></div>
        <div class="stat-card"><small>Products Credited (Wholesalers)</small><strong>${money(stats.totalProductSales)}</strong></div>
        <div class="stat-card"><small>Delivery Credited (Captains)</small><strong>${money(stats.totalDeliveryFees)}</strong></div>
        <div class="stat-card highlight"><small>Platform Fees (Admin UPI)</small><strong>${money(stats.totalPlatformFees)}</strong></div>
        <div class="stat-card highlight"><small>Pending Approvals</small><strong>${stats.pendingProducts}</strong></div>
        <div class="stat-card"><small>Total Orders (${stats.activeOrders} Active)</small><strong>${stats.totalOrders}</strong></div>
        <div class="stat-card"><small>Approved Products</small><strong>${stats.approvedProducts}</strong></div>
        <div class="stat-card"><small>Admins (${stats.adminCount}/${stats.maxAdmins})</small><strong>${stats.wholesalerCount}W · ${stats.retailerCount}R · ${stats.captainCount}C</strong></div>
      </div>

      <div class="adm-grid-2">
        <div class="section-card">
          <div class="section-head"><h3>Top Wholesalers by Sales</h3></div>
          ${topWholesalers.length ? topWholesalers.map((w) => `
            <div class="data-row">
              <div>
                <b>${escapeHtml(w.shop_name || w.owner_name)}</b>
                <small style="display:block;color:var(--muted);">${w.order_count} orders · ${w.is_online ? "ONLINE" : "OFFLINE"}${w.upi_id ? ` · UPI: ${escapeHtml(w.upi_id)}` : ""}</small>
              </div>
              <strong style="color:var(--orange-dark);">${money(w.gross_sales)}</strong>
            </div>
          `).join("") : `<p style="color:var(--muted);">No wholesaler sales yet.</p>`}
        </div>

        <div class="section-card">
          <div class="section-head"><h3>Sales by Category</h3></div>
          ${categorySales.length ? categorySales.map((c) => `
            <div class="data-row">
              <div>
                <b>${escapeHtml(c.category)}</b>
                <small style="display:block;color:var(--muted);">${c.order_count} order(s) · ${c.units_sold} units sold</small>
              </div>
              <strong style="color:var(--orange-dark);">${money(c.revenue)}</strong>
            </div>
          `).join("") : `<p style="color:var(--muted);">No category sales recorded yet.</p>`}
        </div>
      </div>

      <div class="section-card">
        <div class="section-head">
          <h3>Pending Product Upload Requests</h3>
          <button class="btn btn-muted" onclick="window.__goTab('requests')">Manage All</button>
        </div>
        ${pendingProducts.length ? pendingProducts.slice(0, 5).map(renderProductRequestCard).join("") : `<p style="color:var(--muted);margin:0;">No pending product upload requests.</p>`}
      </div>
    `;
  } else if (state.activeTab === "requests") {
    const filtered = products.filter((p) => {
      const st = String(p.approval_status || "APPROVED").toUpperCase();
      if (state.reqFilter !== "ALL" && st !== state.reqFilter) return false;
      if (state.productSearch.trim()) {
        const q = state.productSearch.trim().toLowerCase();
        return `${p.name} ${p.category} ${p.wholesaler_name || ""}`.toLowerCase().includes(q);
      }
      return true;
    });
    app.innerHTML = `
      <div class="section-card">
        <div class="section-head">
          <h2>Product Upload Requests</h2>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${["PENDING", "APPROVED", "REJECTED", "ALL"].map((f) => `<button class="btn ${state.reqFilter === f ? "btn-primary" : "btn-muted"}" onclick="window.__setReqFilter('${f}')">${f}</button>`).join("")}
          </div>
        </div>
        <div class="filter-bar">
          <input id="admReqSearch" placeholder="Search product or wholesaler..." value="${escapeHtml(state.productSearch)}">
        </div>
        ${filtered.length ? filtered.map(renderProductRequestCard).join("") : `<p style="color:var(--muted);">No ${state.reqFilter.toLowerCase()} product requests found.</p>`}
      </div>
    `;
    $("#admReqSearch").oninput = (e) => {
      state.productSearch = e.target.value;
      render();
    };
  } else if (state.activeTab === "products") {
    const q = state.productSearch.trim().toLowerCase();
    const list = q ? products.filter((p) => `${p.name} ${p.category} ${p.wholesaler_name || ""}`.toLowerCase().includes(q)) : products;
    app.innerHTML = `
      <div class="section-card">
        <div class="section-head">
          <h2>All Platform Products (${list.length})</h2>
        </div>
        <div class="filter-bar">
          <input id="admProdSearch" placeholder="Search all products, categories, or wholesalers..." value="${escapeHtml(state.productSearch)}">
        </div>
        ${list.length ? list.map(renderProductRequestCard).join("") : `<p style="color:var(--muted);">No products found.</p>`}
      </div>
    `;
    $("#admProdSearch").oninput = (e) => {
      state.productSearch = e.target.value;
      render();
    };
  } else if (state.activeTab === "orders") {
    const q = state.orderSearch.trim().toLowerCase();
    const list = q
      ? orders.filter((o) =>
          `${o.id} ${o.order_number} ${o.retailer_name || ""} ${o.wholesaler_name || ""} ${o.captain_name || ""}`.toLowerCase().includes(q)
        )
      : orders;
    app.innerHTML = `
      <div class="section-card">
        <div class="section-head"><h2>Sales &amp; Orders Monitor (${list.length})</h2></div>
        <div class="filter-bar">
          <input id="admOrderSearch" placeholder="Search by order ID, order number, retailer, wholesaler, or captain..." value="${escapeHtml(state.orderSearch)}">
        </div>
        ${list.length ? list.map((o) => `
          <div class="item-card">
            <div class="item-card-top">
              <div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                  <span class="pill pill-info">Order #${o.id}</span>
                  <b>${escapeHtml(o.order_number)}</b>
                  <span class="pill ${o.status === "cancelled" ? "pill-rejected" : o.status === "delivered" ? "pill-approved" : "pill-warn"}">${escapeHtml(o.status)}</span>
                  <span class="pill pill-info">Delivery: ${escapeHtml(o.delivery_status || "PENDING")}</span>
                </div>
                <small style="display:block;color:var(--muted);margin-top:4px;">
                  Retailer: <b>${escapeHtml(o.retailer_name)}</b> → Wholesaler: <b>${escapeHtml(o.wholesaler_name)}</b> · ${new Date(o.created_at).toLocaleString()}
                </small>
                <small style="display:block;margin-top:4px;">
                  Items: ${(o.items || []).map((i) => `${escapeHtml(i.product_name)} × ${i.quantity}`).join(" · ") || "—"}
                </small>
                <small style="display:block;color:var(--muted);margin-top:2px;">
                  Payment: ${escapeHtml((o.payment_method || "cod").toUpperCase())} (${escapeHtml((o.payment_status || "pending").toUpperCase())})
                  ${o.captain_name ? ` · Captain #${o.captain_id}: ${escapeHtml(o.captain_name)} (${escapeHtml(o.captain_vehicle_number || "")})` : ""}
                </small>
                <small style="display:block;color:var(--muted);margin-top:2px;">
                  Split: Products ${money(o.subtotal)} → Wholesaler (${escapeHtml(o.wholesaler_upi_id || "No UPI")}${o.wholesaler_paid ? ", Paid by Captain ✓" : ""}) · Delivery ${money(o.delivery_charge)} → Captain (${escapeHtml(o.captain_upi_id || "Pending")}) · Platform Fee ${money(o.platform_fee || 0)} → Admin (${escapeHtml(o.admin_upi_id || "No UPI")})
                </small>
              </div>
              <strong style="color:var(--orange-dark);font-size:17px;">${money(o.total)}</strong>
            </div>
          </div>
        `).join("") : `<p style="color:var(--muted);">No orders found.</p>`}
      </div>
    `;
    $("#admOrderSearch").oninput = (e) => {
      state.orderSearch = e.target.value;
      render();
    };
  } else if (state.activeTab === "users") {
    const filteredUsers = state.userRoleFilter === "ALL" ? users : users.filter((u) => u.role === state.userRoleFilter);
    app.innerHTML = `
      <div class="section-card">
        <div class="section-head"><h2>Edit My Admin Profile</h2></div>
        <form id="admProfileForm" class="form-grid">
          <div class="field"><label>Full Name *</label><input name="owner_name" value="${escapeHtml(state.user.owner_name || "")}" required></div>
          <div class="field"><label>Email *</label><input name="email" type="email" value="${escapeHtml(state.user.email || "")}" required></div>
          <div class="field"><label>Mobile Number</label><input value="${escapeHtml(state.user.mobile || "")}" disabled></div>
          <div class="field"><label>Role</label><input value="ADMIN (${stats.adminCount}/${stats.maxAdmins})" disabled></div>
          <div class="field full"><label>Admin UPI ID (for receiving platform fees)</label><input name="upi_id" placeholder="e.g. admin@ybl or 9876543210@paytm" value="${escapeHtml(state.user.upi_id || "")}"></div>
          <div class="field full"><button class="btn btn-primary" type="submit">Save Profile Changes</button></div>
        </form>
      </div>

      <div class="section-card">
        <div class="section-head">
          <h2>Registered Accounts (${filteredUsers.length})</h2>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${["ALL", "wholesaler", "retailer", "captain", "admin"].map((r) => `<button class="btn ${state.userRoleFilter === r ? "btn-primary" : "btn-muted"}" onclick="window.__setUserRoleFilter('${r}')">${r.toUpperCase()}</button>`).join("")}
          </div>
        </div>
        ${filteredUsers.map((u) => `
          <div class="data-row">
            <div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span class="pill pill-info">#${u.id} · ${escapeHtml(u.role)}</span>
                <b>${escapeHtml(u.shop_name || u.owner_name)}</b>
                ${u.role === "wholesaler" ? `<span class="pill ${u.is_online ? "pill-online" : "pill-offline"}">${u.is_online ? "ONLINE" : "OFFLINE"}</span>` : ""}
                ${u.role === "captain" ? `<span class="pill ${u.availability === "ONLINE" ? "pill-online" : "pill-offline"}">${escapeHtml(u.availability || "OFFLINE")}</span>` : ""}
              </div>
              <small style="display:block;color:var(--muted);margin-top:3px;">
                Owner: ${escapeHtml(u.owner_name)} · Mobile: ${escapeHtml(u.mobile)} · Email: ${escapeHtml(u.email)}
                ${u.upi_id ? ` · UPI: ${escapeHtml(u.upi_id)}` : ""}
                ${u.vehicle_number ? ` · ${escapeHtml((u.vehicle_type || "").toUpperCase())} (${escapeHtml(u.vehicle_number)}) · ${u.total_deliveries || 0} deliveries · ${money(u.total_earnings || 0)}` : ""}
              </small>
            </div>
            <small style="color:var(--muted);">${new Date(u.created_at).toLocaleDateString()}</small>
          </div>
        `).join("")}
      </div>
    `;
    $("#admProfileForm").onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        const res = await api("/auth/profile", { method: "PATCH", body: JSON.stringify(body) });
        state.user = res.user;
        showToast(res.message);
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };
  }
}

window.__goTab = (tab) => {
  state.activeTab = tab;
  render();
};
window.__setReqFilter = (f) => {
  state.reqFilter = f;
  render();
};
window.__setUserRoleFilter = (r) => {
  state.userRoleFilter = r;
  render();
};
window.__approveProduct = async (id) => {
  try {
    const res = await api(`/admin/products/${id}/approve`, { method: "PATCH" });
    showToast(res.message);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};
window.__rejectProduct = async (id) => {
  const reason = prompt("Reason for rejecting this product upload (optional):", "Product details incomplete");
  if (reason === null) return;
  try {
    const res = await api(`/admin/products/${id}/reject`, {
      method: "PATCH",
      body: JSON.stringify({ reason })
    });
    showToast(res.message);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

async function loadDashboard() {
  if (!state.user) return;
  try {
    state.dashboard = await api("/admin/dashboard");
  } catch (err) {
    showToast(err.message);
  }
  render();
}

async function init() {
  await refreshAdminSlots();
  try {
    const me = await api("/auth/me");
    if (me.user) {
      if (me.user.role === "admin") {
        state.user = me.user;
      } else {
        window.location.replace(me.user.role === "captain" ? "/captain/" : "/");
        return;
      }
    }
  } catch {}

  if (state.user) {
    await loadDashboard();
    state.pollTimer = setInterval(loadDashboard, 20000);
  } else {
    render();
  }
}

init();
