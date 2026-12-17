const router = require("express").Router();
const pool = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { dispatchDeliveryToCaptains, recordDeliveryHistory } = require("../services/assignment");
const { verifyRazorpaySignature, verifyPaymentProof, getRazorpayCredentials } = require("../services/razorpay");

router.post("/", requireRole("retailer"), async (req, res) => {
  const {
    address_id,
    payment_method,
    payment_verified,
    payment_gateway,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    payment_proof,
    items
  } = req.body;
  if (!address_id || !Array.isArray(items) || !items.length) {
    return res.status(400).json({ message: "Select an address and add products." });
  }
  if (!["cod", "upi", "online"].includes(payment_method)) {
    return res.status(400).json({ message: "Invalid payment method." });
  }
  const isGatewayMethod = payment_method === "upi" || payment_method === "online";
  if (isGatewayMethod && !payment_verified && !payment_proof && !razorpay_signature) {
    return res.status(400).json({ message: "Please complete and verify your UPI / Razorpay payment before placing the order." });
  }

  let confirmedGateway = null;
  if (isGatewayMethod) {
    const creds = getRazorpayCredentials();
    if (razorpay_signature && creds.configured) {
      const ok = verifyRazorpaySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature });
      if (!ok) {
        return res.status(400).json({ message: "Razorpay payment signature verification failed." });
      }
      confirmedGateway = "razorpay";
    } else if (payment_proof) {
      const decoded = verifyPaymentProof(payment_proof, { userId: req.session.user.id });
      if (!decoded) {
        return res.status(400).json({ message: "Invalid or expired payment confirmation token." });
      }
      confirmedGateway = decoded.gw || payment_gateway || "razorpay";
    } else if (payment_verified) {
      confirmedGateway = payment_gateway || "upi_intent_gateway";
    }
  }
  const paymentStatus = isGatewayMethod && (confirmedGateway || payment_verified) ? "paid" : "pending";

  const c = await pool.getConnection();
  const created = [];
  try {
    await c.beginTransaction();
    const [addr] = await c.query(
      "SELECT id FROM addresses WHERE id=? AND retailer_id=?",
      [address_id, req.session.user.id]
    );
    if (!addr.length) {
      await c.rollback();
      return res.status(400).json({ message: "Invalid delivery address." });
    }

    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    const grouped = new Map();
    for (const item of items) {
      const [p] = await c.query(
        `SELECT p.*, u.shop_name AS wholesaler_name, u.upi_id AS wholesaler_upi_id, COALESCE(u.is_online, 1) AS wholesaler_online
         FROM products p
         JOIN users u ON u.id = p.wholesaler_id
         WHERE p.id=? AND p.is_active=1 AND COALESCE(p.is_deleted, 0)=0 AND COALESCE(p.approval_status, 'APPROVED')='APPROVED' FOR UPDATE`,
        [item.product_id]
      );
      if (!p.length) throw new Error("A selected product is no longer available.");
      const product = p[0];
      if (!product.wholesaler_online) {
        throw new Error(`${product.wholesaler_name} is currently offline.`);
      }
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty < product.min_quantity) {
        throw new Error(`${product.name}: minimum order quantity is ${product.min_quantity}.`);
      }
      if (qty > product.stock_quantity) {
        throw new Error(`${product.name}: insufficient stock.`);
      }
      if (!grouped.has(product.wholesaler_id)) grouped.set(product.wholesaler_id, []);
      grouped.get(product.wholesaler_id).push({ product, qty });
    }

    const [adminUpiRows] = await c.query(
      "SELECT upi_id FROM users WHERE role = 'admin' AND upi_id IS NOT NULL AND upi_id <> '' ORDER BY id ASC LIMIT 1"
    );
    const adminUpiId = adminUpiRows[0]?.upi_id || null;
    const [captainUpiRows] = await c.query(
      `SELECT u.owner_name, u.upi_id
       FROM users u
       LEFT JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.role = 'captain' AND u.upi_id IS NOT NULL AND u.upi_id <> ''
       ORDER BY (cp.availability = 'ONLINE') DESC, u.id ASC
       LIMIT 1`
    );
    const captainUpiId = captainUpiRows[0]?.upi_id || null;
    const captainName = captainUpiRows[0]?.owner_name || "RetailBridge Captain";

    const checkoutGroupId = "GRP" + Date.now().toString().slice(-8) + Math.floor(Math.random() * 90 + 10);

    for (const [wholesalerId, lines] of grouped) {
      const subtotal = lines.reduce((s, x) => s + x.product.price * x.qty, 0);
      const configuredFee = Number(process.env.CAPTAIN_DELIVERY_FEE || 40);
      const delivery = Number.isFinite(configuredFee) && configuredFee >= 0 ? configuredFee : 40;
      const configuredPlatformFee = Number(process.env.PLATFORM_FEE || 10);
      const platformFee = Number.isFinite(configuredPlatformFee) && configuredPlatformFee >= 0 ? configuredPlatformFee : 10;
      const total = subtotal + delivery + platformFee;
      const orderNumber = "RB" + Date.now().toString().slice(-8) + Math.floor(Math.random() * 90 + 10);
      const [o] = await c.query(
        `INSERT INTO orders (order_number,checkout_group_id,retailer_id,wholesaler_id,address_id,subtotal,delivery_charge,platform_fee,admin_upi_id,total,payment_method,payment_status,payment_gateway,razorpay_order_id,razorpay_payment_id,razorpay_signature)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          orderNumber,
          checkoutGroupId,
          req.session.user.id,
          wholesalerId,
          address_id,
          subtotal,
          delivery,
          platformFee,
          adminUpiId,
          total,
          payment_method,
          paymentStatus,
          confirmedGateway,
          razorpay_order_id || null,
          razorpay_payment_id || null,
          razorpay_signature || null
        ]
      );
      for (const x of lines) {
        await c.query(
          "INSERT INTO order_items (order_id,product_id,product_name,unit_price,quantity,line_total) VALUES (?,?,?,?,?,?)",
          [o.insertId, x.product.id, x.product.name, x.product.price, x.qty, x.product.price * x.qty]
        );
        await c.query("UPDATE products SET stock_quantity=stock_quantity-? WHERE id=?", [x.qty, x.product.id]);
      }

      const [delRes] = await c.query(
        "INSERT INTO deliveries (order_id, provider, status, delivery_fee) VALUES (?, 'captain', 'PENDING', ?)",
        [o.insertId, delivery]
      );
      await recordDeliveryHistory(c, delRes.insertId, "PENDING", req.session.user.id, "Order placed; searching nearby captains");

      const wholesalerName = lines[0].product.wholesaler_name || "RetailBridge Wholesaler";
      const wholesalerUpiId = lines[0].product.wholesaler_upi_id || null;
      const upiParams = wholesalerUpiId
        ? `pa=${encodeURIComponent(wholesalerUpiId)}&pn=${encodeURIComponent(wholesalerName)}&am=${Number(subtotal).toFixed(2)}&cu=INR&tn=${encodeURIComponent("Products Order " + orderNumber)}`
        : null;
      const adminUpiParams = adminUpiId
        ? `pa=${encodeURIComponent(adminUpiId)}&pn=${encodeURIComponent("RetailBridge Platform")}&am=${Number(platformFee).toFixed(2)}&cu=INR&tn=${encodeURIComponent("Platform Fee " + orderNumber)}`
        : null;
      const captainUpiParams = captainUpiId
        ? `pa=${encodeURIComponent(captainUpiId)}&pn=${encodeURIComponent(captainName)}&am=${Number(total).toFixed(2)}&cu=INR&tn=${encodeURIComponent("Order Total " + orderNumber)}`
        : null;

      created.push({
        order_id: o.insertId,
        order_number: orderNumber,
        checkout_group_id: checkoutGroupId,
        wholesaler_id: wholesalerId,
        wholesaler_name: wholesalerName,
        wholesaler_upi_id: wholesalerUpiId,
        captain_upi_id: captainUpiId,
        admin_upi_id: adminUpiId,
        subtotal,
        delivery_charge: delivery,
        platform_fee: platformFee,
        total,
        upi_params: captainUpiParams || upiParams,
        captain_upi_params: captainUpiParams,
        wholesaler_upi_params: upiParams,
        admin_upi_params: adminUpiParams
      });
    }

    await c.commit();
  } catch (e) {
    await c.rollback();
    return res.status(400).json({ message: e.message || "Unable to place order." });
  } finally {
    c.release();
  }

  for (const ord of created) {
    try {
      ord.dispatch = await dispatchDeliveryToCaptains(ord.order_id, { actorId: req.session.user.id });
    } catch (err) {
      console.error("Captain dispatch error for order", ord.order_id, err);
      ord.dispatch = { matched: 0, reason: "dispatch_error" };
    }
  }

  res.status(201).json({ message: "Order placed successfully.", orders: created });
});

router.get("/mine", requireRole("retailer"), async (req, res) => {
  if (typeof pool.ensureSchemaColumns === "function") {
    await pool.ensureSchemaColumns();
  }
  const [rows] = await pool.query(
    `SELECT o.*,
            u.shop_name AS wholesaler_name,
            u.upi_id AS wholesaler_upi_id,
            d.id AS delivery_id,
            d.provider,
            d.status AS delivery_status,
            d.captain_id,
            d.delivery_fee,
            d.distance_km,
            d.driver_name,
            d.driver_mobile,
            d.vehicle_details,
            d.scheduled_at,
            d.assigned_at,
            d.accepted_at,
            d.picked_up_at,
            d.out_for_delivery_at,
            d.delivered_at,
            d.tracking_note,
            cap_u.owner_name AS captain_name,
            cap_u.mobile AS captain_mobile,
            cap_u.upi_id AS captain_upi_id,
            cp.vehicle_type AS captain_vehicle_type,
            cp.vehicle_number AS captain_vehicle_number
     FROM orders o
     JOIN users u ON u.id = o.wholesaler_id
     LEFT JOIN deliveries d ON d.order_id = o.id
     LEFT JOIN users cap_u ON cap_u.id = d.captain_id
     LEFT JOIN captain_profiles cp ON cp.user_id = d.captain_id
     WHERE o.retailer_id = ?
     ORDER BY o.created_at DESC`,
    [req.session.user.id]
  );
  for (const o of rows) {
    const [items] = await pool.query(
      `SELECT oi.*, p.unit, p.category, p.image_url
       FROM order_items oi
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [o.id]
    );
    o.items = items;
  }
  res.json(rows);
});

router.get("/incoming", requireRole("wholesaler"), async (req, res) => {
  if (typeof pool.ensureCaptainPhotoColumn === "function") {
    await pool.ensureCaptainPhotoColumn();
  }
  const [rows] = await pool.query(
    `SELECT o.*,
            u.shop_name AS retailer_name,
            u.owner_name AS retailer_owner,
            u.mobile AS retailer_mobile,
            d.id AS delivery_id,
            d.provider,
            d.status AS delivery_status,
            d.captain_id,
            d.delivery_fee,
            d.distance_km,
            d.driver_name,
            d.driver_mobile,
            d.vehicle_details,
            d.scheduled_at,
            d.assigned_at,
            d.accepted_at,
            d.picked_up_at,
            d.delivered_at,
            d.tracking_note,
            cap_u.owner_name AS captain_name,
            cap_u.mobile AS captain_mobile,
            cap_u.upi_id AS captain_upi_id,
            cp.vehicle_type AS captain_vehicle_type,
            cp.vehicle_number AS captain_vehicle_number,
            cp.photo_url AS captain_photo_url
     FROM orders o
     JOIN users u ON u.id = o.retailer_id
     LEFT JOIN deliveries d ON d.order_id = o.id
     LEFT JOIN users cap_u ON cap_u.id = d.captain_id
     LEFT JOIN captain_profiles cp ON cp.user_id = d.captain_id
     WHERE o.wholesaler_id = ?
     ORDER BY o.created_at DESC`,
    [req.session.user.id]
  );
  for (const o of rows) {
    const [items] = await pool.query(
      `SELECT oi.*, p.unit, p.category, p.image_url
       FROM order_items oi
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [o.id]
    );
    o.items = items;

    if (o.delivery_id) {
      const [assignments] = await pool.query(
        `SELECT da.id AS assignment_id, da.captain_id, da.distance_km, da.status, da.offered_at, da.responded_at,
                cu.owner_name AS captain_name, cu.mobile AS captain_mobile,
                cp.vehicle_type, cp.vehicle_number, cp.photo_url
         FROM delivery_assignments da
         JOIN users cu ON cu.id = da.captain_id
         LEFT JOIN captain_profiles cp ON cp.user_id = cu.id
         WHERE da.delivery_id = ?
         ORDER BY FIELD(da.status, 'ACCEPTED', 'PENDING', 'REJECTED', 'EXPIRED'), da.offered_at DESC`,
        [o.delivery_id]
      );
      o.assignments = assignments;
    } else {
      o.assignments = [];
    }
  }
  res.json(rows);
});

router.patch("/:id/status", requireRole("wholesaler"), async (req, res) => {
  const allowed = ["accepted", "packed", "delivered", "cancelled"];
  if (!allowed.includes(req.body.status)) {
    return res.status(400).json({ message: "Invalid status." });
  }
  const [r] = await pool.query(
    "UPDATE orders SET status=? WHERE id=? AND wholesaler_id=?",
    [req.body.status, req.params.id, req.session.user.id]
  );
  if (!r.affectedRows) return res.status(404).json({ message: "Order not found." });
  res.json({ message: "Order status updated." });
});

router.post("/:id/cancel", requireRole("retailer"), async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const orderId = Number(req.params.id);
    const retailerId = req.session.user.id;

    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT o.id, o.status AS order_status, d.id AS delivery_id, d.status AS delivery_status
       FROM orders o
       LEFT JOIN deliveries d ON d.order_id = o.id
       WHERE o.id = ? AND o.retailer_id = ?
       FOR UPDATE`,
      [orderId, retailerId]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ message: "Order not found." });
    }

    const row = rows[0];
    if (row.order_status === "cancelled") {
      await conn.rollback();
      return res.status(400).json({ message: "Order is already cancelled." });
    }
    if (row.order_status === "delivered" || ["PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"].includes(row.delivery_status)) {
      await conn.rollback();
      return res.status(409).json({ message: "Order cannot be cancelled after the captain has picked it up." });
    }

    const [items] = await conn.query("SELECT product_id, quantity FROM order_items WHERE order_id = ?", [orderId]);
    for (const item of items) {
      await conn.query("UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ?", [
        item.quantity,
        item.product_id
      ]);
    }

    await conn.query("UPDATE orders SET status = 'cancelled' WHERE id = ?", [orderId]);
    if (row.delivery_id) {
      await conn.query(
        "UPDATE deliveries SET status = 'REJECTED', captain_id = NULL, tracking_note = 'Order cancelled by retailer before pickup' WHERE id = ?",
        [row.delivery_id]
      );
      await conn.query(
        "UPDATE delivery_assignments SET status = 'EXPIRED', responded_at = NOW() WHERE delivery_id = ? AND status = 'PENDING'",
        [row.delivery_id]
      );
      await recordDeliveryHistory(
        conn,
        row.delivery_id,
        "REJECTED",
        retailerId,
        "Order cancelled by retailer before captain pickup"
      );
    }

    await conn.commit();
    res.json({ message: "Order cancelled and stock restored." });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not cancel order." });
  } finally {
    conn.release();
  }
});

router.delete("/:id", requireAuth, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const orderId = Number(req.params.id);
    const uid = req.session.user.id;
    const role = req.session.user.role;

    const [orders] = await conn.query("SELECT id, retailer_id, wholesaler_id FROM orders WHERE id = ?", [orderId]);
    if (!orders.length) {
      return res.status(404).json({ message: "Order not found." });
    }
    const order = orders[0];
    const allowed =
      (role === "retailer" && Number(order.retailer_id) === Number(uid)) ||
      (role === "wholesaler" && Number(order.wholesaler_id) === Number(uid));
    if (!allowed) {
      return res.status(403).json({ message: "You are not allowed to delete this order." });
    }

    await conn.beginTransaction();
    await conn.query("DELETE FROM reviews WHERE order_id = ?", [orderId]);
    await conn.query("DELETE FROM deliveries WHERE order_id = ?", [orderId]);
    await conn.query("DELETE FROM order_items WHERE order_id = ?", [orderId]);
    await conn.query("DELETE FROM orders WHERE id = ?", [orderId]);
    await conn.commit();

    res.json({ message: "Order deleted." });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not delete order." });
  } finally {
    conn.release();
  }
});

module.exports = router;
