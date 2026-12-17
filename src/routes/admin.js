const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");

const adminOnly = requireRole("admin");

router.get("/dashboard", adminOnly, async (_req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }

    const [orders] = await pool.query(
      `SELECT o.*,
              r.shop_name AS retailer_name, r.owner_name AS retailer_owner, r.mobile AS retailer_mobile,
              w.shop_name AS wholesaler_name, w.owner_name AS wholesaler_owner, w.mobile AS wholesaler_mobile, w.upi_id AS wholesaler_upi_id,
              d.id AS delivery_id, d.provider, d.status AS delivery_status, d.captain_id, d.delivery_fee,
              cap.owner_name AS captain_name, cap.mobile AS captain_mobile, cap.upi_id AS captain_upi_id,
              cp.vehicle_type AS captain_vehicle_type, cp.vehicle_number AS captain_vehicle_number
       FROM orders o
       JOIN users r ON r.id = o.retailer_id
       JOIN users w ON w.id = o.wholesaler_id
       LEFT JOIN deliveries d ON d.order_id = o.id
       LEFT JOIN users cap ON cap.id = d.captain_id
       LEFT JOIN captain_profiles cp ON cp.user_id = d.captain_id
       ORDER BY o.created_at DESC`
    );

    for (const o of orders) {
      const [items] = await pool.query(
        `SELECT oi.*, p.unit, p.category, p.image_url
         FROM order_items oi
         LEFT JOIN products p ON p.id = oi.product_id
         WHERE oi.order_id = ?`,
        [o.id]
      );
      o.items = items;
    }

    const [products] = await pool.query(
      `SELECT p.*,
              u.shop_name AS wholesaler_name, u.owner_name AS wholesaler_owner,
              u.mobile AS wholesaler_mobile, COALESCE(u.is_online, 1) AS wholesaler_online
       FROM products p
       JOIN users u ON u.id = p.wholesaler_id
       WHERE COALESCE(p.is_deleted, 0) = 0
       ORDER BY FIELD(COALESCE(p.approval_status, 'APPROVED'), 'PENDING', 'REJECTED', 'APPROVED'), p.id DESC`
    );

    const [users] = await pool.query(
      `SELECT u.id, u.username, u.role, u.owner_name, u.shop_name, u.email, u.mobile,
              u.shop_address, u.upi_id, COALESCE(u.is_online, 1) AS is_online, u.created_at,
              cp.vehicle_type, cp.vehicle_number, cp.photo_url, cp.availability,
              cp.total_deliveries, cp.total_earnings
       FROM users u
       LEFT JOIN captain_profiles cp ON cp.user_id = u.id
       ORDER BY u.created_at DESC`
    );

    const [categorySales] = await pool.query(
      `SELECT COALESCE(p.category, 'Uncategorized') AS category,
              COUNT(DISTINCT o.id) AS order_count,
              COALESCE(SUM(oi.quantity), 0) AS units_sold,
              COALESCE(SUM(oi.line_total), 0) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE o.status <> 'cancelled'
       GROUP BY COALESCE(p.category, 'Uncategorized')
       ORDER BY revenue DESC`
    );

    const [topWholesalers] = await pool.query(
      `SELECT u.id, u.shop_name, u.owner_name, u.mobile, u.upi_id, COALESCE(u.is_online, 1) AS is_online,
              COUNT(DISTINCT CASE WHEN o.status <> 'cancelled' THEN o.id END) AS order_count,
              COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN o.subtotal ELSE 0 END), 0) AS product_sales,
              COALESCE(SUM(CASE WHEN o.status <> 'cancelled' THEN o.total ELSE 0 END), 0) AS gross_sales
       FROM users u
       LEFT JOIN orders o ON o.wholesaler_id = u.id
       WHERE u.role = 'wholesaler'
       GROUP BY u.id, u.shop_name, u.owner_name, u.mobile, u.upi_id, u.is_online
       ORDER BY gross_sales DESC, order_count DESC`
    );

    const validOrders = orders.filter((o) => o.status !== "cancelled");
    const totalRevenue = validOrders.reduce((s, o) => s + Number(o.total || 0), 0);
    const totalProductSales = validOrders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    const totalDeliveryFees = validOrders.reduce((s, o) => s + Number(o.delivery_charge || 0), 0);
    const totalPlatformFees = validOrders.reduce((s, o) => s + Number(o.platform_fee || 0), 0);
    const deliveredOrders = orders.filter((o) => o.status === "delivered" || o.delivery_status === "DELIVERED").length;
    const cancelledOrders = orders.filter((o) => o.status === "cancelled").length;
    const activeOrders = validOrders.length - deliveredOrders;

    const pendingProducts = products.filter((p) => (p.approval_status || "APPROVED") === "PENDING");
    const approvedProducts = products.filter((p) => (p.approval_status || "APPROVED") === "APPROVED");
    const rejectedProducts = products.filter((p) => p.approval_status === "REJECTED");

    const wholesalerCount = users.filter((u) => u.role === "wholesaler").length;
    const retailerCount = users.filter((u) => u.role === "retailer").length;
    const captainCount = users.filter((u) => u.role === "captain").length;
    const adminCount = users.filter((u) => u.role === "admin").length;

    res.json({
      stats: {
        totalRevenue,
        totalProductSales,
        totalDeliveryFees,
        totalPlatformFees,
        totalOrders: orders.length,
        activeOrders: Math.max(0, activeOrders),
        deliveredOrders,
        cancelledOrders,
        pendingProducts: pendingProducts.length,
        approvedProducts: approvedProducts.length,
        rejectedProducts: rejectedProducts.length,
        totalProducts: products.length,
        wholesalerCount,
        retailerCount,
        captainCount,
        adminCount,
        maxAdmins: 5
      },
      categorySales,
      topWholesalers,
      pendingProducts,
      products,
      orders,
      users
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load admin dashboard." });
  }
});

router.patch("/products/:id/approve", adminOnly, async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const [r] = await pool.query(
      `UPDATE products
       SET approval_status = 'APPROVED',
           rejection_reason = NULL,
           reviewed_by = ?,
           reviewed_at = NOW()
       WHERE id = ? AND COALESCE(is_deleted, 0) = 0`,
      [req.session.user.id, req.params.id]
    );
    if (!r.affectedRows) {
      return res.status(404).json({ message: "Product not found." });
    }
    res.json({ message: "Product approved and published to retailers." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not approve product." });
  }
});

router.patch("/products/:id/reject", adminOnly, async (req, res) => {
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const reason = String(req.body?.reason || "").trim() || "Rejected by admin";
    const [r] = await pool.query(
      `UPDATE products
       SET approval_status = 'REJECTED',
           rejection_reason = ?,
           reviewed_by = ?,
           reviewed_at = NOW()
       WHERE id = ? AND COALESCE(is_deleted, 0) = 0`,
      [reason, req.session.user.id, req.params.id]
    );
    if (!r.affectedRows) {
      return res.status(404).json({ message: "Product not found." });
    }
    res.json({ message: "Product upload request rejected." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not reject product." });
  }
});

module.exports = router;
