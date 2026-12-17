const crypto = require("crypto");

function getRazorpayCredentials() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
  const webhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
  return {
    keyId,
    keySecret,
    webhookSecret,
    configured: Boolean(keyId && keySecret)
  };
}

function getGatewaySigningSecret() {
  return String(
    process.env.RAZORPAY_KEY_SECRET ||
      process.env.SESSION_SECRET ||
      "retailbridge-payment-gateway-secret"
  );
}

/**
 * Create a payment order on Razorpay Orders API v1 when credentials are present,
 * or return a structured UPI gateway session when operating without live keys.
 */
async function createRazorpayOrder({ amountRupees, receipt, notes = {} }) {
  const amountPaise = Math.round(Number(amountRupees || 0) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error("Order amount must be at least ₹1.00 for gateway payment.");
  }

  const creds = getRazorpayCredentials();
  if (!creds.configured) {
    const gatewayOrderId = `order_upi_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    return {
      configured: false,
      mode: "upi_intent_gateway",
      keyId: null,
      order: {
        id: gatewayOrderId,
        amount: amountPaise,
        amount_rupees: Number((amountPaise / 100).toFixed(2)),
        currency: "INR",
        receipt,
        status: "created",
        notes
      }
    };
  }

  const authHeader = "Basic " + Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      receipt: String(receipt || `rb_${Date.now()}`).slice(0, 40),
      payment_capture: 1,
      notes
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    const msg = data?.error?.description || data?.message || "Razorpay order creation failed.";
    throw new Error(msg);
  }

  return {
    configured: true,
    mode: "razorpay",
    keyId: creds.keyId,
    order: {
      id: data.id,
      amount: data.amount,
      amount_rupees: Number((data.amount / 100).toFixed(2)),
      currency: data.currency || "INR",
      receipt: data.receipt,
      status: data.status || "created",
      notes: data.notes || notes
    }
  };
}

function verifyRazorpaySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const creds = getRazorpayCredentials();
  if (!creds.configured) {
    return false;
  }
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", creds.keySecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(razorpay_signature).trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyRazorpayWebhookSignature(rawBody, signatureHeader) {
  const { webhookSecret } = getRazorpayCredentials();
  if (!webhookSecret || !signatureHeader) return false;
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signatureHeader).trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function createPaymentProof({ userId, orderId, paymentId, gateway, amountRupees }) {
  const payload = {
    uid: Number(userId),
    oid: String(orderId || ""),
    pid: String(paymentId || ""),
    gw: String(gateway || "upi_gateway"),
    amt: Number(Number(amountRupees || 0).toFixed(2)),
    ts: Date.now()
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getGatewaySigningSecret())
    .update(encoded)
    .digest("hex");
  return `${encoded}.${sig}`;
}

function verifyPaymentProof(token, { userId, expectedAmount } = {}) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getGatewaySigningSecret())
    .update(encoded)
    .digest("hex");
  const a = Buffer.from(expectedSig, "utf8");
  const b = Buffer.from(sig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (userId && Number(payload.uid) !== Number(userId)) return null;
    if (Date.now() - Number(payload.ts || 0) > 30 * 60 * 1000) return null;
    if (
      expectedAmount !== undefined &&
      Math.abs(Number(payload.amt) - Number(expectedAmount)) > 0.05
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

module.exports = {
  getRazorpayCredentials,
  createRazorpayOrder,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
  createPaymentProof,
  verifyPaymentProof
};
