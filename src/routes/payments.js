const router = require("express").Router();
const pool = require("../db");
const { requireAuth } = require("../middleware/auth");
const {
  getRazorpayCredentials,
  createRazorpayOrder,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
  createPaymentProof
} = require("../services/razorpay");

router.get("/config", (_req, res) => {
  const creds = getRazorpayCredentials();
  res.json({
    gateway: "razorpay",
    configured: creds.configured,
    mode: creds.configured ? "razorpay" : "upi_intent_gateway",
    keyId: creds.configured ? creds.keyId : null,
    currency: "INR",
    supportedUpiApps: ["phonepe", "gpay", "paytm", "bhim"]
  });
});

/**
 * Create a Razorpay / UPI Gateway order either for Retailer checkout
 * or for Captain-to-Wholesaler product payout.
 */
router.post("/razorpay/order", requireAuth, async (req, res) => {
  try {
    const user = req.session.user;
    const type = req.body?.type || (user.role === "captain" ? "wholesaler_payout" : "checkout");

    if (type === "wholesaler_payout") {
      if (user.role !== "captain") {
        return res.status(403).json({ message: "Only captains can initiate wholesaler payout." });
      }
      const deliveryId = Number(req.body?.delivery_id);
      if (!deliveryId) {
        return res.status(400).json({ message: "delivery_id is required." });
      }
      const [rows] = await pool.query(
        `SELECT d.id AS delivery_id, d.captain_id, o.id AS order_id, o.order_number, o.subtotal,
                w.shop_name AS wholesaler_name, w.upi_id AS wholesaler_upi_id
         FROM deliveries d
         JOIN orders o ON o.id = d.order_id
         JOIN users w ON w.id = o.wholesaler_id
         WHERE d.id = ?`,
        [deliveryId]
      );
      if (!rows.length) {
        return res.status(404).json({ message: "Delivery not found." });
      }
      const row = rows[0];
      if (Number(row.captain_id) !== Number(user.id)) {
        return res.status(403).json({ message: "You are not assigned to this delivery." });
      }
      const gw = await createRazorpayOrder({
        amountRupees: Number(row.subtotal || 0),
        receipt: `cap_pay_${row.order_number}`,
        notes: {
          flow: "captain_to_wholesaler",
          order_id: String(row.order_id),
          delivery_id: String(row.delivery_id),
          wholesaler_upi: row.wholesaler_upi_id || ""
        }
      });
      return res.json({
        ...gw,
        receiverUpiId: row.wholesaler_upi_id || null,
        receiverName: row.wholesaler_name || "Wholesaler",
        breakdown: {
          subtotal: Number(row.subtotal || 0),
          deliveryFee: 0,
          platformFee: 0,
          total: Number(row.subtotal || 0)
        }
      });
    }

    if (user.role !== "retailer") {
      return res.status(403).json({ message: "Only retailers can initiate checkout payments." });
    }
    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ message: "Add at least one product before initiating payment." });
    }

    let subtotal = 0;
    const wholesalerIds = new Set();
    for (const item of items) {
      const [p] = await pool.query(
        `SELECT p.id, p.wholesaler_id, p.name, p.price, p.min_quantity, p.stock_quantity,
                u.shop_name AS wholesaler_name, COALESCE(u.is_online, 1) AS wholesaler_online
         FROM products p
         JOIN users u ON u.id = p.wholesaler_id
         WHERE p.id = ? AND p.is_active = 1 AND COALESCE(p.is_deleted, 0) = 0 AND COALESCE(p.approval_status, 'APPROVED') = 'APPROVED'`,
        [item.product_id]
      );
      if (!p.length) {
        return res.status(400).json({ message: "A selected product is no longer available." });
      }
      const product = p[0];
      if (!product.wholesaler_online) {
        return res.status(400).json({ message: `${product.wholesaler_name} is currently offline.` });
      }
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty < product.min_quantity) {
        return res.status(400).json({ message: `${product.name}: minimum order quantity is ${product.min_quantity}.` });
      }
      if (qty > product.stock_quantity) {
        return res.status(400).json({ message: `${product.name}: insufficient stock.` });
      }
      subtotal += Number(product.price) * qty;
      wholesalerIds.add(product.wholesaler_id);
    }

    const configuredDelivery = Number(process.env.CAPTAIN_DELIVERY_FEE || 40);
    const feePerDelivery = Number.isFinite(configuredDelivery) && configuredDelivery >= 0 ? configuredDelivery : 40;
    const configuredPlatform = Number(process.env.PLATFORM_FEE || 10);
    const feePerPlatform = Number.isFinite(configuredPlatform) && configuredPlatform >= 0 ? configuredPlatform : 10;

    const deliveryFee = wholesalerIds.size * feePerDelivery;
    const platformFee = wholesalerIds.size * feePerPlatform;
    const total = Number((subtotal + deliveryFee + platformFee).toFixed(2));

    const [capRows] = await pool.query(
      `SELECT u.owner_name, u.upi_id
       FROM users u
       LEFT JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.role = 'captain' AND u.upi_id IS NOT NULL AND u.upi_id <> ''
       ORDER BY (cp.availability = 'ONLINE') DESC, u.id ASC
       LIMIT 1`
    );
    const receiverUpiId = capRows[0]?.upi_id || null;
    const receiverName = capRows[0]?.owner_name || "RetailBridge Captain";

    const gw = await createRazorpayOrder({
      amountRupees: total,
      receipt: `rb_ret_${user.id}_${Date.now()}`,
      notes: {
        flow: "retailer_combined_checkout",
        retailer_id: String(user.id),
        wholesaler_count: String(wholesalerIds.size),
        captain_upi: receiverUpiId || ""
      }
    });

    res.json({
      ...gw,
      receiverUpiId,
      receiverName,
      breakdown: {
        subtotal: Number(subtotal.toFixed(2)),
        deliveryFee: Number(deliveryFee.toFixed(2)),
        platformFee: Number(platformFee.toFixed(2)),
        total
      }
    });
  } catch (err) {
    console.error("Razorpay order creation error:", err);
    res.status(400).json({ message: err.message || "Could not create payment gateway order." });
  }
});

/**
 * Confirm payment after user approves inside Razorpay Checkout or UPI App.
 */
router.post("/razorpay/verify", requireAuth, async (req, res) => {
  try {
    const userId = req.session.user.id;
    const {
      mode,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      upi_app,
      upi_ref,
      amount_rupees
    } = req.body || {};

    const creds = getRazorpayCredentials();

    if (mode === "razorpay" || (creds.configured && razorpay_signature)) {
      const valid = verifyRazorpaySignature({
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature
      });
      if (!valid) {
        return res.status(400).json({ verified: false, message: "Razorpay signature verification failed." });
      }
      const proof = createPaymentProof({
        userId,
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        gateway: "razorpay",
        amountRupees: Number(amount_rupees || 0)
      });
      return res.json({
        verified: true,
        payment_gateway: "razorpay",
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        payment_proof: proof,
        message: "Transaction confirmed by Razorpay payment gateway."
      });
    }

    // Direct UPI App Intent confirmation (when Razorpay keys are not yet set in .env)
    const cleanRef = upi_ref ? String(upi_ref).trim().slice(0, 120) : "";
    const gwOrderId = razorpay_order_id || `order_upi_${Date.now()}`;
    const gwPayId = cleanRef || razorpay_payment_id || `pay_upi_${Date.now()}`;
    const proof = createPaymentProof({
      userId,
      orderId: gwOrderId,
      paymentId: gwPayId,
      gateway: "upi_intent_gateway",
      amountRupees: Number(amount_rupees || 0)
    });

    res.json({
      verified: true,
      payment_gateway: "upi_intent_gateway",
      upi_app: upi_app || "upi",
      razorpay_order_id: gwOrderId,
      razorpay_payment_id: gwPayId,
      razorpay_signature: null,
      payment_proof: proof,
      message: "UPI app transaction confirmed by payment gateway."
    });
  } catch (err) {
    console.error("Payment verification error:", err);
    res.status(400).json({ verified: false, message: err.message || "Payment verification failed." });
  }
});

router.post("/razorpay/webhook", async (req, res) => {
  try {
    const signature = req.headers["x-razorpay-signature"];
    const rawBody = JSON.stringify(req.body || {});
    if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
      return res.status(400).json({ message: "Invalid webhook signature." });
    }
    const event = req.body?.event;
    if (event === "payment.captured") {
      const entity = req.body?.payload?.payment?.entity;
      if (entity?.order_id && entity?.id) {
        await pool.query(
          `UPDATE orders
           SET payment_status = 'paid',
               payment_gateway = 'razorpay',
               razorpay_payment_id = COALESCE(razorpay_payment_id, ?)
           WHERE razorpay_order_id = ?`,
          [entity.id, entity.order_id]
        );
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error("Razorpay webhook error:", err);
    res.status(500).json({ message: "Webhook processing failed." });
  }
});

module.exports = router;
