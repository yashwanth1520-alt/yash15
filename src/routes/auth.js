const router = require("express").Router();
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const pool = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendPushToUsers } = require("../services/push");
const { getGoogleMapsApiKey, geocodeAddressWithGoogle } = require("../services/googleMaps");
const { getRazorpayCredentials } = require("../services/razorpay");

const captainUploadDir = path.join(__dirname, "../../uploads/captains");
fs.mkdirSync(captainUploadDir, { recursive: true });
const captainPhotoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, captainUploadDir),
  filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
});
const captainPhotoUpload = multer({
  storage: captainPhotoStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Upload a JPG, PNG or WEBP photo."));
    cb(null, true);
  }
});

function cleanupUploadedFile(file) {
  if (file?.path && fs.existsSync(file.path)) {
    fs.unlinkSync(file.path);
  }
}

const VEHICLE_TYPES = ["bike", "auto", "mini_truck"];
const ALL_ROLES = ["wholesaler", "retailer", "captain", "admin"];
const MAX_ADMIN_ACCOUNTS = 5;

function hashOtp(otp) {
  return crypto.createHash("sha256").update(String(otp)).digest("hex");
}

function makeUsername(baseName) {
  const base = String(baseName || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 18) || "user";
  return `${base}${Math.floor(1000 + Math.random() * 9000)}`;
}

function parseCoordinate(value, min, max) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) return NaN;
  return Number(num.toFixed(8));
}

async function getUserSessionPayload(userRow) {
  const sessionUser = {
    id: userRow.id,
    username: userRow.username,
    role: userRow.role,
    owner_name: userRow.owner_name,
    shop_name: userRow.shop_name,
    email: userRow.email,
    mobile: userRow.mobile,
    telephone: userRow.telephone || null,
    shop_address: userRow.shop_address || null,
    latitude: userRow.latitude ?? null,
    longitude: userRow.longitude ?? null,
    upi_id: userRow.upi_id || null,
    is_online: userRow.is_online !== undefined ? Boolean(userRow.is_online) : true
  };

  if (userRow.role === "captain") {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const [profiles] = await pool.query(
      `SELECT vehicle_type, vehicle_number, license_number, photo_url, availability,
              current_latitude, current_longitude, service_radius_km,
              location_updated_at, total_deliveries, total_earnings
       FROM captain_profiles WHERE user_id = ?`,
      [userRow.id]
    );
    if (profiles.length) {
      sessionUser.captain = profiles[0];
    }
  }
  return sessionUser;
}

router.get("/platform-info", async (_req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const platformFeeRaw = Number(process.env.PLATFORM_FEE || 10);
    const deliveryFeeRaw = Number(process.env.CAPTAIN_DELIVERY_FEE || 40);
    const platformFee = Number.isFinite(platformFeeRaw) && platformFeeRaw >= 0 ? platformFeeRaw : 10;
    const deliveryFee = Number.isFinite(deliveryFeeRaw) && deliveryFeeRaw >= 0 ? deliveryFeeRaw : 40;
    const [admins] = await pool.query(
      "SELECT owner_name, upi_id FROM users WHERE role = 'admin' AND upi_id IS NOT NULL AND upi_id <> '' ORDER BY id ASC LIMIT 1"
    );
    const [captains] = await pool.query(
      `SELECT u.owner_name, u.upi_id
       FROM users u
       LEFT JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.role = 'captain' AND u.upi_id IS NOT NULL AND u.upi_id <> ''
       ORDER BY (cp.availability = 'ONLINE') DESC, u.id ASC
       LIMIT 1`
    );
    const googleMapsKey = getGoogleMapsApiKey();
    const rzp = getRazorpayCredentials();
    res.json({
      platformFee,
      deliveryFee,
      adminUpiId: admins[0]?.upi_id || null,
      adminName: admins[0]?.owner_name || "RetailBridge Admin",
      captainUpiId: captains[0]?.upi_id || null,
      captainName: captains[0]?.owner_name || "RetailBridge Captain",
      googleMapsEnabled: Boolean(googleMapsKey),
      googleMapsApiKey: googleMapsKey || null,
      razorpayEnabled: rzp.configured,
      razorpayKeyId: rzp.configured ? rzp.keyId : null
    });
  } catch (err) {
    console.error(err);
    const googleMapsKey = getGoogleMapsApiKey();
    const rzp = getRazorpayCredentials();
    res.json({
      platformFee: 10,
      deliveryFee: 40,
      adminUpiId: null,
      adminName: "RetailBridge Admin",
      captainUpiId: null,
      captainName: "RetailBridge Captain",
      googleMapsEnabled: Boolean(googleMapsKey),
      googleMapsApiKey: googleMapsKey || null,
      razorpayEnabled: rzp.configured,
      razorpayKeyId: rzp.configured ? rzp.keyId : null
    });
  }
});

router.get("/admin-slots", async (_req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const [rows] = await pool.query("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'");
    const used = Number(rows[0]?.cnt || 0);
    res.json({ used, max: MAX_ADMIN_ACCOUNTS, remaining: Math.max(0, MAX_ADMIN_ACCOUNTS - used) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not check admin slots." });
  }
});

router.post("/register", captainPhotoUpload.single("photo"), async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const {
      role,
      owner_name,
      name,
      email,
      mobile,
      shop_name,
      telephone,
      shop_address,
      password,
      latitude,
      longitude,
      upi_id,
      vehicle_type,
      vehicle_number,
      license_number,
      service_radius_km
    } = req.body;

    if (!ALL_ROLES.includes(role)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Choose a valid account type." });
    }

    const displayName = (owner_name || name || "").trim();
    if (!displayName || !email || !mobile || !password) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Please complete all required fields." });
    }
    if (!/^[6-9]\d{9}$/.test(String(mobile).trim())) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Enter a valid 10-digit Indian mobile number." });
    }
    if (String(password).length < 8) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Password must contain at least 8 characters." });
    }

    let lat = parseCoordinate(latitude, -90, 90);
    let lng = parseCoordinate(longitude, -180, 180);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Invalid location coordinates." });
    }
    if ((lat === null || lng === null) && shop_address) {
      const geo = await geocodeAddressWithGoogle(shop_address);
      if (geo) {
        lat = geo.latitude;
        lng = geo.longitude;
      }
    }

    if (!["captain", "admin"].includes(role) && (!shop_name || !shop_address)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Please enter your shop name and shop address." });
    }

    const normalizedUpi = ["wholesaler", "captain", "admin"].includes(role) && upi_id ? String(upi_id).trim() : null;
    if (normalizedUpi && !/^[\w.-]+@[\w.-]+$/.test(normalizedUpi)) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ message: "Enter a valid UPI ID (e.g. name@ybl)." });
    }

    let normalizedVehicleNum = null;
    if (role === "captain") {
      if (!VEHICLE_TYPES.includes(vehicle_type)) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({ message: "Select a valid vehicle type." });
      }
      normalizedVehicleNum = String(vehicle_number || "").trim().toUpperCase().replace(/\s+/g, "");
      if (!normalizedVehicleNum || normalizedVehicleNum.length < 4) {
        cleanupUploadedFile(req.file);
        return res.status(400).json({ message: "Enter a valid vehicle registration number." });
      }
    }

    const [existing] = await conn.query("SELECT id FROM users WHERE mobile = ? AND role = ?", [
      String(mobile).trim(),
      role
    ]);
    if (existing.length) {
      cleanupUploadedFile(req.file);
      return res.status(409).json({ message: `This mobile number is already registered as ${role}.` });
    }

    if (role === "captain") {
      const [dupVehicle] = await conn.query(
        "SELECT user_id FROM captain_profiles WHERE vehicle_number = ?",
        [normalizedVehicleNum]
      );
      if (dupVehicle.length) {
        cleanupUploadedFile(req.file);
        return res.status(409).json({ message: "This vehicle number is already registered." });
      }
    }

    const usernameSeed = role === "captain" ? `cap_${displayName}` : role === "admin" ? `adm_${displayName}` : shop_name;
    let username = makeUsername(usernameSeed);
    while ((await conn.query("SELECT id FROM users WHERE username = ?", [username]))[0].length) {
      username = makeUsername(usernameSeed);
    }

    const hash = await bcrypt.hash(password, 12);
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    await conn.beginTransaction();

    if (role === "admin") {
      const [admRows] = await conn.query("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' FOR UPDATE");
      const usedAdmins = Number(admRows[0]?.cnt || 0);
      if (usedAdmins >= MAX_ADMIN_ACCOUNTS) {
        await conn.rollback();
        cleanupUploadedFile(req.file);
        return res.status(403).json({
          message: `Maximum limit of ${MAX_ADMIN_ACCOUNTS} admin accounts has been reached. No more admin accounts can be created.`
        });
      }
    }

    const isShopRole = !["captain", "admin"].includes(role);
    const [result] = await conn.query(
      `INSERT INTO users (username,role,owner_name,email,mobile,shop_name,telephone,shop_address,latitude,longitude,upi_id,is_online,password_hash)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?)`,
      [
        username,
        role,
        displayName,
        String(email).trim(),
        String(mobile).trim(),
        isShopRole ? String(shop_name).trim() : null,
        telephone ? String(telephone).trim() : null,
        isShopRole ? String(shop_address).trim() : (shop_address ? String(shop_address).trim() : null),
        lat,
        lng,
        normalizedUpi,
        hash
      ]
    );

    if (role === "captain") {
      const radius = Number(service_radius_km);
      const safeRadius = Number.isFinite(radius) && radius >= 1 && radius <= 100 ? radius : 10;
      const photoUrl = req.file ? `/uploads/captains/${req.file.filename}` : null;
      await conn.query(
        `INSERT INTO captain_profiles
          (user_id, vehicle_type, vehicle_number, license_number, photo_url, availability, current_latitude, current_longitude, service_radius_km, location_updated_at)
         VALUES (?,?,?,?,?, 'OFFLINE', ?,?,?, ?)`,
        [
          result.insertId,
          vehicle_type,
          normalizedVehicleNum,
          license_number ? String(license_number).trim() : null,
          photoUrl,
          lat,
          lng,
          safeRadius,
          lat !== null && lng !== null ? new Date() : null
        ]
      );
    } else {
      cleanupUploadedFile(req.file);
    }

    await conn.commit();

    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [result.insertId]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.status(201).json({ message: "Registration successful.", user: req.session.user });
  } catch (err) {
    await conn.rollback().catch(() => {});
    cleanupUploadedFile(req.file);
    console.error(err);
    res.status(500).json({ message: "Could not complete registration." });
  } finally {
    conn.release();
  }
});

router.post("/login", async (req, res) => {
  try {
    const { mobile, password, role } = req.body;
    if (!ALL_ROLES.includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type." });
    }
    const mobileTrim = String(mobile || "").trim();
    const pwd = password || "";

    const [exactRows] = await pool.query(
      "SELECT * FROM users WHERE mobile = ? AND role = ?",
      [mobileTrim, role]
    );

    if (exactRows.length) {
      if (!(await bcrypt.compare(pwd, exactRows[0].password_hash))) {
        return res.status(401).json({ message: "Invalid mobile number, password or account type." });
      }
      req.session.user = await getUserSessionPayload(exactRows[0]);
      return res.json({ message: "Login successful.", user: req.session.user });
    }

    const [anyRows] = await pool.query("SELECT * FROM users WHERE mobile = ?", [mobileTrim]);
    let matchedOther = null;
    for (const candidate of anyRows) {
      if (await bcrypt.compare(pwd, candidate.password_hash)) {
        matchedOther = candidate;
        break;
      }
    }

    if (!matchedOther) {
      return res.status(401).json({ message: "Invalid mobile number, password or account type." });
    }

    const requestedGroup = role === "captain" ? "captain" : role === "admin" ? "admin" : "user";
    const accountGroup = matchedOther.role === "captain" ? "captain" : matchedOther.role === "admin" ? "admin" : "user";

    if (requestedGroup !== accountGroup) {
      req.session.user = await getUserSessionPayload(matchedOther);
      const redirectTo = accountGroup === "captain" ? "/captain/" : accountGroup === "admin" ? "/admin/" : "/";
      const message =
        accountGroup === "captain"
          ? "Captain account detected. Redirecting to RetailBridge Captain..."
          : accountGroup === "admin"
            ? "Admin account detected. Redirecting to RetailBridge Admin..."
            : "User account detected. Redirecting to RetailBridge...";
      return res.json({ message, user: req.session.user, redirectTo });
    }

    return res.status(401).json({ message: "Invalid mobile number, password or account type." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Login failed." });
  }
});

router.get("/me", async (req, res) => {
  if (!req.session.user) return res.json({ user: null });
  try {
    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [req.session.user.id]);
    if (!rows.length) {
      req.session.destroy(() => {});
      return res.json({ user: null });
    }
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ user: req.session.user });
  } catch (err) {
    console.error(err);
    res.json({ user: req.session.user });
  }
});

router.post("/logout", requireAuth, (req, res) => {
  req.session.destroy(() => res.json({ message: "Logged out." }));
});

router.patch("/profile", requireAuth, async (req, res) => {
  try {
    const userId = req.session.user.id;
    const role = req.session.user.role;
    const ownerName = String(req.body?.owner_name || "").trim();
    const email = String(req.body?.email || "").trim();
    const shopName = req.body?.shop_name !== undefined ? String(req.body.shop_name || "").trim() : null;
    const telephone = req.body?.telephone !== undefined ? String(req.body.telephone || "").trim() : null;
    const shopAddress = req.body?.shop_address !== undefined ? String(req.body.shop_address || "").trim() : null;

    if (!ownerName || !email) {
      return res.status(400).json({ message: "Owner name and email are required." });
    }
    if (!["captain", "admin"].includes(role) && (!shopName || !shopAddress)) {
      return res.status(400).json({ message: "Shop name and shop address are required." });
    }

    const lat = parseCoordinate(req.body?.latitude, -90, 90);
    const lng = parseCoordinate(req.body?.longitude, -180, 180);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return res.status(400).json({ message: "Invalid location coordinates." });
    }

    const upiId = ["wholesaler", "captain", "admin"].includes(role) && req.body?.upi_id !== undefined
      ? (String(req.body.upi_id || "").trim() || null)
      : undefined;
    if (upiId && !/^[\w.-]+@[\w.-]+$/.test(upiId)) {
      return res.status(400).json({ message: "Enter a valid UPI ID (e.g. name@ybl)." });
    }

    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }

    await pool.query(
      `UPDATE users
       SET owner_name = ?,
           email = ?,
           shop_name = COALESCE(?, shop_name),
           telephone = ?,
           shop_address = COALESCE(?, shop_address),
           latitude = COALESCE(?, latitude),
           longitude = COALESCE(?, longitude),
           upi_id = ${upiId !== undefined ? "?" : "upi_id"}
       WHERE id = ?`,
      [
        ownerName,
        email,
        ["captain", "admin"].includes(role) ? null : shopName,
        telephone || null,
        shopAddress || null,
        lat,
        lng,
        ...(upiId !== undefined ? [upiId] : []),
        userId
      ]
    );

    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [userId]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ message: "Profile updated successfully.", user: req.session.user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not update profile." });
  }
});

router.patch("/availability", requireRole("wholesaler"), async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const raw = req.body?.is_online;
    const isOnline =
      typeof raw === "boolean"
        ? raw
        : String(req.body?.availability || "").toUpperCase() === "ONLINE"
          ? true
          : String(req.body?.availability || "").toUpperCase() === "OFFLINE"
            ? false
            : null;
    if (isOnline === null) {
      return res.status(400).json({ message: "Provide is_online (true/false) or availability (ONLINE/OFFLINE)." });
    }

    await pool.query("UPDATE users SET is_online = ? WHERE id = ?", [isOnline ? 1 : 0, req.session.user.id]);
    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [req.session.user.id]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({
      message: isOnline ? "Your shop is now ONLINE. Products are visible to retailers." : "Your shop is now OFFLINE. Products are hidden from retailers.",
      is_online: isOnline,
      user: req.session.user
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not update shop availability." });
  }
});

router.post("/forgot-password", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const role = String(req.body?.role || "").trim();
    const mobile = String(req.body?.mobile || "").trim();

    if (!ALL_ROLES.includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type (wholesaler, retailer, or captain)." });
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return res.status(400).json({ message: "Enter a valid 10-digit registered mobile number." });
    }

    const [users] = await conn.query(
      "SELECT id, owner_name, email, mobile, role FROM users WHERE mobile = ? AND role = ?",
      [mobile, role]
    );
    if (!users.length) {
      return res.status(404).json({
        message: "No matching account found in previous login records for this mobile number and role."
      });
    }

    const user = users[0];
    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = hashOtp(otp);

    await conn.beginTransaction();
    await conn.query(
      "UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL",
      [user.id]
    );
    await conn.query(
      `INSERT INTO password_resets (user_id, role, mobile, otp_hash, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
      [user.id, role, mobile, otpHash]
    );
    await conn.commit();

    await sendPushToUsers([user.id], {
      type: "PASSWORD_RESET_OTP",
      title: "RetailBridge Password Reset OTP",
      body: `Your OTP is ${otp}. Valid for 10 minutes.`
    }).catch(() => {});

    res.json({
      message: "OTP generated for your registered account (no SMS gateway configured — shown for local verification).",
      otp,
      expiresInMinutes: 10,
      account: { owner_name: user.owner_name, role: user.role }
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not generate OTP." });
  } finally {
    conn.release();
  }
});

router.post("/reset-password", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const role = String(req.body?.role || "").trim();
    const mobile = String(req.body?.mobile || "").trim();
    const otp = String(req.body?.otp || "").trim();
    const newPassword = String(req.body?.new_password || "");

    if (!ALL_ROLES.includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type." });
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return res.status(400).json({ message: "Enter a valid 10-digit mobile number." });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Enter the 6-digit OTP." });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ message: "New password must contain at least 8 characters." });
    }

    await conn.beginTransaction();
    const [users] = await conn.query(
      "SELECT * FROM users WHERE mobile = ? AND role = ? FOR UPDATE",
      [mobile, role]
    );
    if (!users.length) {
      await conn.rollback();
      return res.status(404).json({ message: "No registered account found for this mobile number and role." });
    }

    const user = users[0];
    const [resets] = await conn.query(
      `SELECT * FROM password_resets
       WHERE user_id = ? AND role = ? AND mobile = ? AND used_at IS NULL
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id, role, mobile]
    );
    if (!resets.length) {
      await conn.rollback();
      return res.status(400).json({ message: "No active OTP request found. Please request a new OTP." });
    }

    const resetRow = resets[0];
    if (new Date(resetRow.expires_at).getTime() < Date.now()) {
      await conn.query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [resetRow.id]);
      await conn.commit();
      return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
    }

    if (resetRow.attempts >= 5) {
      await conn.rollback();
      return res.status(429).json({ message: "Too many incorrect OTP attempts. Please request a new OTP." });
    }

    const submittedBuf = Buffer.from(hashOtp(otp), "hex");
    const storedBuf = Buffer.from(resetRow.otp_hash, "hex");
    const matches = submittedBuf.length === storedBuf.length && crypto.timingSafeEqual(submittedBuf, storedBuf);

    if (!matches) {
      await conn.query("UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?", [resetRow.id]);
      await conn.commit();
      return res.status(401).json({ message: "Invalid OTP. Please check and try again." });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await conn.query("UPDATE users SET password_hash = ? WHERE id = ?", [newHash, user.id]);
    await conn.query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [resetRow.id]);
    await conn.commit();

    const [freshRows] = await pool.query("SELECT * FROM users WHERE id = ?", [user.id]);
    req.session.user = await getUserSessionPayload(freshRows[0]);

    res.json({
      message: "Password reset successful. You are now logged in.",
      user: req.session.user
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not reset password." });
  } finally {
    conn.release();
  }
});

router.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ message: "Photo must be 5 MB or smaller." });
  }
  if (err) {
    return res.status(400).json({ message: err.message || "Photo upload failed." });
  }
});

module.exports = router;
module.exports.getUserSessionPayload = getUserSessionPayload;
module.exports.parseCoordinate = parseCoordinate;
module.exports.VEHICLE_TYPES = VEHICLE_TYPES;
module.exports.captainPhotoUpload = captainPhotoUpload;
module.exports.cleanupUploadedFile = cleanupUploadedFile;
