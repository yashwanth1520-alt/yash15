require("dotenv").config();

const mysql = require("mysql2/promise");

const db = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "retailbridge",
  port: Number(process.env.DB_PORT || 3306),
  waitForConnections: true,
  connectionLimit: 10,
  decimalNumbers: true,
  allowPublicKeyRetrieval: true
});

let ensuredSchemaColumns = false;
async function ensureColumn(tableName, columnName, alterSql) {
  const [cols] = await db.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );
  if (!cols.length) {
    await db.query(alterSql);
  }
}

async function ensureEnumHasAdmin(tableName) {
  const [cols] = await db.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = 'role'`,
    [tableName]
  );
  if (cols.length && !String(cols[0].COLUMN_TYPE || "").includes("'admin'")) {
    await db.query(`ALTER TABLE ${tableName} MODIFY COLUMN role ENUM('wholesaler','retailer','captain','admin') NOT NULL`);
  }
}

async function ensureMobileRoleUniqueIndex() {
  const [idxRows] = await db.query("SHOW INDEX FROM users WHERE Non_unique = 0 AND Key_name <> 'PRIMARY'");
  const byKey = new Map();
  for (const r of idxRows) {
    if (!byKey.has(r.Key_name)) byKey.set(r.Key_name, []);
    byKey.get(r.Key_name).push(r.Column_name);
  }
  let hasComposite = false;
  for (const [keyName, cols] of byKey) {
    if (cols.length === 1 && cols[0] === "mobile") {
      await db.query(`ALTER TABLE users DROP INDEX \`${keyName.replace(/`/g, "")}\``);
    } else if (cols.length === 2 && cols.includes("mobile") && cols.includes("role")) {
      hasComposite = true;
    }
  }
  if (!hasComposite) {
    await db.query("ALTER TABLE users ADD UNIQUE KEY uq_users_mobile_role (mobile, role)");
  }
}

async function ensureSchemaColumns() {
  if (ensuredSchemaColumns) return;
  try {
    await ensureEnumHasAdmin("users");
    await ensureEnumHasAdmin("password_resets");
    await ensureMobileRoleUniqueIndex();
    await ensureColumn("captain_profiles", "photo_url", "ALTER TABLE captain_profiles ADD COLUMN photo_url VARCHAR(500) NULL AFTER license_number");
    await ensureColumn("users", "upi_id", "ALTER TABLE users ADD COLUMN upi_id VARCHAR(120) NULL AFTER longitude");
    await ensureColumn("users", "is_online", "ALTER TABLE users ADD COLUMN is_online BOOLEAN NOT NULL DEFAULT TRUE AFTER upi_id");
    await ensureColumn("products", "is_deleted", "ALTER TABLE products ADD COLUMN is_deleted BOOLEAN NOT NULL DEFAULT FALSE AFTER is_active");
    await ensureColumn(
      "products",
      "approval_status",
      "ALTER TABLE products ADD COLUMN approval_status ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'APPROVED' AFTER is_deleted"
    );
    await ensureColumn("products", "rejection_reason", "ALTER TABLE products ADD COLUMN rejection_reason VARCHAR(255) NULL AFTER approval_status");
    await ensureColumn("products", "reviewed_by", "ALTER TABLE products ADD COLUMN reviewed_by INT NULL AFTER rejection_reason");
    await ensureColumn("products", "reviewed_at", "ALTER TABLE products ADD COLUMN reviewed_at DATETIME NULL AFTER reviewed_by");
    await ensureColumn("orders", "platform_fee", "ALTER TABLE orders ADD COLUMN platform_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00 AFTER delivery_charge");
    await ensureColumn("orders", "admin_upi_id", "ALTER TABLE orders ADD COLUMN admin_upi_id VARCHAR(120) NULL AFTER platform_fee");
    await ensureColumn("orders", "payment_gateway", "ALTER TABLE orders ADD COLUMN payment_gateway VARCHAR(40) NULL AFTER payment_status");
    await ensureColumn("orders", "razorpay_order_id", "ALTER TABLE orders ADD COLUMN razorpay_order_id VARCHAR(120) NULL AFTER payment_gateway");
    await ensureColumn("orders", "razorpay_payment_id", "ALTER TABLE orders ADD COLUMN razorpay_payment_id VARCHAR(120) NULL AFTER razorpay_order_id");
    await ensureColumn("orders", "razorpay_signature", "ALTER TABLE orders ADD COLUMN razorpay_signature VARCHAR(255) NULL AFTER razorpay_payment_id");
    await ensureColumn("orders", "wholesaler_paid", "ALTER TABLE orders ADD COLUMN wholesaler_paid BOOLEAN NOT NULL DEFAULT FALSE AFTER razorpay_signature");
    await ensureColumn("orders", "wholesaler_paid_at", "ALTER TABLE orders ADD COLUMN wholesaler_paid_at DATETIME NULL AFTER wholesaler_paid");
    await ensureColumn("orders", "wholesaler_payout_ref", "ALTER TABLE orders ADD COLUMN wholesaler_payout_ref VARCHAR(120) NULL AFTER wholesaler_paid_at");
    ensuredSchemaColumns = true;
  } catch (err) {
    console.warn("Could not verify schema columns:", err.message);
  }
}

module.exports = db;
module.exports.ensureCaptainPhotoColumn = ensureSchemaColumns;
module.exports.ensureSchemaColumns = ensureSchemaColumns;
