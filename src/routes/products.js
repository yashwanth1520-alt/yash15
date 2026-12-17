const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const uploadDir = path.join(__dirname, "../../uploads/products");
fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.mimetype)) return cb(new Error("Upload a JPG, PNG or WEBP image."));
    cb(null, true);
  }
});

router.get("/", async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const q = `%${req.query.q || ""}%`;
    const [rows] = await pool.query(
      `SELECT p.*, u.shop_name AS wholesaler_name, u.username AS wholesaler_username,
              u.shop_address AS wholesaler_address, u.upi_id AS wholesaler_upi_id
       FROM products p JOIN users u ON u.id=p.wholesaler_id
       WHERE p.is_active=1
         AND COALESCE(p.is_deleted, 0) = 0
         AND COALESCE(p.approval_status, 'APPROVED') = 'APPROVED'
         AND COALESCE(u.is_online, 1) = 1
         AND (p.name LIKE ? OR p.category LIKE ? OR u.shop_name LIKE ?)
       ORDER BY p.created_at DESC`,
      [q, q, q]
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Unable to load products." }); }
});
router.get("/mine", requireRole("wholesaler"), async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const [rows] = await pool.query(
      "SELECT * FROM products WHERE wholesaler_id=? AND COALESCE(is_deleted, 0)=0 ORDER BY id DESC",
      [req.session.user.id]
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Unable to load your products." }); }
});
router.post("/", requireRole("wholesaler"), upload.single("image"), async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const { name, category, description, price, min_quantity, stock_quantity, unit, image_url } = req.body;
    if (!name?.trim() || !category?.trim() || !Number.isFinite(Number(price)) || Number(price) <= 0 || !Number.isInteger(Number(min_quantity)) || Number(min_quantity) < 1 || !Number.isInteger(Number(stock_quantity)) || Number(stock_quantity) < 0) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ message: "Enter valid product details. Quantity and stock must be whole numbers." });
    }
    const imagePath = req.file ? `/uploads/products/${req.file.filename}` : (image_url || null);
    const [r] = await pool.query(
      `INSERT INTO products (wholesaler_id,name,category,description,price,min_quantity,stock_quantity,unit,image_url,approval_status)
       VALUES (?,?,?,?,?,?,?,?,?,'PENDING')`,
      [req.session.user.id,name.trim(),category.trim(),description || "",Number(price),Number(min_quantity),Number(stock_quantity),unit || "piece",imagePath]);
    res.status(201).json({ id: r.insertId, approval_status: "PENDING", message: "Product upload request submitted for admin approval." });
  } catch (e) { console.error(e); if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); res.status(500).json({ message: "Could not add product." }); }
});
router.put("/:id", requireRole("wholesaler"), upload.single("image"), async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const { name, category, description, price, min_quantity, stock_quantity, unit, image_url } = req.body;
    if (!name?.trim() || !category?.trim() || Number(price) <= 0 || !Number.isInteger(Number(min_quantity)) || Number(min_quantity) < 1 || !Number.isInteger(Number(stock_quantity)) || Number(stock_quantity) < 0) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ message: "Enter valid product details." });
    }
    const [existing] = await pool.query("SELECT id,image_url,approval_status FROM products WHERE id=? AND wholesaler_id=?", [req.params.id, req.session.user.id]);
    if (!existing.length) { if (req.file) fs.unlinkSync(req.file.path); return res.status(404).json({ message: "Product not found." }); }
    const imagePath = req.file ? `/uploads/products/${req.file.filename}` : (image_url || existing[0].image_url || null);
    const nextApproval = existing[0].approval_status === "REJECTED" ? "PENDING" : (existing[0].approval_status || "APPROVED");
    await pool.query(
      `UPDATE products SET name=?,category=?,description=?,price=?,min_quantity=?,stock_quantity=?,unit=?,image_url=?,is_active=?,approval_status=?,rejection_reason=IF(?='PENDING', NULL, rejection_reason)
       WHERE id=? AND wholesaler_id=?`,
      [name.trim(),category.trim(),description || "",Number(price),Number(min_quantity),Number(stock_quantity),unit || "piece",imagePath,req.body.is_active === "false" ? 0 : 1,nextApproval,nextApproval,req.params.id,req.session.user.id]);
    res.json({ message: nextApproval === "PENDING" ? "Product updated and resubmitted for admin approval." : "Product updated." });
  } catch (e) { console.error(e); if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); res.status(500).json({ message: "Could not update product." }); }
});
router.delete("/:id", requireRole("wholesaler"), async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    if (req.query.permanent === "true") {
      const [existing] = await pool.query(
        "SELECT id, image_url FROM products WHERE id=? AND wholesaler_id=?",
        [req.params.id, req.session.user.id]
      );
      if (!existing.length) return res.status(404).json({ message: "Product not found." });

      const [refs] = await pool.query("SELECT id FROM order_items WHERE product_id=? LIMIT 1", [req.params.id]);
      if (refs.length) {
        await pool.query("UPDATE products SET is_active=0, is_deleted=1 WHERE id=? AND wholesaler_id=?", [
          req.params.id,
          req.session.user.id
        ]);
      } else {
        await pool.query("DELETE FROM products WHERE id=? AND wholesaler_id=?", [
          req.params.id,
          req.session.user.id
        ]);
        const img = existing[0].image_url;
        if (img && img.startsWith("/uploads/products/")) {
          const full = path.join(uploadDir, path.basename(img));
          if (fs.existsSync(full)) fs.unlinkSync(full);
        }
      }
      return res.json({ message: "Product deleted from your list." });
    }

    const [r] = await pool.query("UPDATE products SET is_active=0 WHERE id=? AND wholesaler_id=?", [req.params.id,req.session.user.id]);
    if (!r.affectedRows) return res.status(404).json({ message: "Product not found." });
    res.json({ message: "Product removed from sale." });
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not remove product." }); }
});
router.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return res.status(400).json({ message: "Image must be 5 MB or smaller." });
  if (err) return res.status(400).json({ message: err.message || "Image upload failed." });
});
module.exports = router;
