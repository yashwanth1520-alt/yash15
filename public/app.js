const $ = s => document.querySelector(s);
const money = n => "₹" + Number(n || 0).toFixed(2);
let currentUser = null, products = [], cart = JSON.parse(localStorage.getItem("rb_cart") || "[]");
let platformInfo = {
  platformFee: 10,
  deliveryFee: 40,
  adminUpiId: null,
  adminName: "RetailBridge Admin",
  captainUpiId: null,
  captainName: "RetailBridge Captain",
  googleMapsEnabled: false,
  googleMapsApiKey: null,
  razorpayEnabled: false,
  razorpayKeyId: null
};
let googleMapsLoader = null;
let razorpayLoader = null;

function loadGoogleMapsSdk(apiKey) {
  if (!apiKey) return Promise.resolve(null);
  if (window.google?.maps) return Promise.resolve(window.google);
  if (googleMapsLoader) return googleMapsLoader;
  googleMapsLoader = new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places`;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve(window.google || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return googleMapsLoader;
}

function loadRazorpaySdk() {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  if (razorpayLoader) return razorpayLoader;
  razorpayLoader = new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    s.onload = () => resolve(window.Razorpay || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return razorpayLoader;
}
const icons = ["🛒","🌾","🍚","🧴","🥫","🧂","🍪","🥛"];
let currentTheme = localStorage.getItem("rb_theme") || "light";

function applyTheme(theme) {
  currentTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", currentTheme);
  localStorage.setItem("rb_theme", currentTheme);
  const btn = $("#themeToggleBtn");
  if (btn) btn.textContent = currentTheme === "dark" ? "☀️ Light" : "🌙 Dark";
}
window.toggleTheme = () => applyTheme(currentTheme === "dark" ? "light" : "dark");
applyTheme(currentTheme);

const PRODUCT_CATEGORIES = [
  { value: "Atta, Rice & Dal", icon: "🌾" },
  { value: "Masalas", icon: "🌶️" },
  { value: "Oils & Ghee", icon: "🫗" },
  { value: "Cold Drinks", icon: "🥤" },
  { value: "Ice Creams", icon: "🍨" },
  { value: "Chips & Snacks", icon: "🥨" },
  { value: "Soaps", icon: "🧼" },
  { value: "Biscuits", icon: "🍪" },
  { value: "Shampoos", icon: "🧴" },
  { value: "Dairy Products", icon: "🥛" },
  { value: "Packaged Foods", icon: "🥫" },
  { value: "Household & Cleaning", icon: "🧹" },
  { value: "Other", icon: "📦" }
];

const BULK_UNITS = [
  { value: "bag", label: "Bag (e.g. 25 kg / 50 kg)" },
  { value: "sack", label: "Sack" },
  { value: "box", label: "Box" },
  { value: "carton", label: "Carton" },
  { value: "case", label: "Case" },
  { value: "pack", label: "Pack" },
  { value: "crate", label: "Crate" },
  { value: "tin", label: "Tin" },
  { value: "can", label: "Can" },
  { value: "jar", label: "Jar" },
  { value: "bottle", label: "Bottle" },
  { value: "pouch", label: "Pouch" },
  { value: "packet", label: "Packet" },
  { value: "strip", label: "Strip" },
  { value: "bundle", label: "Bundle" },
  { value: "dozen", label: "Dozen (12 pcs)" },
  { value: "tray", label: "Tray" },
  { value: "bucket", label: "Bucket" },
  { value: "drum", label: "Drum" },
  { value: "kg", label: "Kilogram (kg)" },
  { value: "quintal", label: "Quintal (100 kg)" },
  { value: "litre", label: "Litre (L)" },
  { value: "piece", label: "Piece" }
];

const marketplaceState = {
  search: "",
  category: "ALL",
  wholesalerId: "",
  sort: "newest",
  inStockOnly: false
};

function getCategoryIcon(category = "") {
  const match = PRODUCT_CATEGORIES.find(c => c.value.toLowerCase() === String(category).trim().toLowerCase());
  return match ? match.icon : "🛒";
}

async function api(url, options={}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch("/api"+url,{credentials:"same-origin",...options,headers});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.message || "Something went wrong.");
  return data;
}

function toast(msg){
  const root = $("#toastRoot");
  if (!root) { alert(msg); return; }
  const item = document.createElement("div");
  item.className = "toast-item";
  item.textContent = msg;
  root.appendChild(item);
  setTimeout(() => { item.remove(); }, 3800);
}

let trackingPollTimer = null;
let trackingMapState = null;

function closeModal(){
  if(trackingPollTimer){ clearInterval(trackingPollTimer); trackingPollTimer = null; }
  if(trackingMapState && trackingMapState.map){ trackingMapState.map.remove(); trackingMapState = null; }
  $("#modalRoot").innerHTML="";
}
function openModal(html, wide=false){
  if(trackingPollTimer){ clearInterval(trackingPollTimer); trackingPollTimer = null; }
  if(trackingMapState && trackingMapState.map){ trackingMapState.map.remove(); trackingMapState = null; }
  $("#modalRoot").innerHTML=`<div class="modal-backdrop" id="backdrop"><div class="modal ${wide?"modal-wide":""}"><button class="close" id="closeModal">×</button>${html}</div></div>`;
  $("#closeModal").onclick=closeModal;
  $("#backdrop").onclick=e=>{if(e.target.id==="backdrop")closeModal();};
}

function openProfileModal(){
 if(!currentUser) return;
 openModal(`<h2>My profile</h2>
 <div class="cart-line"><span>Owner</span><b>${escapeHtml(currentUser.owner_name)}</b></div>
 <div class="cart-line"><span>Shop</span><b>${escapeHtml(currentUser.shop_name)}</b></div>
 <div class="cart-line"><span>Username</span><b>${escapeHtml(currentUser.username)}</b></div>
 <div class="cart-line"><span>Account type</span><b>${escapeHtml(currentUser.role)}</b></div>
 <div class="cart-line"><span>Email</span><b>${escapeHtml(currentUser.email || "Not available")}</b></div>
 <div class="cart-line"><span>Mobile</span><b>${escapeHtml(currentUser.mobile || "Not available")}</b></div>
 <div class="cart-line"><span>Telephone</span><b>${escapeHtml(currentUser.telephone || "Not set")}</b></div>
 <div class="cart-line"><span>Shop address</span><b>${escapeHtml(currentUser.shop_address || "Not set")}</b></div>
 ${currentUser.role==="wholesaler"?`<div class="cart-line"><span>Wholesaler UPI ID</span><b>${escapeHtml(currentUser.upi_id || "Not set")}</b></div><div class="cart-line"><span>Shop Status</span><b>${currentUser.is_online!==false?"ONLINE":"OFFLINE"}</b></div>`:""}
 <div style="margin-top:16px;"><button type="button" class="btn btn-primary form-submit" id="openEditFromView">Edit Profile</button></div>`);
 $("#openEditFromView").onclick=openEditProfileModal;
}

function openEditProfileModal(){
 if(!currentUser) return;
 openModal(`<h2>Edit Profile</h2><p>Update your personal and shop details.</p>
 <form id="editProfileForm" class="form-grid">
   <div class="field"><label>Owner name *</label><input name="owner_name" required value="${escapeHtml(currentUser.owner_name || "")}"></div>
   <div class="field"><label>Shop name *</label><input name="shop_name" required value="${escapeHtml(currentUser.shop_name || "")}"></div>
   <div class="field"><label>Email *</label><input name="email" type="email" required value="${escapeHtml(currentUser.email || "")}"></div>
   <div class="field"><label>Mobile number</label><input value="${escapeHtml(currentUser.mobile || "")}" disabled></div>
   <div class="field full"><label>Organization telephone</label><input name="telephone" value="${escapeHtml(currentUser.telephone || "")}"></div>
   ${currentUser.role==="wholesaler"?`<div class="field full"><label>Wholesaler UPI ID (for receiving retailer UPI payments)</label><input name="upi_id" placeholder="e.g. shopname@ybl or 9876543210@paytm" value="${escapeHtml(currentUser.upi_id || "")}"></div>`:""}
   <div class="field full"><label>Shop address *</label><textarea name="shop_address" required rows="2">${escapeHtml(currentUser.shop_address || "")}</textarea></div>
   <div class="field full">
     <label>Shop GPS Location (optional)</label>
     <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
       <button type="button" class="mini-btn" id="editCaptureGeo">Use Current Location</button>
       <small id="editGeoStatus" style="color:var(--muted)">${currentUser.latitude && currentUser.longitude ? `Saved (${currentUser.latitude}, ${currentUser.longitude})` : "Not set"}</small>
     </div>
     <input type="hidden" name="latitude" id="editLat" value="${currentUser.latitude ?? ""}">
     <input type="hidden" name="longitude" id="editLng" value="${currentUser.longitude ?? ""}">
   </div>
   <div class="field full"><button class="btn btn-primary form-submit" type="submit">Save Profile Changes</button></div>
 </form>`);
 $("#editCaptureGeo").onclick=()=>{
   if(!("geolocation" in navigator)){$("#editGeoStatus").textContent="Geolocation unavailable";return;}
   $("#editGeoStatus").textContent="Requesting location...";
   navigator.geolocation.getCurrentPosition(pos=>{
     $("#editLat").value=pos.coords.latitude.toFixed(8);
     $("#editLng").value=pos.coords.longitude.toFixed(8);
     $("#editGeoStatus").textContent=`Captured (${$("#editLat").value}, ${$("#editLng").value})`;
   },err=>{$("#editGeoStatus").textContent="Location denied: "+err.message;},{enableHighAccuracy:true,timeout:10000});
 };
 $("#editProfileForm").onsubmit=async e=>{
   e.preventDefault();
   const body=Object.fromEntries(new FormData(e.target).entries());
   try{
     const res=await api("/auth/profile",{method:"PATCH",body:JSON.stringify(body)});
     currentUser=res.user;
     closeModal();
     toast(res.message || "Profile updated.");
     renderNav();
     if($("#dashContent")) renderDashboard();
   }catch(err){toast(err.message);}
 };
}

function renderNav(){
 const nav=$("#navActions"); if(!nav) return;
 const themeBtnHtml=`<button type="button" class="btn btn-outline theme-toggle-btn" id="themeToggleBtn">${currentTheme==="dark"?"☀️ Light":"🌙 Dark"}</button>`;
 if(!currentUser || currentUser.role==="captain" || currentUser.role==="admin"){
   nav.innerHTML=`${themeBtnHtml}<a class="btn btn-outline" href="/captain/" id="captainNav">Captain Login</a><a class="btn btn-outline" href="/admin/" id="adminNav">Admin Login</a>`;
   $("#themeToggleBtn").onclick=window.toggleTheme;
   return;
 }
 const cartBtnHtml=currentUser.role==="retailer"?`<button type="button" class="btn btn-primary" id="navCartBtn">🛒 Cart (${cart.length})</button>`:"";
 nav.innerHTML=`${themeBtnHtml}${cartBtnHtml}<div class="profile-wrap"><button class="btn btn-light" id="profileToggle">${escapeHtml(currentUser.owner_name || currentUser.username)} ▾</button><div class="profile-menu" id="profileMenu" hidden><strong>${escapeHtml(currentUser.shop_name || "My shop")}</strong><small>${escapeHtml(currentUser.role)} · ${escapeHtml(currentUser.username)}</small><button id="profileView">View profile</button><button id="profileEdit">Edit profile</button><button id="profileDashboard">Dashboard</button><button id="profileLogout">Log out</button></div></div>`;
 $("#themeToggleBtn").onclick=window.toggleTheme;
 if($("#navCartBtn")) $("#navCartBtn").onclick=showCart;
 $("#profileToggle").onclick=()=>{const menu=$("#profileMenu");menu.hidden=!menu.hidden;};
 $("#profileView").onclick=openProfileModal;
 $("#profileEdit").onclick=openEditProfileModal;
 $("#profileDashboard").onclick=()=>{renderDashboard();window.scrollTo({top:0,behavior:"smooth"});};
 $("#profileLogout").onclick=logoutUser;
}

async function logoutUser(){
  try{
    await api("/auth/logout",{method:"POST"});
    currentUser=null;
    renderNav();
    renderAuthPage("login");
  }catch(e){toast(e.message);}
}

function bindPasswordToggles(root = document) {
  root.querySelectorAll(".pwd-toggle").forEach((btn) => {
    btn.onclick = () => {
      const input = btn.parentElement?.querySelector("input");
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
    };
  });
}

function buildAuthFields(mode="login", role="retailer"){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  if(isForgot){
    return `<div class="field"><label>Account type</label><select name="role" id="forgotRole">
      <option value="retailer" ${role==="retailer"?"selected":""}>Retailer</option>
      <option value="wholesaler" ${role==="wholesaler"?"selected":""}>Wholesaler</option>
    </select></div>
    <div class="field"><label>Registered Mobile Number *</label>
      <div style="display:flex;gap:8px;">
        <input name="mobile" id="forgotMobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required placeholder="10-digit mobile">
        <button type="button" class="btn btn-light" id="sendOtpBtn" style="white-space:nowrap;">Get OTP</button>
      </div>
    </div>
    <div id="otpDisplayBox"></div>
    <div id="otpStepFields" hidden>
      <div class="field"><label>Enter 6-digit OTP *</label><input name="otp" id="forgotOtp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></div>
      <div class="field"><label>New Password * (8+ characters)</label><div class="pwd-wrap"><input name="new_password" id="forgotNewPwd" type="password" minlength="8"><button type="button" class="pwd-toggle" aria-label="Show password">Show</button></div></div>
      <button class="btn btn-primary form-submit" type="submit">Verify OTP &amp; Log in</button>
    </div>`;
  }
  return `<div class="field"><label>Account type</label><select name="role"><option value="retailer" ${role==="retailer"?"selected":""}>Retailer (Buy wholesale stock)</option><option value="wholesaler" ${role==="wholesaler"?"selected":""}>Wholesaler (Sell bulk inventory)</option></select></div>
  ${isReg?`<div class="form-grid">
  <div class="field"><label>Owner name *</label><input name="owner_name" required></div><div class="field"><label>Shop name *</label><input name="shop_name" required></div>
  <div class="field"><label>Email *</label><input name="email" type="email" required></div><div class="field"><label>Mobile number *</label><input name="mobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required></div>
  <div class="field"><label>Organization telephone</label><input name="telephone"></div><div class="field"><label>Password * (8+ characters)</label><div class="pwd-wrap"><input name="password" type="password" minlength="8" required><button type="button" class="pwd-toggle" aria-label="Show password">Show</button></div></div>
  <div class="field full" id="upiFieldWrap" ${role==="wholesaler"?"":"hidden"}><label>Wholesaler UPI ID (for receiving UPI payments)</label><input name="upi_id" id="regUpiInput" placeholder="e.g. shopname@ybl or 9876543210@paytm"></div>
  <div class="field full"><label>Shop address *</label><textarea name="shop_address" required rows="2"></textarea></div>
  <div class="field full"><label>Shop GPS Location (optional — used for nearby Captain pickup matching)</label><div style="display:flex;gap:8px;align-items:center;"><button type="button" class="mini-btn" id="captureShopGeo">Use Current Location</button><small id="shopGeoStatus" style="color:var(--muted)">Not captured</small></div><input type="hidden" name="latitude" id="shopLat"><input type="hidden" name="longitude" id="shopLng"></div></div>`:
  `<div class="field"><label>Mobile number</label><input name="mobile" inputmode="numeric" maxlength="10" required></div><div class="field"><label>Password</label><div class="pwd-wrap"><input name="password" type="password" required><button type="button" class="pwd-toggle" aria-label="Show password">Show</button></div></div><div class="forgot-link-row"><button type="button" class="link-btn forgot-trigger">Forgot password?</button></div>`}
  <button class="btn btn-primary form-submit" type="submit">${isReg?"Create account":"Log in"}</button>`;
}

function bindAuthForm(formId, mode, onSwitch){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  const form=$(formId);
  if(form) bindPasswordToggles(form);
  if(isReg && form?.role && $("#upiFieldWrap")){
    const syncUpiVis=()=>{
      const isWholesaler = form.role.value === "wholesaler";
      $("#upiFieldWrap").hidden = !isWholesaler;
      $("#upiFieldWrap").style.display = isWholesaler ? "flex" : "none";
      if(!isWholesaler && $("#regUpiInput")) $("#regUpiInput").value = "";
    };
    form.role.onchange=syncUpiVis;
    syncUpiVis();
  }
  if(isReg && $("#captureShopGeo")){
    $("#captureShopGeo").onclick=()=>{
      if(!("geolocation" in navigator)){$("#shopGeoStatus").textContent="Geolocation unavailable";return;}
      $("#shopGeoStatus").textContent="Requesting location permission...";
      navigator.geolocation.getCurrentPosition(pos=>{
        $("#shopLat").value=pos.coords.latitude.toFixed(8);
        $("#shopLng").value=pos.coords.longitude.toFixed(8);
        $("#shopGeoStatus").textContent=`Captured (${$("#shopLat").value}, ${$("#shopLng").value})`;
      },err=>{$("#shopGeoStatus").textContent="Location denied: "+err.message;},{enableHighAccuracy:true,timeout:10000});
    };
  }
  const forgotBtn=form?.querySelector(".forgot-trigger");
  if(forgotBtn) forgotBtn.onclick=()=>onSwitch("forgot", form.role.value);
  const sw=form?.parentElement?.querySelector(".switch-auth");
  if(sw) sw.onclick=e=>{e.preventDefault();onSwitch(isReg||isForgot?"login":"register",form.role.value);};

  if(isForgot){
    const sendBtn=$("#sendOtpBtn");
    sendBtn.onclick=async ()=>{
      const role=form.role.value, mobile=$("#forgotMobile").value.trim();
      if(!/^[6-9]\d{9}$/.test(mobile)){toast("Enter a valid 10-digit mobile number.");return;}
      sendBtn.disabled=true;
      try{
        const res=await api("/auth/forgot-password",{method:"POST",body:JSON.stringify({role,mobile})});
        $("#otpDisplayBox").innerHTML=`<div class="otp-box">Account verified (${escapeHtml(res.account?.owner_name || role)}). Your OTP: <strong>${escapeHtml(res.otp)}</strong><br><small>Valid for ${res.expiresInMinutes} minutes (local mode).</small></div>`;
        $("#otpStepFields").hidden=false;
        $("#forgotOtp").required=true;
        $("#forgotNewPwd").required=true;
        toast("OTP generated for your account.");
      }catch(err){
        $("#otpDisplayBox").innerHTML="";
        toast(err.message);
      }finally{
        sendBtn.disabled=false;
      }
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      const body=Object.fromEntries(new FormData(e.target).entries());
      try{
        const d=await api("/auth/reset-password",{method:"POST",body:JSON.stringify(body)});
        closeModal();
        if(d.user?.role==="captain" || d.user?.role==="admin"){
          const dest = d.user.role === "admin" ? "/admin/" : "/captain/";
          toast(d.user.role === "admin" ? "Admin account detected. Redirecting to Admin..." : "Captain account detected. Redirecting to RetailBridge Captain...");
          window.location.replace(dest);
          return;
        }
        toast(d.message);
        currentUser=d.user;
        renderNav();
        renderDashboard();
      }catch(err){toast(err.message);}
    };
    return;
  }

  form.onsubmit=async e=>{
    e.preventDefault();
    const body=Object.fromEntries(new FormData(e.target).entries());
    try{
      const d=await api("/auth/"+(isReg?"register":"login"),{method:"POST",body:JSON.stringify(body)});
      if(d.redirectTo || d.user?.role==="captain" || d.user?.role==="admin"){
        closeModal();
        const dest = d.redirectTo || (d.user?.role === "admin" ? "/admin/" : "/captain/");
        toast(d.message || "Redirecting to your portal...");
        window.location.replace(dest);
        return;
      }
      currentUser=d.user;
      closeModal();
      toast(d.message+" Username: "+(d.user.username||""));
      renderNav();
      renderDashboard();
    }catch(err){toast(err.message);}
  };
}

function renderAuthPage(mode="login", role="retailer"){
  const app=$("#app");
  if(!app) return;
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  app.innerHTML=`<section class="auth-page">
    <div class="auth-side">
      <img src="/logo.png" alt="RetailBridge — Shop, Order, Deliver" class="auth-side-logo">
      <span class="eyebrow">B2B WHOLESALE MARKETPLACE</span>
      <h1>Stock your store.<br><em>Directly from wholesalers.</em></h1>
      <p>Sign in or create a free Retailer or Wholesaler account to compare bulk prices, place wholesale orders, and track deliveries.</p>
      <div class="auth-highlights">
        <div><span>✓</span>Wholesale catalog &amp; transparent bulk pricing</div>
        <div><span>✓</span>Automated RetailBridge Captain delivery dispatch</div>
        <div><span>✓</span>Order &amp; delivery status tracking</div>
      </div>
    </div>
    <div class="auth-card">
      <div class="auth-tabs">
        <button type="button" id="pageTabLogin" class="${!isReg&&!isForgot?"active":""}">Log in</button>
        <button type="button" id="pageTabRegister" class="${isReg?"active":""}">Create account</button>
      </div>
      <h2>${isForgot?"Reset password with OTP":isReg?"Create your RetailBridge account":"Welcome back"}</h2>
      <p>${isForgot?"Verify your registered mobile number to receive an OTP and set a new password.":isReg?"Register your retail shop or wholesale business to get started.":"Log in with your mobile number and password."}</p>
      <form id="pageAuthForm">${buildAuthFields(mode, role)}</form>
      <p style="margin-top:14px;">${isReg||isForgot?'Already have an account? <a href="#" class="switch-auth">Log in</a>':'New to RetailBridge? <a href="#" class="switch-auth">Create an account</a>'}</p>
    </div>
  </section>`;
  $("#pageTabLogin").onclick=()=>renderAuthPage("login", $("#pageAuthForm").role?.value || "retailer");
  $("#pageTabRegister").onclick=()=>renderAuthPage("register", $("#pageAuthForm").role?.value || "retailer");
  bindAuthForm("#pageAuthForm", mode, (nextMode, nextRole)=>renderAuthPage(nextMode, nextRole));
}

function authModal(mode="login", role="retailer"){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  openModal(`<div class="modal-brand"><img src="/logo.png" alt="RetailBridge"></div><h2>${isForgot?"Reset password with OTP":isReg?"Create your RetailBridge account":"Welcome back"}</h2><p>${isForgot?"Verify your registered account to get an OTP.":"Log in or register to continue."}</p>
  <form id="authForm">${buildAuthFields(mode, role)}</form>
  <p>${isReg||isForgot?'Back to <a href="#" class="switch-auth">Log in</a>':'New to RetailBridge? <a href="#" class="switch-auth">Create an account</a>'}</p>`);
  bindAuthForm("#authForm", mode, (nextMode, nextRole)=>authModal(nextMode, nextRole));
}

function renderProductCard(p, i){
 const imgContent = p.image_url
   ? `<img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" class="product-photo">`
   : (getCategoryIcon(p.category) || icons[i%icons.length]);
 const stockQty = Number(p.stock_quantity || 0);
 const inCart = cart.find(x => x.product_id === p.id);
 return `<article class="product-card">
   <div class="product-img">${imgContent}</div>
   <div class="product-info">
     <div class="product-meta-top">
       <span class="cat-tag">${escapeHtml(p.category)}</span>
       <small class="${stockQty>0?"stock-ok":"stock-out"}">${stockQty>0?`Stock: ${stockQty}`:"Out of stock"}</small>
     </div>
     <h3>${escapeHtml(p.name)}</h3>
     <small class="min-qty-line">Min order: ${p.min_quantity} ${escapeHtml(p.unit)}</small>
     <button type="button" class="wholesaler-chip" onclick="filterByWholesaler(${p.wholesaler_id})" title="View all products from ${escapeHtml(p.wholesaler_name)}">
       🏪 ${escapeHtml(p.wholesaler_name)} <span>View shop →</span>
     </button>
     <div class="product-bottom">
       <span class="price">${money(p.price)} / ${escapeHtml(p.unit)}</span>
       <button class="mini-btn" onclick="addToCart(${p.id})" ${stockQty<=0?"disabled":""}>${inCart?`In Cart (${inCart.quantity}) +`:"Add to Cart"}</button>
     </div>
   </div>
 </article>`;
}

function renderProducts(list=products){
 const grid=$("#productGrid");if(!grid)return;
 grid.innerHTML=list.length?list.map((p,i)=>renderProductCard(p,i)).join(""):'<div class="empty">No matching products found.</div>';
}

function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}

async function loadProducts(){
  try{
    products=await api("/products");
    renderProducts();
    if($("#retailerMarket")) renderRetailerResults();
  }
  catch(e){const g=$("#productGrid");if(g)g.innerHTML='<div class="empty">Could not load products. Check the server and database.</div>';}
}

window.addToCart=id=>{
 if(!currentUser){authModal("login","retailer");return;}
 if(currentUser.role!=="retailer"){toast("Only retailer accounts can add products to a cart.");return;}
 const p=products.find(x=>x.id===id);if(!p)return;
 const existing=cart.find(x=>x.product_id===id);const currentQty=existing?Number(existing.quantity):0;
 const suggested=Math.max(Number(p.min_quantity),currentQty+Number(p.min_quantity));
 const answer=prompt(`Enter quantity for ${p.name}.\nMinimum order: ${p.min_quantity} ${p.unit}.\nAvailable stock: ${p.stock_quantity}.`,String(suggested));
 if(answer===null)return;
 const qty=Number(answer);
 if(!Number.isInteger(qty)||qty<Number(p.min_quantity)){toast(`Minimum order quantity is ${p.min_quantity}.`);return;}
 if(qty>Number(p.stock_quantity)){toast(`Only ${p.stock_quantity} ${p.unit} are available.`);return;}
 if(existing)existing.quantity=qty;else cart.push({product_id:id,quantity:qty});
 saveCart();
 renderProducts();
 if($("#retailerMarket")) renderRetailerResults();
 toast(`${p.name}: ${qty} ${p.unit} added to cart. Go to Cart when ready to confirm your order.`);
};

function saveCart(){
 localStorage.setItem("rb_cart",JSON.stringify(cart));
 const btn=$("#thirdAction");
 if(btn && currentUser?.role==="retailer") btn.textContent=`Open cart (${cart.length})`;
 const navCart=$("#navCartBtn");
 if(navCart && currentUser?.role==="retailer") navCart.textContent=`🛒 Cart (${cart.length})`;
}
function getCartTotals(){
 let subtotal=0;
 const wholesalers=new Set();
 const validItems=[];
 for(const x of cart){
   const p=products.find(pr=>pr.id===x.product_id);
   if(!p) continue;
   subtotal += Number(p.price) * Number(x.quantity);
   wholesalers.add(p.wholesaler_id);
   validItems.push({item:x, product:p});
 }
 const feePerDelivery = Number(platformInfo.deliveryFee ?? 40);
 const feePerPlatform = Number(platformInfo.platformFee ?? 10);
 const delivery = wholesalers.size * (Number.isFinite(feePerDelivery) ? feePerDelivery : 40);
 const platformFee = wholesalers.size * (Number.isFinite(feePerPlatform) ? feePerPlatform : 10);
 return {subtotal, wholesalerCount:wholesalers.size, delivery, platformFee, total:subtotal+delivery+platformFee, validItems};
}
window.updateCartQty=(id, newQty)=>{
 const p=products.find(x=>x.id===id); if(!p) return;
 const entry=cart.find(x=>x.product_id===id); if(!entry) return;
 const qty=Number(newQty);
 if(!Number.isInteger(qty) || qty<Number(p.min_quantity)){
   toast(`Minimum order quantity for ${p.name} is ${p.min_quantity} ${p.unit}.`);
   showCart();
   return;
 }
 if(qty>Number(p.stock_quantity)){
   toast(`Only ${p.stock_quantity} ${p.unit} are available.`);
   showCart();
   return;
 }
 entry.quantity=qty;
 saveCart();
 showCart();
};
window.removeFromCart=id=>{
 cart=cart.filter(x=>x.product_id!==id);
 saveCart();
 toast("Product removed from cart.");
 showCart();
};
window.clearCart=()=>{
 cart=[];
 saveCart();
 toast("Cart cleared.");
 showCart();
};
function showCart(){
 const {subtotal, wholesalerCount, delivery, platformFee, total, validItems}=getCartTotals();
 openModal(`<h2>Your cart</h2><p>Adjust quantities or remove products before checkout. Amounts update automatically.</p>
 ${validItems.length?validItems.map(({item:x,product:p})=>`
   <div class="cart-item-row">
     <div class="cart-item-info">
       <b>${escapeHtml(p.name)}</b>
       <small>${escapeHtml(p.wholesaler_name)} · ${money(p.price)} / ${escapeHtml(p.unit)} · Min ${p.min_quantity} · Stock ${p.stock_quantity}</small>
     </div>
     <div class="cart-qty-wrap">
       <button type="button" class="qty-btn" onclick="updateCartQty(${p.id}, ${Number(x.quantity)-1})">−</button>
       <input type="number" class="qty-input" min="${p.min_quantity}" max="${p.stock_quantity}" value="${x.quantity}" onchange="updateCartQty(${p.id}, this.value)">
       <button type="button" class="qty-btn" onclick="updateCartQty(${p.id}, ${Number(x.quantity)+1})">+</button>
     </div>
     <div style="text-align:right;min-width:92px;">
       <b style="display:block;color:var(--navy);">${money(p.price*x.quantity)}</b>
       <button type="button" class="remove-btn" onclick="removeFromCart(${p.id})">Remove</button>
     </div>
   </div>`).join(""):'<p>Your cart is empty.</p>'}
 ${validItems.length?`<div class="cart-summary-box">
   <div class="cart-summary-row"><span>Products Amount (Wholesaler)</span><b>${money(subtotal)}</b></div>
   <div class="cart-summary-row"><span>Delivery Charges (${wholesalerCount} pickup${wholesalerCount>1?"s":""} · Captain)</span><b>${money(delivery)}</b></div>
   <div class="cart-summary-row"><span>Platform Fee (${wholesalerCount} order${wholesalerCount>1?"s":""})</span><b>${money(platformFee)}</b></div>
   <div class="cart-summary-row total"><span>Combined Total Payable (to Captain)</span><span>${money(total)}</span></div>
 </div>`:""}
 <div style="display:flex;gap:10px;margin-top:14px;">
   ${validItems.length?'<button type="button" class="btn btn-outline" id="clearCartBtn">Clear cart</button>':""}
   <button class="btn btn-primary" style="flex:1;" id="checkoutBtn" ${validItems.length?"":"disabled"}>Proceed to Confirm Order (${money(total)})</button>
 </div>`);
 if($("#clearCartBtn")) $("#clearCartBtn").onclick=clearCart;
 $("#checkoutBtn").onclick=checkout;
}

function buildUpiAppUrl(appKey, upiParams){
  if(!upiParams) return null;
  if(appKey==="phonepe") return `phonepe://pay?${upiParams}`;
  if(appKey==="gpay") return `tez://upi/pay?${upiParams}`;
  if(appKey==="paytm") return `paytmmp://pay?${upiParams}`;
  return `upi://pay?${upiParams}`;
}

window.copyUpiId = upiId => {
  if(navigator.clipboard?.writeText){
    navigator.clipboard.writeText(upiId).then(()=>toast(`Copied UPI ID: ${upiId}`)).catch(()=>toast(upiId));
  }else{
    toast(`UPI ID: ${upiId}`);
  }
};

async function loadPlatformInfo(){
  try{
    const info = await api("/auth/platform-info");
    platformInfo = info;
  }catch{}
}

async function checkout(){
 try{
  await loadPlatformInfo();
  const {subtotal, wholesalerCount, delivery, platformFee, total, validItems}=getCartTotals();
  if(!validItems.length){
    toast("Your cart is empty.");
    showCart();
    return;
  }
  const addresses=await api("/addresses");
  const shopTotals=new Map();
  for(const {item:x, product:p} of validItems){
    if(!shopTotals.has(p.wholesaler_id)){
      shopTotals.set(p.wholesaler_id, {
        name: p.wholesaler_name || "Wholesaler",
        upi: p.wholesaler_upi_id || "",
        amount: 0
      });
    }
    shopTotals.get(p.wholesaler_id).amount += Number(p.price) * Number(x.quantity);
  }
  const shopUpis=[...shopTotals.values()];
  const appLabels={phonepe:"PhonePe",gpay:"Google Pay",paytm:"Paytm",bhim:"BHIM / Any UPI App"};

  openModal(`<h2>Checkout &amp; Confirm Order</h2><p>Choose delivery address and payment method.</p>
  <div class="cart-summary-box" style="margin-bottom:12px;">
    <div class="cart-summary-row"><span>Products Amount</span><b>${money(subtotal)}</b></div>
    <div class="cart-summary-row"><span>Delivery Charges (${wholesalerCount} pickup${wholesalerCount>1?"s":""})</span><b>${money(delivery)}</b></div>
    <div class="cart-summary-row"><span>Platform Fee (${wholesalerCount} order${wholesalerCount>1?"s":""})</span><b>${money(platformFee)}</b></div>
    <div class="cart-summary-row total"><span>Combined Total Payable (to Captain)</span><span>${money(total)}</span></div>
  </div>
  <form id="checkoutForm"><div class="field"><label>Delivery address</label><select name="address_id" ${addresses.length?"required":""}>${addresses.map(a=>`<option value="${a.id}">${escapeHtml(a.label)} — ${escapeHtml(a.address_line)}, ${escapeHtml(a.city)}</option>`).join("")}</select></div><div class="notice">${addresses.length?"":"No saved address. Add a delivery address below."}</div>${addresses.length?"":`<div class="form-grid"><div class="field"><label>Recipient</label><input name="recipient_name" required></div><div class="field"><label>Mobile</label><input name="mobile" required></div><div class="field full"><label>Address</label><textarea name="address_line" required></textarea></div><div class="field"><label>City</label><input name="city" required></div><div class="field"><label>State</label><input name="state" value="Telangana" required></div><div class="field"><label>Pincode</label><input name="pincode" required></div><div class="field full"><label>Delivery GPS Coordinates (used to assign nearby RetailBridge Captains)</label><div style="display:flex;gap:8px;align-items:center;"><button type="button" class="mini-btn" id="captureAddrGeo">Share Location</button><small id="addrGeoStatus" style="color:var(--muted)">Optional</small></div><input type="hidden" name="latitude" id="addrLat"><input type="hidden" name="longitude" id="addrLng"></div></div>`}
  <div class="field"><label>Payment method</label>
    <select name="payment_method" id="checkoutPaymentMethod">
      <option value="cod">Cash on Delivery (Pay Captain on Delivery)</option>
      <option value="upi">UPI App Payment (PhonePe / GPay / Paytm / BHIM)</option>
      <option value="online">Razorpay Checkout (UPI / Cards / Netbanking)</option>
    </select>
  </div>
  <div id="upiPaymentBox" class="upi-box" hidden>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
      <strong style="color:var(--navy);font-size:13px;">UPI &amp; Razorpay Payment Gateway</strong>
      <span class="pill" id="gwModeBadge">${platformInfo.razorpayEnabled ? "Razorpay Live Gateway" : "UPI App Intent Gateway"}</span>
    </div>
    <div class="field" style="margin-top:0;" id="upiAppSelectWrap">
      <label>Select Supported UPI App *</label>
      <select name="upi_app" id="upiAppSelect">
        <option value="phonepe">PhonePe</option>
        <option value="gpay">Google Pay (GPay)</option>
        <option value="paytm">Paytm</option>
        <option value="bhim">BHIM / Any UPI App</option>
      </select>
    </div>
    <div id="upiPayLinksBox" class="upi-preview-list"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;">
      <button type="button" class="btn btn-primary" id="payWithGatewayBtn" style="flex:1;">Pay with UPI (${money(total)})</button>
    </div>
    <div class="upi-verify-box" id="upiVerifyBox">
      <small id="upiFlowHint" style="display:block;color:var(--muted);margin-bottom:6px;">
        1. Click Pay with UPI · 2. Supported UPI app opens · 3. Approve with your UPI PIN in app · 4. Gateway confirms transaction.
      </small>
      <label class="upi-check-row">
        <input type="checkbox" id="upiPaidCheck">
        <span>I approved the payment with my UPI PIN inside the UPI app</span>
      </label>
      <div class="field" style="margin:8px 0 6px;">
        <label>Gateway / UPI Transaction ID (auto-filled on Razorpay or optional UTR)</label>
        <input name="upi_ref" id="upiTxnRef" placeholder="e.g. pay_... or UTR / Ref number">
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <button type="button" class="mini-btn" id="verifyUpiBtn">Confirm Transaction via Gateway</button>
        <small id="upiVerifyStatus" style="color:var(--muted);font-weight:700;">Awaiting gateway payment confirmation</small>
      </div>
    </div>
  </div>
  <button class="btn btn-primary form-submit" id="placeOrderSubmitBtn" type="submit">Place Order (${money(total)})</button></form>`);

  let gatewayReceipt = null;

  const renderUpiLinks = () => {
    const method = $("#checkoutPaymentMethod")?.value || "cod";
    const appKey = $("#upiAppSelect")?.value || "phonepe";
    const appLabel = appLabels[appKey] || "UPI App";
    const box = $("#upiPayLinksBox");
    const appWrap = $("#upiAppSelectWrap");
    const payBtn = $("#payWithGatewayBtn");
    if (appWrap) appWrap.hidden = method === "online";
    if (payBtn) {
      payBtn.textContent = method === "online"
        ? `Pay with Razorpay (${money(total)}) →`
        : `Pay with UPI via ${appLabel} (${money(total)}) →`;
    }
    if (!box) return;
    const capUpi = platformInfo.captainUpiId || "";
    const capName = platformInfo.captainName || "RetailBridge Captain";
    if (capUpi) {
      const params = `pa=${encodeURIComponent(capUpi)}&pn=${encodeURIComponent(capName)}&am=${Number(total).toFixed(2)}&cu=INR&tn=${encodeURIComponent("RetailBridge Combined Order")}`;
      const appUrl = buildUpiAppUrl(appKey, params);
      const stdUrl = `upi://pay?${params}`;
      box.innerHTML = `<div class="upi-preview-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>🛵 <b>Captain (${escapeHtml(capName)})</b> · <code>${escapeHtml(capUpi)}</code></span>
          <b>${money(total)}</b>
        </div>
        <small style="display:block;color:var(--muted);margin-top:4px;">Includes Products (${money(subtotal)}) + Delivery (${money(delivery)}) + Platform Fee (${money(platformFee)}). Captain settles products amount with the wholesaler.</small>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          <a class="btn btn-outline upi-launch-link" id="directUpiAppLink" href="${escapeHtml(appUrl)}">Open ${escapeHtml(appLabel)} directly</a>
          ${appKey!=="bhim"?`<a class="btn btn-outline upi-launch-link" href="${escapeHtml(stdUrl)}">Other UPI App</a>`:""}
          <button type="button" class="mini-btn" onclick="copyUpiId('${escapeHtml(capUpi).replace(/'/g,"&#39;")}')">Copy Captain UPI</button>
        </div>
      </div>`;
    } else {
      box.innerHTML = `<div class="upi-preview-row"><span>🛵 Captain Combined Total (${money(total)})</span><small style="color:var(--muted);">Gateway handles collection; Captain UPI not yet added in Captain Profile.</small></div>`;
    }
    box.querySelectorAll(".upi-launch-link").forEach(a => {
      a.onclick = () => {
        $("#upiVerifyStatus").textContent = `Opened ${appLabel} — enter UPI PIN in app, then click Confirm Transaction.`;
      };
    });
  };

  let paymentChecked = false;
  const syncOrderBtnState = () => {
    const method = $("#checkoutPaymentMethod")?.value || "cod";
    const isGateway = method === "upi" || method === "online";
    const submitBtn = $("#placeOrderSubmitBtn");
    if (!submitBtn) return;
    if (!isGateway) {
      submitBtn.disabled = false;
      submitBtn.textContent = `Place Order (${money(total)})`;
      return;
    }
    const ready = Boolean(gatewayReceipt?.verified) || (Boolean($("#upiPaidCheck")?.checked) && paymentChecked);
    submitBtn.disabled = !ready;
    submitBtn.textContent = ready ? `Place Order (${money(total)})` : "Complete UPI / Razorpay Payment First";
  };

  const confirmWithGateway = async (verifyPayload) => {
    const res = await api("/payments/razorpay/verify", {
      method: "POST",
      body: JSON.stringify({
        ...verifyPayload,
        amount_rupees: total
      })
    });
    gatewayReceipt = res;
    paymentChecked = true;
    if ($("#upiPaidCheck")) $("#upiPaidCheck").checked = true;
    if ($("#upiTxnRef") && res.razorpay_payment_id) $("#upiTxnRef").value = res.razorpay_payment_id;
    $("#upiVerifyStatus").textContent = `✅ Confirmed (${res.razorpay_payment_id})`;
    syncOrderBtnState();
    toast(res.message || "Payment confirmed by gateway.");
    return res;
  };

  $("#payWithGatewayBtn").onclick = async () => {
    const method = $("#checkoutPaymentMethod")?.value || "upi";
    const appKey = $("#upiAppSelect")?.value || "phonepe";
    const appLabel = appLabels[appKey] || "UPI App";
    try {
      $("#upiVerifyStatus").textContent = "Creating gateway payment order...";
      const gwOrder = await api("/payments/razorpay/order", {
        method: "POST",
        body: JSON.stringify({ type: "checkout", items: cart })
      });

      if (gwOrder.configured && gwOrder.keyId) {
        const RazorpayCtor = await loadRazorpaySdk();
        if (RazorpayCtor) {
          const rzpOptions = {
            key: gwOrder.keyId,
            amount: gwOrder.order.amount,
            currency: gwOrder.order.currency || "INR",
            name: "RetailBridge",
            description: `Combined Order (Captain: ${gwOrder.receiverName || "Delivery"})`,
            order_id: gwOrder.order.id,
            prefill: {
              name: currentUser?.owner_name || "",
              email: currentUser?.email || "",
              contact: currentUser?.mobile || ""
            },
            theme: { color: "#FD6101" },
            ...(method === "upi"
              ? {
                  config: {
                    display: {
                      blocks: {
                        upi: { name: "Pay with UPI Apps", instruments: [{ method: "upi" }] }
                      },
                      sequence: ["block.upi"],
                      preferences: { show_default_blocks: false }
                    }
                  }
                }
              : {}),
            handler: async (resp) => {
              try {
                await confirmWithGateway({
                  mode: "razorpay",
                  razorpay_order_id: resp.razorpay_order_id,
                  razorpay_payment_id: resp.razorpay_payment_id,
                  razorpay_signature: resp.razorpay_signature
                });
              } catch (err) {
                $("#upiVerifyStatus").textContent = "❌ " + err.message;
                toast(err.message);
              }
            },
            modal: {
              ondismiss: () => {
                if (!paymentChecked) {
                  $("#upiVerifyStatus").textContent = "Checkout closed before payment completed.";
                }
              }
            }
          };
          const rzp = new RazorpayCtor(rzpOptions);
          rzp.open();
          $("#upiVerifyStatus").textContent = "Razorpay UPI checkout opened — approve payment in your UPI app.";
          return;
        }
      }

      if (method === "online" && !gwOrder.configured) {
        toast("Add RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET in .env for Card/Netbanking, or pay via UPI App below.");
      }

      const directLink = $("#directUpiAppLink");
      if (directLink?.href) {
        window.location.href = directLink.href;
      }
      if ($("#upiTxnRef")) {
        $("#upiTxnRef").dataset.gwOrderId = gwOrder.order.id;
      }
      $("#upiVerifyStatus").textContent = `Opened ${appLabel} for ${money(total)} — approve with UPI PIN, then click Confirm Transaction.`;
      toast(`Complete payment of ${money(total)} in ${appLabel} and confirm below.`);
    } catch (err) {
      $("#upiVerifyStatus").textContent = "❌ " + err.message;
      toast(err.message);
    }
  };

  $("#checkoutPaymentMethod").onchange = e => {
    const isGateway = e.target.value === "upi" || e.target.value === "online";
    $("#upiPaymentBox").hidden = !isGateway;
    if (isGateway) renderUpiLinks();
    syncOrderBtnState();
  };
  $("#upiAppSelect").onchange = renderUpiLinks;
  $("#upiPaidCheck").onchange = e => {
    paymentChecked = e.target.checked;
    $("#upiVerifyStatus").textContent = paymentChecked
      ? "✅ UPI PIN approved — click Confirm Transaction or Place Order"
      : "Awaiting gateway payment confirmation";
    syncOrderBtnState();
  };
  $("#verifyUpiBtn").onclick = async () => {
    try {
      const refVal = $("#upiTxnRef")?.value?.trim() || "";
      const gwOrderId = $("#upiTxnRef")?.dataset.gwOrderId || undefined;
      await confirmWithGateway({
        mode: "upi_intent_gateway",
        razorpay_order_id: gwOrderId,
        upi_app: $("#upiAppSelect")?.value || "phonepe",
        upi_ref: refVal || undefined
      });
    } catch (err) {
      toast(err.message);
    }
  };

  if($("#captureAddrGeo")){
   $("#captureAddrGeo").onclick=()=>{
    if(!("geolocation" in navigator)){$("#addrGeoStatus").textContent="Geolocation unavailable";return;}
    $("#addrGeoStatus").textContent="Requesting location permission...";
    navigator.geolocation.getCurrentPosition(pos=>{
     $("#addrLat").value=pos.coords.latitude.toFixed(8);
     $("#addrLng").value=pos.coords.longitude.toFixed(8);
     $("#addrGeoStatus").textContent=`Captured (${$("#addrLat").value}, ${$("#addrLng").value})`;
    },err=>{$("#addrGeoStatus").textContent="Permission declined: "+err.message;},{enableHighAccuracy:true,timeout:10000});
   };
  }
  const addrInput = $("#checkoutForm [name='address_line']");
  if (addrInput && platformInfo.googleMapsEnabled && platformInfo.googleMapsApiKey) {
    loadGoogleMapsSdk(platformInfo.googleMapsApiKey).then(g => {
      if (!g?.maps?.places) return;
      const ac = new g.maps.places.Autocomplete(addrInput, { componentRestrictions: { country: "in" } });
      ac.addListener("place_changed", () => {
        const place = ac.getPlace();
        if (place?.geometry?.location) {
          if ($("#addrLat")) $("#addrLat").value = place.geometry.location.lat().toFixed(8);
          if ($("#addrLng")) $("#addrLng").value = place.geometry.location.lng().toFixed(8);
          if ($("#addrGeoStatus")) $("#addrGeoStatus").textContent = "Google Maps location locked";
        }
      });
    });
  }
  $("#checkoutForm").onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target),v=Object.fromEntries(f.entries());
  const isGateway = v.payment_method === "upi" || v.payment_method === "online";
  if(isGateway && (!gatewayReceipt?.verified && (!paymentChecked || !$("#upiPaidCheck").checked))){
    toast("Please pay via UPI / Razorpay and confirm the transaction before placing the order.");
    return;
  }
  let aid=v.address_id;if(!aid){const a=await api("/addresses",{method:"POST",body:JSON.stringify({...v,label:"Shop",is_default:true})});aid=a.id;}
  const d=await api("/orders",{method:"POST",body:JSON.stringify({
    address_id: Number(aid),
    payment_method: v.payment_method,
    payment_verified: isGateway,
    payment_gateway: gatewayReceipt?.payment_gateway || (isGateway ? "upi_intent_gateway" : undefined),
    razorpay_order_id: gatewayReceipt?.razorpay_order_id || undefined,
    razorpay_payment_id: gatewayReceipt?.razorpay_payment_id || undefined,
    razorpay_signature: gatewayReceipt?.razorpay_signature || undefined,
    payment_proof: gatewayReceipt?.payment_proof || undefined,
    items: cart
  })});
  cart=[];saveCart();renderProducts();if($("#retailerMarket")) renderRetailerResults();
  openModal(`<h2>Order placed!</h2><p>Your order has been sent to the wholesaler and nearby RetailBridge Captains are being notified.</p>${d.orders.map(o=>`<div class="cart-line"><b>${escapeHtml(o.order_number)} · ${escapeHtml(o.wholesaler_name || "")}</b><span class="status">${o.dispatch?.matched>0?`Notified ${o.dispatch.matched} captain(s)`:"Pending captain match"}</span></div>`).join("")}<button class="btn btn-primary form-submit" id="goOrders">View my orders</button>`);
  $("#goOrders").onclick=()=>{ closeModal();loadOrders();};}catch(err){toast(err.message);}};
 }catch(e){toast(e.message);}
}

function renderLanding(){
  const tpl=$("#landingTemplate"), app=$("#app");
  if(!tpl || !app) return;
  app.innerHTML="";
  app.appendChild(tpl.content.cloneNode(true));
  renderProducts();
  $("#joinBtn").onclick=()=>renderAuthPage("register");
  $("#nearbyJoin").onclick=()=>renderAuthPage("register");
  $("#ctaRegister").onclick=()=>renderAuthPage("register");
  $("#exploreBtn").onclick=()=>$("#products").scrollIntoView({behavior:"smooth"});
  $("#searchBox").oninput=e=>{
    const q=e.target.value.trim().toLowerCase();
    renderProducts(products.filter(p=>
      p.name.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      (p.wholesaler_name||"").toLowerCase().includes(q)
    ));
  };
}

async function toggleWholesalerAvailability(){
  if(!currentUser || currentUser.role!=="wholesaler") return;
  const nextOnline = !(currentUser.is_online !== false);
  try{
    const res = await api("/auth/availability", {
      method: "PATCH",
      body: JSON.stringify({ is_online: nextOnline })
    });
    currentUser = res.user;
    toast(res.message);
    await loadProducts();
    renderDashboard();
  }catch(err){toast(err.message);}
}

function renderDashboard(){
 if(currentUser?.role==="captain"){window.location.replace("/captain/");return;}
 if(currentUser?.role==="admin"){window.location.replace("/admin/");return;}
 const app=$("#app");if(!currentUser){renderAuthPage("login");return;}
 renderNav();
 const isWholesaler = currentUser.role === "wholesaler";
 const isOnline = currentUser.is_online !== false;
 app.innerHTML=`<section class="dashboard">
   <div class="dash-head">
     <div>
       <span class="eyebrow">${currentUser.role.toUpperCase()} DASHBOARD</span>
       <h2>Welcome, ${escapeHtml(currentUser.owner_name)}</h2>
       <p>${escapeHtml(currentUser.shop_name)} · Username: ${escapeHtml(currentUser.username)}${isWholesaler && currentUser.upi_id ? ` · UPI: ${escapeHtml(currentUser.upi_id)}` : ""}</p>
     </div>
     <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
       ${isWholesaler ? `<span class="shop-status-pill ${isOnline?"online":"offline"}">${isOnline?"ONLINE (Visible)":"OFFLINE (Hidden)"}</span><button class="btn btn-outline" id="shopAvailBtn">${isOnline?"Go Offline":"Go Online"}</button>` : ""}
       <button class="btn btn-outline" id="editProfileTopBtn">Edit Profile</button>
       <button class="btn btn-light" id="logoutBtn">Log out</button>
     </div>
   </div>
   <div class="dash-grid">
     <div class="dash-card">
       <h3>${isWholesaler?"Manage products":"Browse wholesale products"}</h3>
       <p>${isWholesaler?"Add, edit, or delete products, set minimum quantities and manage stock.":"Browse categories, search wholesaler shops, sort & add products to cart."}</p>
       <button class="btn btn-primary" id="primaryAction">${isWholesaler?"Manage products":"Browse products"}</button>
     </div>
     <div class="dash-card">
       <h3>${isWholesaler?"Incoming Orders & Delivery":"My orders"}</h3>
       <p>${isWholesaler?"View incoming order IDs, ordered items, assigned/accepted captains & schedule deliveries.":"View ordered products, totals, and live delivery status."}</p>
       <button class="btn btn-outline" id="ordersAction">${isWholesaler?"Incoming & Delivery":"View orders"}</button>
     </div>
     ${isWholesaler
       ? `<div class="dash-card">
           <h3>Shop Visibility (${isOnline?"ONLINE":"OFFLINE"})</h3>
           <p>${isOnline?"Your shop is ONLINE. Retailers can see and order your active products.":"Your shop is OFFLINE. None of your products are visible to retailers."}</p>
           <button class="btn btn-outline" id="thirdAction">${isOnline?"Switch to Offline":"Switch to Online"}</button>
         </div>`
       : `<div class="dash-card">
           <h3>Shopping cart</h3>
           <p>Review cart items and confirm your wholesale order.</p>
           <button class="btn btn-outline" id="thirdAction">Open cart (${cart.length})</button>
         </div>`}
   </div>
   <div id="dashContent" class="dash-panel"><h3>Getting started</h3><p>Select an action above to continue.</p></div>
 </section>`;
 if($("#shopAvailBtn")) $("#shopAvailBtn").onclick=toggleWholesalerAvailability;
 $("#editProfileTopBtn").onclick=openEditProfileModal;
 $("#logoutBtn").onclick=logoutUser;
 $("#primaryAction").onclick=()=>isWholesaler?productForm():browseDashboard();
 $("#ordersAction").onclick=()=>loadOrders();
 $("#thirdAction").onclick=()=>isWholesaler?toggleWholesalerAvailability():showCart();
 if(isWholesaler) productForm();
 else browseDashboard();
}

function getMarketplaceCategories(){
 const counts=new Map();
 for(const p of products){
   const key=String(p.category||"").trim();
   if(!key) continue;
   counts.set(key.toLowerCase(), (counts.get(key.toLowerCase())||0)+1);
 }
 const list=PRODUCT_CATEGORIES.map(c=>({
   value: c.value,
   icon: c.icon,
   count: counts.get(c.value.toLowerCase()) || 0
 }));
 const known=new Set(PRODUCT_CATEGORIES.map(c=>c.value.toLowerCase()));
 for(const p of products){
   const cat=String(p.category||"").trim();
   if(cat && !known.has(cat.toLowerCase())){
     known.add(cat.toLowerCase());
     list.push({ value: cat, icon: "🛒", count: counts.get(cat.toLowerCase()) || 0 });
   }
 }
 return list;
}

function getWholesalerShops(){
 const map=new Map();
 for(const p of products){
   const id=String(p.wholesaler_id);
   if(!map.has(id)){
     map.set(id, {
       id: p.wholesaler_id,
       name: p.wholesaler_name || "Wholesale Shop",
       address: p.wholesaler_address || "",
       count: 0
     });
   }
   map.get(id).count++;
 }
 return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name));
}

function getFilteredProducts(){
 const q=marketplaceState.search.trim().toLowerCase();
 const list=products.filter(p=>{
   if(marketplaceState.category!=="ALL" && String(p.category||"").trim().toLowerCase()!==marketplaceState.category.toLowerCase()) return false;
   if(marketplaceState.wholesalerId && String(p.wholesaler_id)!==String(marketplaceState.wholesalerId)) return false;
   if(marketplaceState.inStockOnly && Number(p.stock_quantity)<=0) return false;
   if(q){
     const hay=`${p.name||""} ${p.category||""} ${p.description||""} ${p.wholesaler_name||""}`.toLowerCase();
     if(!hay.includes(q)) return false;
   }
   return true;
 });
 const sorted=[...list];
 if(marketplaceState.sort==="price_asc") sorted.sort((a,b)=>Number(a.price)-Number(b.price));
 else if(marketplaceState.sort==="price_desc") sorted.sort((a,b)=>Number(b.price)-Number(a.price));
 else if(marketplaceState.sort==="min_qty_asc") sorted.sort((a,b)=>Number(a.min_quantity)-Number(b.min_quantity));
 else if(marketplaceState.sort==="name_asc") sorted.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
 else sorted.sort((a,b)=>Number(b.id)-Number(a.id));
 return sorted;
}

window.selectCategoryFilter=cat=>{
 marketplaceState.category=cat;
 renderRetailerResults();
};

window.filterByWholesaler=wholesalerId=>{
 marketplaceState.wholesalerId=String(wholesalerId);
 marketplaceState.category="ALL";
 if(currentUser?.role==="retailer"){
   if(!$("#retailerMarket")) browseDashboard();
   else renderRetailerResults();
   const panel=$("#retailerMarket");
   if(panel) panel.scrollIntoView({behavior:"smooth",block:"start"});
   return;
 }
 const shop=getWholesalerShops().find(s=>String(s.id)===String(wholesalerId));
 const filtered=products.filter(p=>String(p.wholesaler_id)===String(wholesalerId));
 renderProducts(filtered);
 if(shop) toast(`Showing all products from ${shop.name}`);
};

window.clearWholesalerFilter=()=>{
 marketplaceState.wholesalerId="";
 renderRetailerResults();
};

window.resetMarketplaceFilters=()=>{
 marketplaceState.search="";
 marketplaceState.category="ALL";
 marketplaceState.wholesalerId="";
 marketplaceState.sort="newest";
 marketplaceState.inStockOnly=false;
 if($("#retailerSearchInput")) $("#retailerSearchInput").value="";
 if($("#retailerSortSelect")) $("#retailerSortSelect").value="newest";
 if($("#retailerShopSelect")) $("#retailerShopSelect").value="";
 if($("#retailerStockToggle")) $("#retailerStockToggle").checked=false;
 renderRetailerResults();
};

function renderRetailerResults(){
 const catMenu=$("#retailerCatMenu");
 const shopSelect=$("#retailerShopSelect");
 const shopMatchBox=$("#retailerShopMatches");
 const activeShopBanner=$("#activeWholesalerBanner");
 const countEl=$("#retailerResultCount");
 const grid=$("#retailerProductGrid");
 if(!grid) return;

 const categories=getMarketplaceCategories();
 if(catMenu){
   catMenu.innerHTML=`<button type="button" class="cat-pill ${marketplaceState.category==="ALL"?"active":""}" onclick="selectCategoryFilter('ALL')">🛒 All Categories <span>${products.length}</span></button>`+
     categories.map(c=>`<button type="button" class="cat-pill ${marketplaceState.category.toLowerCase()===c.value.toLowerCase()?"active":""}" onclick="selectCategoryFilter('${escapeHtml(c.value).replace(/'/g,"&#39;")}')">${c.icon} ${escapeHtml(c.value)} <span>${c.count}</span></button>`).join("");
 }

 const shops=getWholesalerShops();
 if(shopSelect){
   shopSelect.innerHTML=`<option value="">All Wholesaler Shops (${shops.length})</option>`+
     shops.map(s=>`<option value="${s.id}" ${String(marketplaceState.wholesalerId)===String(s.id)?"selected":""}>${escapeHtml(s.name)} (${s.count})</option>`).join("");
 }

 const q=marketplaceState.search.trim().toLowerCase();
 if(shopMatchBox){
   const matchingShops=q?shops.filter(s=>s.name.toLowerCase().includes(q)):[];
   if(matchingShops.length && !marketplaceState.wholesalerId){
     shopMatchBox.hidden=false;
     shopMatchBox.innerHTML=`<span class="shop-match-label">Matching Wholesaler Shops:</span>`+
       matchingShops.map(s=>`<button type="button" class="shop-match-pill" onclick="filterByWholesaler(${s.id})">🏪 ${escapeHtml(s.name)} (${s.count} products)</button>`).join("");
   }else{
     shopMatchBox.hidden=true;
     shopMatchBox.innerHTML="";
   }
 }

 const activeShop=marketplaceState.wholesalerId?shops.find(s=>String(s.id)===String(marketplaceState.wholesalerId)):null;
 if(activeShopBanner){
   if(activeShop){
     activeShopBanner.hidden=false;
     activeShopBanner.innerHTML=`<div><strong>🏪 ${escapeHtml(activeShop.name)}</strong><small>${activeShop.address?escapeHtml(activeShop.address)+" · ":""}Showing all ${activeShop.count} product(s) from this wholesale shop</small></div><button type="button" class="btn btn-outline" onclick="clearWholesalerFilter()">← All Wholesaler Shops</button>`;
   }else{
     activeShopBanner.hidden=true;
     activeShopBanner.innerHTML="";
   }
 }

 const filtered=getFilteredProducts();
 if(countEl){
   const hasFilter=Boolean(marketplaceState.search.trim() || marketplaceState.category!=="ALL" || marketplaceState.wholesalerId || marketplaceState.inStockOnly || marketplaceState.sort!=="newest");
   countEl.innerHTML=`<span>Showing <b>${filtered.length}</b> of ${products.length} wholesale products</span>${hasFilter?'<button type="button" class="link-btn" onclick="resetMarketplaceFilters()">Reset all filters</button>':""}`;
 }

 grid.innerHTML=filtered.length
   ? filtered.map((p,i)=>renderProductCard(p,i)).join("")
   : `<div class="empty">No products match your search or filters. <button type="button" class="link-btn" onclick="resetMarketplaceFilters()">Clear filters</button></div>`;
}

function browseDashboard(){
 const c=$("#dashContent");
 if(!c) return;
 c.innerHTML=`<div id="retailerMarket" class="retailer-market">
   <div class="market-head">
     <div>
       <h3>Wholesale Products</h3>
       <p>Browse by category, search wholesaler shops or products, sort prices, and click any wholesaler shop name to view all their items.</p>
     </div>
   </div>
   <div class="market-toolbar">
     <div class="market-search-wrap">
       <span class="search-icon">🔍</span>
       <input id="retailerSearchInput" class="market-search" placeholder="Search products or wholesaler shops..." value="${escapeHtml(marketplaceState.search)}">
     </div>
     <select id="retailerShopSelect" class="market-select" aria-label="Filter by wholesaler shop"></select>
     <select id="retailerSortSelect" class="market-select" aria-label="Sort products">
       <option value="newest" ${marketplaceState.sort==="newest"?"selected":""}>Sort: Newest First</option>
       <option value="price_asc" ${marketplaceState.sort==="price_asc"?"selected":""}>Price: Low to High</option>
       <option value="price_desc" ${marketplaceState.sort==="price_desc"?"selected":""}>Price: High to Low</option>
       <option value="min_qty_asc" ${marketplaceState.sort==="min_qty_asc"?"selected":""}>Min Quantity: Low to High</option>
       <option value="name_asc" ${marketplaceState.sort==="name_asc"?"selected":""}>Name: A to Z</option>
     </select>
     <label class="stock-check"><input type="checkbox" id="retailerStockToggle" ${marketplaceState.inStockOnly?"checked":""}> In stock only</label>
   </div>
   <div id="retailerShopMatches" class="shop-matches" hidden></div>
   <div class="cat-menu-wrap">
     <div class="cat-menu-label">Categories</div>
     <div id="retailerCatMenu" class="cat-menu"></div>
   </div>
   <div id="activeWholesalerBanner" class="active-shop-banner" hidden></div>
   <div id="retailerResultCount" class="result-count-bar"></div>
   <div id="retailerProductGrid" class="product-grid"></div>
 </div>`;

 $("#retailerSearchInput").oninput=e=>{
   marketplaceState.search=e.target.value;
   renderRetailerResults();
 };
 $("#retailerShopSelect").onchange=e=>{
   marketplaceState.wholesalerId=e.target.value;
   renderRetailerResults();
 };
 $("#retailerSortSelect").onchange=e=>{
   marketplaceState.sort=e.target.value;
   renderRetailerResults();
 };
 $("#retailerStockToggle").onchange=e=>{
   marketplaceState.inStockOnly=e.target.checked;
   renderRetailerResults();
 };
 renderRetailerResults();
}

async function productForm(editId=null){
 const c=$("#dashContent");
 let rows=[];try{rows=await api("/products/mine");}catch(e){c.innerHTML=`<p>${escapeHtml(e.message)}</p>`;return;}
 const selected=editId?rows.find(p=>p.id===editId):null;
 const selectedCat=selected?.category || "";
 const catInPreset=PRODUCT_CATEGORIES.some(cat=>cat.value.toLowerCase()===selectedCat.toLowerCase());
 const selectedUnit=selected?.unit || "bag";
 const unitInPreset=BULK_UNITS.some(u=>u.value.toLowerCase()===selectedUnit.toLowerCase());
 c.innerHTML=`<h3>${selected?"Edit product":"Add a product"}</h3>
 <form id="productForm" class="form-grid" enctype="multipart/form-data"><input type="hidden" name="is_active" value="${selected?.is_active===0?"false":"true"}">
 <div class="field"><label>Product name *</label><input name="name" required value="${escapeHtml(selected?.name||"")}"></div>
 <div class="field"><label>Category *</label>
   <select name="category" required>
     <option value="">Select category</option>
     ${!catInPreset && selectedCat ? `<option value="${escapeHtml(selectedCat)}" selected>${escapeHtml(selectedCat)}</option>` : ""}
     ${PRODUCT_CATEGORIES.map(cat=>`<option value="${escapeHtml(cat.value)}" ${selectedCat.toLowerCase()===cat.value.toLowerCase()?"selected":""}>${cat.icon} ${escapeHtml(cat.value)}</option>`).join("")}
   </select>
 </div>
 <div class="field"><label>Price (₹ per unit) *</label><input name="price" type="number" min=".01" step=".01" required value="${selected?.price??""}"></div>
 <div class="field"><label>Minimum quantity *</label><input name="min_quantity" type="number" min="1" step="1" value="${selected?.min_quantity??1}" required></div>
 <div class="field"><label>Available stock *</label><input name="stock_quantity" type="number" min="0" step="1" value="${selected?.stock_quantity??100}" required></div>
 <div class="field"><label>Unit *</label>
   <select name="unit" required>
     ${!unitInPreset && selectedUnit ? `<option value="${escapeHtml(selectedUnit)}" selected>${escapeHtml(selectedUnit)}</option>` : ""}
     ${BULK_UNITS.map(u=>`<option value="${escapeHtml(u.value)}" ${selectedUnit.toLowerCase()===u.value.toLowerCase()?"selected":""}>${escapeHtml(u.label)}</option>`).join("")}
   </select>
 </div>
 <div class="field full"><label>Description</label><textarea name="description">${escapeHtml(selected?.description||"")}</textarea></div>
 <div class="field full"><label>Product image (JPG, PNG or WEBP; max 5 MB)</label><input name="image" type="file" accept="image/jpeg,image/png,image/webp" id="productImage">${selected?.image_url?`<img src="${escapeHtml(selected.image_url)}" alt="Current product image" style="display:block;max-width:140px;max-height:120px;object-fit:contain;background:#fff;padding:4px;border-radius:8px;border:1px solid var(--line);margin-top:8px">`:""}<img id="imagePreview" alt="Image preview" style="display:none;max-width:140px;max-height:120px;object-fit:contain;background:#fff;padding:4px;border-radius:8px;border:1px solid var(--line);margin-top:8px"></div>
 <div class="field full"><button class="btn btn-primary">${selected?"Save changes":"Add product"}</button> ${selected?'<button type="button" class="btn btn-light" id="cancelEdit">Cancel edit</button>':""}</div></form>
 <h3>Your product listings</h3><div id="myProducts">${rows.length?rows.map(p=>{
   const appr=String(p.approval_status||"APPROVED").toUpperCase();
   const apprLabel=appr==="PENDING"?"⏳ Pending Admin Approval":appr==="REJECTED"?`✕ Rejected${p.rejection_reason?" ("+p.rejection_reason+")":""}`:"✓ Approved";
   return `<div class="product-list-card"><div class="product-list-top"><div><b>${escapeHtml(p.name)}</b><small style="display:block;color:var(--muted);">${escapeHtml(p.category)} · ${p.is_active?"On sale":"Removed from sale"} · ${money(p.price)} / ${escapeHtml(p.unit)} · Stock ${p.stock_quantity} · Min ${p.min_quantity}</small><small style="display:block;font-weight:700;color:${appr==="APPROVED"?"#15803d":appr==="REJECTED"?"#b91c1c":"#c2410c"};margin-top:2px;">${escapeHtml(apprLabel)}</small></div><button type="button" class="icon-delete-btn" onclick="deleteProductPermanent(${p.id})" title="Delete product">🗑️</button></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;"><button class="mini-btn" onclick="editProduct(${p.id})">Edit</button> ${p.is_active?`<button class="mini-btn" onclick="removeProduct(${p.id})">Hide from sale</button>`:'<button class="mini-btn" onclick="restoreProduct(${p.id})">Relist</button>'}</div></div>`;
 }).join(""):'<p>You have not listed any products yet.</p>'}</div>`;
 $("#productImage").onchange=e=>{const file=e.target.files[0],preview=$("#imagePreview");if(!file){preview.style.display="none";return;}if(file.size>5*1024*1024){toast("Image must be 5 MB or smaller.");e.target.value="";preview.style.display="none";return;}preview.src=URL.createObjectURL(file);preview.style.display="block";};
 if(selected)$("#cancelEdit").onclick=()=>productForm();
 $("#productForm").onsubmit=async e=>{e.preventDefault();try{const data=new FormData(e.target);await api(selected?`/products/${selected.id}`:"/products",{method:selected?"PUT":"POST",body:data});toast(selected?"Product updated.":"Product added.");await loadProducts();productForm();}catch(err){toast(err.message);}};
}

window.editProduct=id=>productForm(id);
window.removeProduct=async id=>{if(!confirm("Hide this product from sale?"))return;try{await api("/products/"+id,{method:"DELETE"});toast("Product hidden from sale.");await loadProducts();productForm();}catch(e){toast(e.message);}};
window.deleteProductPermanent=async id=>{if(!confirm("Permanently delete this product from your listings?"))return;try{await api("/products/"+id+"?permanent=true",{method:"DELETE"});toast("Product deleted.");await loadProducts();productForm();}catch(e){toast(e.message);}};
window.restoreProduct=async id=>{try{const rows=await api("/products/mine"),p=rows.find(x=>x.id===id);if(!p)return;const fd=new FormData();["name","category","description","price","min_quantity","stock_quantity","unit"].forEach(k=>fd.append(k,p[k]??""));fd.append("is_active","true");await api(`/products/${id}`,{method:"PUT",body:fd});toast("Product relisted.");productForm();}catch(e){toast(e.message);}};

function renderOrderItemsList(items = []) {
 if (!items.length) return `<p style="color:var(--muted);font-size:13px;">No product items recorded.</p>`;
 return `<div class="order-items-box">
   <div class="order-items-title">Ordered Products (${items.length})</div>
   ${items.map(i => `
     <div class="order-item-row">
       <div class="order-item-main">
         ${i.image_url ? `<img src="${escapeHtml(i.image_url)}" alt="${escapeHtml(i.product_name)}" class="order-item-thumb">` : `<span class="order-item-icon">${getCategoryIcon(i.category || "")}</span>`}
         <div>
           <b>${escapeHtml(i.product_name)}</b>
           <small>${i.category ? `${escapeHtml(i.category)} · ` : ""}${money(i.unit_price)} / ${escapeHtml(i.unit || "unit")} × ${i.quantity}</small>
         </div>
       </div>
       <strong class="order-item-total">${money(i.line_total ?? (Number(i.unit_price || 0) * Number(i.quantity || 0)))}</strong>
     </div>
   `).join("")}
 </div>`;
}

function renderCaptainAssignmentDetails(o) {
 if (o.provider === "own_vehicle") {
   return `<div class="captain-status-box">
     <div class="captain-box-head"><strong>🚚 Delivery: Wholesaler Own Vehicle</strong><span class="status">${escapeHtml(o.delivery_status || "ASSIGNED")}</span></div>
     <small>Driver: ${escapeHtml(o.driver_name || "Not specified")}${o.driver_mobile ? ` · ${escapeHtml(o.driver_mobile)}` : ""}${o.vehicle_details ? ` · Vehicle: ${escapeHtml(o.vehicle_details)}` : ""}</small>
   </div>`;
 }

 const acceptedBlock = o.captain_id ? `
   <div class="accepted-captain-row">
     ${o.captain_photo_url ? `<img src="${escapeHtml(o.captain_photo_url)}" alt="${escapeHtml(o.captain_name || "Captain")}" class="cap-mini-avatar">` : `<div class="cap-mini-avatar cap-mini-fallback">🛵</div>`}
     <div style="flex:1;">
       <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
         <span class="cap-badge accepted">ACCEPTED CAPTAIN</span>
         <b>Captain ID #${o.captain_id}</b> · <strong>${escapeHtml(o.captain_name || o.driver_name || "Captain")}</strong>
       </div>
       <small style="display:block;color:var(--muted);margin-top:2px;">
         ${o.captain_mobile || o.driver_mobile ? `Mobile: ${escapeHtml(o.captain_mobile || o.driver_mobile)} · ` : ""}${o.captain_vehicle_type ? `${escapeHtml(o.captain_vehicle_type.toUpperCase())}` : ""}${o.captain_vehicle_number ? ` (${escapeHtml(o.captain_vehicle_number)})` : ""}${o.distance_km ? ` · ${o.distance_km} km` : ""}${o.accepted_at ? ` · Accepted: ${new Date(o.accepted_at).toLocaleString()}` : ""}
       </small>
     </div>
   </div>` : `<div style="font-size:13px;color:var(--muted);margin-bottom:6px;">No captain has accepted yet.</div>`;

 const assignments = Array.isArray(o.assignments) ? o.assignments : [];
 const assignedList = assignments.length ? `
   <div class="assigned-list">
     <div class="assigned-list-title">Assigned / Notified Captains (${assignments.length})</div>
     ${assignments.map(a => `
       <div class="assigned-row">
         <div>
           <b>Captain ID #${a.captain_id}</b> · ${escapeHtml(a.captain_name || "Captain")}
           <small>${a.captain_mobile ? escapeHtml(a.captain_mobile) : ""}${a.vehicle_type ? ` · ${escapeHtml(a.vehicle_type.toUpperCase())}` : ""}${a.vehicle_number ? ` (${escapeHtml(a.vehicle_number)})` : ""}${a.distance_km !== null && a.distance_km !== undefined ? ` · ${a.distance_km} km` : ""}</small>
         </div>
         <span class="cap-badge ${String(a.status || "").toLowerCase()}">${escapeHtml(a.status)}</span>
       </div>
     `).join("")}
   </div>` : `<small style="color:var(--muted);">No captains have been assigned/offered yet. Use Delivery Scheduling to dispatch nearby captains.</small>`;

 return `<div class="captain-status-box">
   <div class="captain-box-head">
     <strong>🛵 Captain Assignment &amp; Acceptance</strong>
     <span class="status">${escapeHtml(o.delivery_status || "PENDING")}</span>
   </div>
   ${acceptedBlock}
   ${assignedList}
 </div>`;
}

window.cancelOrder = async id => {
 if (!confirm("Cancel this order before the captain picks it up?")) return;
 try {
   const res = await api(`/orders/${id}/cancel`, { method: "POST" });
   toast(res.message || "Order cancelled.");
   await loadProducts();
   await loadOrders();
 } catch (e) {
   toast(e.message);
 }
};

window.deleteOrder = async id => {
 if (!confirm("Delete this order?")) return;
 try {
   const res = await api(`/orders/${id}`, { method: "DELETE" });
   toast(res.message || "Order deleted.");
   await loadOrders();
 } catch (e) {
   toast(e.message);
 }
};

async function loadOrders(){
 const c=$("#dashContent");c.innerHTML="<p>Loading orders...</p>";
 try{
   const isWholesaler = currentUser.role === "wholesaler";
   const rows=await api(isWholesaler ? "/orders/incoming" : "/orders/mine");

   if (!isWholesaler) {
     c.innerHTML=`<h3>Your Orders</h3>${rows.length?rows.map(o=>{
       const canCancel = o.status !== "cancelled" && o.status !== "delivered" && !["PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"].includes(o.delivery_status);
       return `
       <div class="dash-panel order-card">
         <div class="order-card-top-actions">
           <span class="status">${escapeHtml(o.status)} · Delivery: ${escapeHtml(o.delivery_status || "PENDING")}</span>
           <button type="button" class="icon-delete-btn" onclick="deleteOrder(${o.id})" title="Delete order">🗑️</button>
         </div>
         <div class="dash-head" style="margin-bottom:12px;">
           <div>
             <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
               <span class="id-pill">Order ID #${o.id}</span>
               <b>${escapeHtml(o.order_number)}</b>
               ${o.delivery_id ? `<span class="id-pill soft">Delivery #${o.delivery_id}</span>` : ""}
             </div>
             <p style="margin:4px 0 0;">Wholesaler: <b>${escapeHtml(o.wholesaler_name)}</b> · Placed ${new Date(o.created_at).toLocaleString()}</p>
           </div>
         </div>
         ${renderOrderItemsList(o.items || [])}
         <div class="order-totals-row">
           <span>Products: ${money(o.subtotal)} + Delivery: ${money(o.delivery_charge)} + Platform Fee: ${money(o.platform_fee || 0)} · Receiver: Captain UPI${o.captain_upi_id?` (${escapeHtml(o.captain_upi_id)})`:""} · Payment: ${escapeHtml((o.payment_method || "cod").toUpperCase())} (${escapeHtml((o.payment_status || "pending").toUpperCase())})</span>
           <b>Total: ${money(o.total)}</b>
         </div>
         <p style="font-size:13px;color:var(--muted);margin:8px 0 0;">
           Provider: ${o.provider==="captain"?"RetailBridge Captain":"Own vehicle"}
           ${o.captain_name || o.driver_name ? ` · Captain/Driver: <b>${escapeHtml(o.captain_name || o.driver_name)}</b>` : ""}
           ${o.captain_mobile || o.driver_mobile ? ` (${escapeHtml(o.captain_mobile || o.driver_mobile)})` : ""}
           ${o.captain_vehicle_number || o.vehicle_details ? ` · Vehicle: ${escapeHtml(o.captain_vehicle_number || o.vehicle_details)}` : ""}
           ${o.tracking_note ? ` · ${escapeHtml(o.tracking_note)}` : ""}
         </p>
         <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center;">
           <button class="mini-btn" onclick="viewOrderMap(${o.id})">Live Route Map</button>
           <button class="mini-btn" onclick="viewDeliveryHistory(${o.id})">View Tracking History</button>
           ${o.payment_method==="upi" && o.captain_upi_id && o.status!=="cancelled" ? `<a class="btn btn-primary" style="padding:7px 12px;font-size:12px;" href="upi://pay?pa=${encodeURIComponent(o.captain_upi_id)}&pn=${encodeURIComponent(o.captain_name || "RetailBridge Captain")}&am=${Number(o.total || 0).toFixed(2)}&cu=INR&tn=${encodeURIComponent("Order Total " + o.order_number)}">Pay Total to Captain UPI (${money(o.total)})</a>` : ""}
           ${canCancel ? `<button type="button" class="btn btn-danger-soft" onclick="cancelOrder(${o.id})">Cancel Order</button>` : ""}
         </div>
       </div>`;
     }).join(""):'<p>No orders yet. Add products to your cart and confirm an order to see it here.</p>'}`;
     return;
   }

   const pendingCount = rows.filter(o => !o.captain_id && o.provider === "captain" && o.delivery_status !== "DELIVERED").length;
   const activeCount = rows.filter(o => (o.captain_id || o.provider === "own_vehicle") && o.delivery_status !== "DELIVERED").length;
   const deliveredCount = rows.filter(o => o.delivery_status === "DELIVERED").length;

   c.innerHTML=`
     <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
       <div>
         <h3 style="margin:0;">Incoming Orders &amp; Delivery Scheduling</h3>
         <small style="color:var(--muted);">All incoming order IDs, ordered items, assigned/accepted captains, and delivery dispatch.</small>
       </div>
       <button class="mini-btn" onclick="loadOrders()">Refresh</button>
     </div>
     <div class="sched-summary-grid">
       <div class="sched-stat"><small>Total Orders</small><b>${rows.length}</b></div>
       <div class="sched-stat"><small>Awaiting Captain</small><b>${pendingCount}</b></div>
       <div class="sched-stat"><small>Assigned / In Progress</small><b>${activeCount}</b></div>
       <div class="sched-stat"><small>Delivered</small><b>${deliveredCount}</b></div>
     </div>
     ${rows.length?rows.map(o=>`
       <div class="dash-panel order-card">
         <div class="order-card-top-actions">
           <span class="status">${escapeHtml(o.status)} · Delivery: ${escapeHtml(o.delivery_status || "PENDING")}</span>
           <button type="button" class="icon-delete-btn" onclick="deleteOrder(${o.id})" title="Delete order">🗑️</button>
         </div>
         <div class="dash-head" style="margin-bottom:12px;">
           <div>
             <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
               <span class="id-pill">Order ID #${o.id}</span>
               <b>${escapeHtml(o.order_number)}</b>
               ${o.delivery_id ? `<span class="id-pill soft">Delivery ID #${o.delivery_id}</span>` : ""}
             </div>
             <p style="margin:4px 0 0;">Retailer ID #${o.retailer_id} · <b>${escapeHtml(o.retailer_name)}</b>${o.retailer_mobile ? ` (${escapeHtml(o.retailer_mobile)})` : ""} · ${new Date(o.created_at).toLocaleString()}</p>
           </div>
         </div>
         ${renderOrderItemsList(o.items || [])}
         <div class="order-totals-row">
           <span>Products Amount: <b>${money(o.subtotal)}</b> (${o.wholesaler_paid ? "✓ Paid by Captain" : o.payment_method === "upi" ? `Awaiting Captain Payout → ${escapeHtml(currentUser.upi_id || "Set UPI in Profile")}` : "COD / Pending"}) · Delivery (Captain): ${money(o.delivery_charge)} · Platform Fee: ${money(o.platform_fee || 0)} · Payment: ${escapeHtml((o.payment_method || "cod").toUpperCase())}</span>
           <b>Order Total: ${money(o.total)}</b>
         </div>
         <div class="sched-meta-grid">
           <div><small>Delivery Provider</small><b>${o.provider === "captain" ? "RetailBridge Captain" : "Own Vehicle"}</b></div>
           <div><small>Scheduled Time</small><b>${o.scheduled_at ? new Date(o.scheduled_at).toLocaleString() : "Immediate / On Demand"}</b></div>
           <div><small>Tracking Note</small><b>${escapeHtml(o.tracking_note || "—")}</b></div>
           <div><small>Delivery Fee</small><b>${money(o.delivery_fee ?? o.delivery_charge)}</b></div>
         </div>
         ${renderCaptainAssignmentDetails(o)}
         <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
           <button class="btn btn-primary" onclick="scheduleDelivery(${o.id})">Manage / Dispatch Delivery</button>
           <button class="mini-btn" onclick="viewOrderMap(${o.id})">Live Route Map</button>
           <button class="mini-btn" onclick="viewDeliveryHistory(${o.id})">Tracking History</button>
         </div>
       </div>`).join(""):'<p>No incoming orders yet.</p>'}`;
 }catch(e){c.innerHTML=`<p>${escapeHtml(e.message)}</p>`;}
}

function animateBikeMarker(marker, targetLatLng){
  const start=marker.getLatLng();
  if(!start || (start.lat===targetLatLng[0] && start.lng===targetLatLng[1])) return;
  const startTime=performance.now(), duration=850;
  function step(now){
    const t=Math.min(1, (now-startTime)/duration);
    marker.setLatLng([start.lat+(targetLatLng[0]-start.lat)*t, start.lng+(targetLatLng[1]-start.lng)*t]);
    if(t<1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
async function drawRoadRoute(map, pickup, dropoff){
  const pLat=Number(pickup.latitude), pLng=Number(pickup.longitude);
  const dLat=Number(dropoff.latitude), dLng=Number(dropoff.longitude);
  if(!Number.isFinite(pLat)||!Number.isFinite(pLng)||!Number.isFinite(dLat)||!Number.isFinite(dLng)) return null;
  try{
    const res=await fetch(`https://router.project-osrm.org/route/v1/driving/${pLng},${pLat};${dLng},${dLat}?overview=full&geometries=geojson`);
    const json=await res.json();
    const coords=json?.routes?.[0]?.geometry?.coordinates;
    if(Array.isArray(coords) && coords.length){
      const latlngs=coords.map(c=>[c[1], c[0]]);
      L.polyline(latlngs, {color:"#01235A", weight:6, opacity:0.85}).addTo(map);
      L.polyline(latlngs, {color:"#FD6101", weight:2.5, opacity:0.9, dashArray:"8 8"}).addTo(map);
      return latlngs;
    }
  }catch{}
  const fallback=[[pLat,pLng],[dLat,dLng]];
  L.polyline(fallback, {color:"#01235A", weight:4, dashArray:"8 8"}).addTo(map);
  return fallback;
}
function renderTrackingMeta(t){
  const capHtml=t.captain
    ? `<div><small>Assigned Captain</small><b>${escapeHtml(t.captain.name || "Captain")}</b> (${escapeHtml((t.captain.vehicle_type || "bike").toUpperCase())}${t.captain.vehicle_number ? " · " + escapeHtml(t.captain.vehicle_number) : ""})<br><small style="font-weight:500;">${t.captain.latitude && t.captain.longitude ? `Live GPS: ${Number(t.captain.latitude).toFixed(4)}, ${Number(t.captain.longitude).toFixed(4)} (${t.captain.location_updated_at ? new Date(t.captain.location_updated_at).toLocaleTimeString() : "just now"})` : "Waiting for Captain GPS update..."}</small></div>`
    : `<div><small>Assigned Captain</small><b>Searching nearby captains...</b></div>`;
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
      <h2 style="margin:0;">Route &amp; Live Tracking · ${escapeHtml(t.order_number)}</h2>
      <span class="status">${escapeHtml(t.delivery_status)}</span>
    </div>
    <div class="route-meta">
      <div><small>Pickup (Wholesaler)</small><b>${escapeHtml(t.pickup.shop_name)}</b><br><small style="font-weight:500;">${escapeHtml(t.pickup.address || "")}</small></div>
      <div><small>Delivery Address</small><b>${escapeHtml(t.dropoff.recipient_name)}</b><br><small style="font-weight:500;">${escapeHtml(t.dropoff.address_line)}, ${escapeHtml(t.dropoff.city)} ${escapeHtml(t.dropoff.pincode)}</small></div>
      ${capHtml}
      <div><small>Estimated Distance &amp; Fee</small><b>${t.distance_km ? `${t.distance_km} km` : "Calculating"} · ${money(t.delivery_fee)}</b><br><small style="font-weight:500;">${escapeHtml(t.tracking_note || "")}</small></div>
    </div>
  `;
}
window.viewOrderMap=async id=>{
  try{
    await loadPlatformInfo();
    const t=await api(`/deliveries/${id}/tracking`);
    const pCoords=t.pickup.latitude&&t.pickup.longitude?`${t.pickup.latitude},${t.pickup.longitude}`:null;
    const dCoords=t.dropoff.latitude&&t.dropoff.longitude?`${t.dropoff.latitude},${t.dropoff.longitude}`:null;
    const gmaps=pCoords&&dCoords?`https://www.google.com/maps/dir/?api=1&origin=${pCoords}&destination=${dCoords}`:(dCoords?`https://www.google.com/maps/search/?api=1&query=${dCoords}`:null);
    openModal(`
      <div id="routeMetaBox">${renderTrackingMeta(t)}</div>
      <div id="retailerRouteMap" class="route-map"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
        <small style="color:var(--muted);">${platformInfo.googleMapsEnabled ? "Powered by Google Maps API · Auto-updating every 4s" : "Auto-refreshing Captain bike position every 4 seconds."}</small>
        ${gmaps?`<a class="btn btn-outline" href="${gmaps}" target="_blank" rel="noopener">Open in Google Maps ↗</a>`:""}
      </div>
    `, true);

    const mapEl=$("#retailerRouteMap");
    const pts=[];
    if(t.pickup.latitude&&t.pickup.longitude) pts.push([Number(t.pickup.latitude), Number(t.pickup.longitude)]);
    if(t.dropoff.latitude&&t.dropoff.longitude) pts.push([Number(t.dropoff.latitude), Number(t.dropoff.longitude)]);
    if(t.captain?.latitude&&t.captain?.longitude) pts.push([Number(t.captain.latitude), Number(t.captain.longitude)]);
    if(!pts.length){
      mapEl.innerHTML='<div class="empty">GPS coordinates are not available on this order yet. Share GPS on shop/delivery address to view the route map.</div>';
      return;
    }

    if(platformInfo.googleMapsEnabled && platformInfo.googleMapsApiKey){
      const g=await loadGoogleMapsSdk(platformInfo.googleMapsApiKey);
      if(g?.maps){
        const center={lat:pts[0][0], lng:pts[0][1]};
        const gmap=new g.maps.Map(mapEl, {center, zoom:13, mapTypeControl:false, streetViewControl:false});
        const bounds=new g.maps.LatLngBounds();
        if(t.pickup.latitude&&t.pickup.longitude){
          const pos={lat:Number(t.pickup.latitude), lng:Number(t.pickup.longitude)};
          new g.maps.Marker({position:pos, map:gmap, label:"W", title:"Pickup: "+t.pickup.shop_name});
          bounds.extend(pos);
        }
        if(t.dropoff.latitude&&t.dropoff.longitude){
          const pos={lat:Number(t.dropoff.latitude), lng:Number(t.dropoff.longitude)};
          new g.maps.Marker({position:pos, map:gmap, label:"R", title:"Delivery: "+t.dropoff.address_line});
          bounds.extend(pos);
        }
        if(t.pickup.latitude&&t.pickup.longitude&&t.dropoff.latitude&&t.dropoff.longitude){
          const dirSvc=new g.maps.DirectionsService();
          const dirRen=new g.maps.DirectionsRenderer({map:gmap, suppressMarkers:true, polylineOptions:{strokeColor:"#01235A", strokeWeight:5}});
          dirSvc.route({
            origin:{lat:Number(t.pickup.latitude), lng:Number(t.pickup.longitude)},
            destination:{lat:Number(t.dropoff.latitude), lng:Number(t.dropoff.longitude)},
            travelMode:g.maps.TravelMode.DRIVING
          }, (result, status)=>{
            if(status==="OK") dirRen.setDirections(result);
          });
        }
        let gBike=null;
        if(t.captain?.latitude&&t.captain?.longitude){
          const pos={lat:Number(t.captain.latitude), lng:Number(t.captain.longitude)};
          gBike=new g.maps.Marker({position:pos, map:gmap, label:"C", title:"RetailBridge Captain"});
          bounds.extend(pos);
        }
        if(pts.length>1) gmap.fitBounds(bounds);
        trackingPollTimer=setInterval(async ()=>{
          if(!$("#retailerRouteMap")){ clearInterval(trackingPollTimer); trackingPollTimer=null; return; }
          try{
            const latest=await api(`/deliveries/${id}/tracking`);
            const metaBox=$("#routeMetaBox");
            if(metaBox) metaBox.innerHTML=renderTrackingMeta(latest);
            if(latest.captain?.latitude&&latest.captain?.longitude){
              const pos={lat:Number(latest.captain.latitude), lng:Number(latest.captain.longitude)};
              if(gBike) gBike.setPosition(pos);
              else gBike=new g.maps.Marker({position:pos, map:gmap, label:"C", title:"RetailBridge Captain"});
            }
          }catch{}
        }, 4000);
        return;
      }
    }

    if(typeof L==="undefined"){
      mapEl.innerHTML='<div class="empty">Map library unavailable offline. Use Google Maps link below if coordinates exist.</div>';
      return;
    }
    const map=L.map(mapEl).setView(pts[0], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{attribution:"&copy; OpenStreetMap contributors"}).addTo(map);
    const pickupIcon=L.divIcon({className:"",html:'<div class="rb-pin">🏪</div>',iconSize:[34,34],iconAnchor:[17,17]});
    const dropIcon=L.divIcon({className:"",html:'<div class="rb-pin dropoff">📍</div>',iconSize:[34,34],iconAnchor:[17,17]});
    const bikeIcon=L.divIcon({className:"",html:'<div class="rb-bike-pin">🛵</div>',iconSize:[38,38],iconAnchor:[19,19]});

    if(t.pickup.latitude&&t.pickup.longitude) L.marker([Number(t.pickup.latitude), Number(t.pickup.longitude)],{icon:pickupIcon}).addTo(map).bindPopup("Pickup: "+escapeHtml(t.pickup.shop_name));
    if(t.dropoff.latitude&&t.dropoff.longitude) L.marker([Number(t.dropoff.latitude), Number(t.dropoff.longitude)],{icon:dropIcon}).addTo(map).bindPopup("Delivery: "+escapeHtml(t.dropoff.address_line));
    await drawRoadRoute(map, t.pickup, t.dropoff);

    let bikeMarker=null;
    if(t.captain?.latitude&&t.captain?.longitude){
      bikeMarker=L.marker([Number(t.captain.latitude), Number(t.captain.longitude)],{icon:bikeIcon,zIndexOffset:1000}).addTo(map).bindPopup("RetailBridge Captain");
    }
    if(pts.length>1) map.fitBounds(pts, {padding:[36,36]});
    trackingMapState={map, bikeMarker, bikeIcon};

    trackingPollTimer=setInterval(async ()=>{
      if(!$("#retailerRouteMap")){ clearInterval(trackingPollTimer); trackingPollTimer=null; return; }
      try{
        const latest=await api(`/deliveries/${id}/tracking`);
        const metaBox=$("#routeMetaBox");
        if(metaBox) metaBox.innerHTML=renderTrackingMeta(latest);
        if(latest.captain?.latitude&&latest.captain?.longitude){
          const pos=[Number(latest.captain.latitude), Number(latest.captain.longitude)];
          if(trackingMapState.bikeMarker){
            animateBikeMarker(trackingMapState.bikeMarker, pos);
          }else{
            trackingMapState.bikeMarker=L.marker(pos,{icon:trackingMapState.bikeIcon,zIndexOffset:1000}).addTo(trackingMapState.map).bindPopup("RetailBridge Captain");
          }
        }
      }catch{}
    }, 4000);
  }catch(e){toast(e.message);}
};

window.viewDeliveryHistory=async id=>{try{const d=await api(`/deliveries/${id}/history`);openModal(`<h2>Delivery Tracking (${escapeHtml(d.current_status)})</h2>${d.history.length?d.history.map(h=>`<div class="cart-line"><div><b>${escapeHtml(h.status)}</b><small style="display:block;color:var(--muted)">${escapeHtml(h.note||"")}</small></div><small>${new Date(h.created_at).toLocaleString()}</small></div>`).join(""):'<p>No tracking events yet.</p>'}`);}catch(e){toast(e.message);}};
window.scheduleDelivery=id=>{openModal(`<h2>Manage Delivery</h2><form id="deliveryForm"><div class="field"><label>Delivery provider</label><select name="provider" id="providerSelect"><option value="captain">RetailBridge Captain (location-based dispatch)</option><option value="own_vehicle">Own vehicle</option></select></div><div id="ownVehicleFields" style="display:none"><div class="field"><label>Vehicle details</label><input name="vehicle_details" placeholder="Vehicle number / type"></div><div class="field"><label>Driver name</label><input name="driver_name"></div><div class="field"><label>Driver mobile</label><input name="driver_mobile"></div></div><div class="field"><label>Scheduled date and time</label><input name="scheduled_at" type="datetime-local"></div><div class="field"><label>Tracking note</label><input name="tracking_note" placeholder="e.g. Ready for captain pickup"></div><button class="btn btn-primary form-submit">Save & Dispatch</button></form><div class="notice">Choosing RetailBridge Captain sends push and dashboard requests to nearby online captains.</div>`);
 $("#providerSelect").onchange=e=>{$("#ownVehicleFields").style.display=e.target.value==="own_vehicle"?"block":"none";};
 $("#deliveryForm").onsubmit=async e=>{e.preventDefault();try{const res=await api(`/deliveries/${id}`,{method:"PATCH",body:JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))});$("#modalRoot").innerHTML="";toast(res.message || "Delivery updated.");loadOrders();}catch(err){toast(err.message);}};
};

async function init(){
 try{const d=await api("/auth/me");currentUser=d.user;}catch{}
 if(currentUser && currentUser.role==="captain"){
   window.location.replace("/captain/");
   return;
 }
 if(currentUser && currentUser.role==="admin"){
   window.location.replace("/admin/");
   return;
 }
 renderNav();
 if($("#brandHomeLink")) $("#brandHomeLink").onclick=e=>{e.preventDefault();currentUser?renderDashboard():renderAuthPage("login");};
 if(currentUser && currentUser.role!=="captain" && currentUser.role!=="admin"){
   renderDashboard();
 }else{
   renderAuthPage("login");
 }
 document.querySelectorAll('.topbar nav a[href^="#"], .footer-links a[href^="#"]').forEach(a=>{
   a.onclick=e=>{
     e.preventDefault();
     const targetId=a.getAttribute("href");
     if(!$("#landingTemplate")) return;
     if(!$(targetId)) renderLanding();
     const el=$(targetId);
     if(el) el.scrollIntoView({behavior:"smooth"});
   };
 });
 await loadPlatformInfo();
 await loadProducts();
}
init();
