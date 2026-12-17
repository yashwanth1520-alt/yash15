const pool = require("../db");
const { hasCoords, haversineKm } = require("./geo");
const { sendPushToUsers } = require("./push");

const DELIVERY_STATUSES = [
  "PENDING",
  "ASSIGNED",
  "ACCEPTED",
  "PICKED_UP",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "REJECTED"
];

const CAPTAIN_REJECT_WINDOW_MS = 2 * 60 * 1000;

const NEXT_CAPTAIN_STATUS = {
  ACCEPTED: "PICKED_UP",
  PICKED_UP: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED"
};

const ORDER_STATUS_SYNC = {
  PICKED_UP: "packed",
  OUT_FOR_DELIVERY: "out_for_delivery",
  DELIVERED: "delivered"
};

function getConfiguredRadiusKm() {
  const r = Number(process.env.CAPTAIN_SEARCH_RADIUS_KM || 15);
  return Number.isFinite(r) && r > 0 ? r : 15;
}

async function recordDeliveryHistory(conn, deliveryId, status, changedBy = null, note = null) {
  await conn.query(
    "INSERT INTO delivery_status_history (delivery_id, status, changed_by, note) VALUES (?, ?, ?, ?)",
    [deliveryId, status, changedBy, note]
  );
}

async function getDeliveryContext(conn, orderId) {
  const [rows] = await conn.query(
    `SELECT d.id AS delivery_id, d.order_id, d.provider, d.captain_id, d.status AS delivery_status,
            d.delivery_fee, d.distance_km,
            o.order_number, o.total, o.delivery_charge, o.retailer_id, o.wholesaler_id, o.status AS order_status,
            w.shop_name AS pickup_shop_name, w.shop_address AS pickup_address,
            w.latitude AS pickup_lat, w.longitude AS pickup_lng,
            a.city AS dropoff_city, a.state AS dropoff_state, a.pincode AS dropoff_pincode,
            a.latitude AS dropoff_lat, a.longitude AS dropoff_lng
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     JOIN users w ON w.id = o.wholesaler_id
     JOIN addresses a ON a.id = o.address_id
     WHERE o.id = ?`,
    [orderId]
  );
  if (!rows.length) return null;
  const ctx = rows[0];
  const [items] = await conn.query(
    "SELECT product_name, quantity FROM order_items WHERE order_id = ?",
    [orderId]
  );
  ctx.order_summary = items.map((i) => `${i.product_name} × ${i.quantity}`).join(", ");
  return ctx;
}

/**
 * Find ONLINE nearby captains within radius and send real delivery offers + push notifications.
 */
async function dispatchDeliveryToCaptains(orderId, { actorId = null, radiusKm = getConfiguredRadiusKm() } = {}) {
  const conn = await pool.getConnection();
  let matchedCaptains = [];
  let ctx = null;

  try {
    await conn.beginTransaction();
    ctx = await getDeliveryContext(conn, orderId);
    if (!ctx) {
      await conn.rollback();
      return { matched: 0, reason: "delivery_not_found" };
    }

    if (ctx.order_status === "cancelled") {
      await conn.rollback();
      return { matched: 0, reason: "order_cancelled" };
    }

    if (ctx.provider !== "captain") {
      await conn.rollback();
      return { matched: 0, reason: "provider_is_own_vehicle" };
    }

    if (ctx.captain_id) {
      await conn.rollback();
      return { matched: 0, reason: "already_accepted" };
    }

    const refHasPickup = hasCoords(ctx.pickup_lat, ctx.pickup_lng);
    const refHasDropoff = hasCoords(ctx.dropoff_lat, ctx.dropoff_lng);
    const refLat = refHasDropoff ? ctx.dropoff_lat : refHasPickup ? ctx.pickup_lat : null;
    const refLng = refHasDropoff ? ctx.dropoff_lng : refHasPickup ? ctx.pickup_lng : null;

    if (!hasCoords(refLat, refLng)) {
      await conn.query(
        "UPDATE deliveries SET status = 'PENDING', tracking_note = ? WHERE id = ?",
        ["Waiting for location coordinates to match nearby captains.", ctx.delivery_id]
      );
      await recordDeliveryHistory(
        conn,
        ctx.delivery_id,
        "PENDING",
        actorId,
        "No delivery/pickup GPS coordinates available for automatic captain matching"
      );
      await conn.commit();
      return { matched: 0, reason: "missing_order_coordinates" };
    }

    const routeDistanceKm =
      refHasPickup && refHasDropoff
        ? haversineKm(ctx.pickup_lat, ctx.pickup_lng, ctx.dropoff_lat, ctx.dropoff_lng)
        : null;

    const [onlineCaptains] = await conn.query(
      `SELECT u.id AS captain_id, u.owner_name, cp.current_latitude, cp.current_longitude, cp.service_radius_km
       FROM users u
       JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.role = 'captain'
         AND cp.availability = 'ONLINE'
         AND cp.current_latitude IS NOT NULL
         AND cp.current_longitude IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM delivery_assignments da
           WHERE da.delivery_id = ? AND da.captain_id = u.id AND da.status IN ('REJECTED', 'PENDING', 'ACCEPTED')
         )`,
      [ctx.delivery_id]
    );

    matchedCaptains = onlineCaptains
      .map((cap) => {
        const distToTarget = haversineKm(cap.current_latitude, cap.current_longitude, refLat, refLng);
        const capRadius = Number(cap.service_radius_km || radiusKm);
        const effectiveRadius = Math.min(capRadius, radiusKm);
        return {
          ...cap,
          distance_km: distToTarget,
          effectiveRadius
        };
      })
      .filter((cap) => cap.distance_km !== null && cap.distance_km <= cap.effectiveRadius)
      .sort((a, b) => a.distance_km - b.distance_km);

    if (!matchedCaptains.length) {
      await conn.query(
        "UPDATE deliveries SET status = 'PENDING', distance_km = COALESCE(?, distance_km), tracking_note = ? WHERE id = ?",
        [
          routeDistanceKm,
          "No online RetailBridge Captain is currently available nearby.",
          ctx.delivery_id
        ]
      );
      await recordDeliveryHistory(
        conn,
        ctx.delivery_id,
        "PENDING",
        actorId,
        `No online captains found within ${radiusKm} km`
      );
      await conn.commit();
      return { matched: 0, reason: "no_captains_available" };
    }

    for (const cap of matchedCaptains) {
      await conn.query(
        `INSERT INTO delivery_assignments (delivery_id, captain_id, distance_km, status)
         VALUES (?, ?, ?, 'PENDING')
         ON DUPLICATE KEY UPDATE distance_km = VALUES(distance_km), status = 'PENDING', offered_at = NOW(), responded_at = NULL`,
        [ctx.delivery_id, cap.captain_id, cap.distance_km]
      );
    }

    await conn.query(
      `UPDATE deliveries
       SET status = 'ASSIGNED',
           distance_km = COALESCE(?, distance_km),
           assigned_at = COALESCE(assigned_at, NOW()),
           tracking_note = ?
       WHERE id = ?`,
      [
        routeDistanceKm ?? matchedCaptains[0].distance_km,
        `Delivery request sent to ${matchedCaptains.length} nearby captain(s).`,
        ctx.delivery_id
      ]
    );

    await recordDeliveryHistory(
      conn,
      ctx.delivery_id,
      "ASSIGNED",
      actorId,
      `Offered to ${matchedCaptains.length} nearby captain(s)`
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  // Send real Web Push notifications to matched captains (non-blocking for order creation)
  const pushResults = await Promise.all(
    matchedCaptains.map((cap) =>
      sendPushToUsers([cap.captain_id], {
        type: "DELIVERY_REQUEST",
        title: `New Delivery: ${ctx.order_number}`,
        body: `${ctx.pickup_shop_name} → ${ctx.dropoff_city} (${cap.distance_km} km) · Fee ₹${Number(ctx.delivery_fee || ctx.delivery_charge || 0).toFixed(2)}`,
        data: {
          deliveryId: ctx.delivery_id,
          orderId: ctx.order_id,
          orderNumber: ctx.order_number,
          pickupLocation: `${ctx.pickup_shop_name}, ${ctx.pickup_address || ""}`,
          deliveryLocation: `${ctx.dropoff_city}, ${ctx.dropoff_state} ${ctx.dropoff_pincode}`,
          distanceKm: cap.distance_km,
          deliveryCharge: Number(ctx.delivery_fee || ctx.delivery_charge || 0),
          orderSummary: ctx.order_summary
        }
      })
    )
  );

  return {
    matched: matchedCaptains.length,
    captainIds: matchedCaptains.map((c) => c.captain_id),
    push: pushResults
  };
}

/**
 * Exclusively assign a delivery to a single captain using FOR UPDATE row locking.
 */
async function acceptDelivery(deliveryId, captainUserId) {
  const conn = await pool.getConnection();
  let notifyUsers = [];
  let orderNumber = "";

  try {
    await conn.beginTransaction();

    const [delRows] = await conn.query(
      `SELECT d.*, o.order_number, o.retailer_id, o.wholesaler_id, o.status AS order_status
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       WHERE d.id = ?
       FOR UPDATE`,
      [deliveryId]
    );
    if (!delRows.length) {
      const err = new Error("Delivery not found.");
      err.status = 404;
      throw err;
    }

    const delivery = delRows[0];
    if (delivery.order_status === "cancelled") {
      const err = new Error("This order was cancelled by the retailer.");
      err.status = 409;
      throw err;
    }
    if (delivery.provider !== "captain") {
      const err = new Error("This delivery is handled by the wholesaler's own vehicle.");
      err.status = 400;
      throw err;
    }

    if (delivery.captain_id !== null) {
      const err = new Error("This delivery has already been accepted by another captain.");
      err.status = 409;
      throw err;
    }

    const [capRows] = await conn.query(
      `SELECT u.id, u.owner_name, u.mobile, cp.vehicle_type, cp.vehicle_number, cp.availability
       FROM users u
       JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.id = ? AND u.role = 'captain'`,
      [captainUserId]
    );
    if (!capRows.length) {
      const err = new Error("Captain profile not found.");
      err.status = 404;
      throw err;
    }

    const captain = capRows[0];
    if (captain.availability !== "ONLINE") {
      const err = new Error("Switch your availability to ONLINE before accepting deliveries.");
      err.status = 400;
      throw err;
    }

    const [offerRows] = await conn.query(
      `SELECT id, distance_km, status FROM delivery_assignments
       WHERE delivery_id = ? AND captain_id = ?
       FOR UPDATE`,
      [deliveryId, captainUserId]
    );
    if (!offerRows.length || offerRows[0].status !== "PENDING") {
      const err = new Error("This delivery request is no longer available to you.");
      err.status = 409;
      throw err;
    }

    await conn.query(
      `UPDATE deliveries
       SET captain_id = ?,
           status = 'ACCEPTED',
           accepted_at = NOW(),
           distance_km = COALESCE(?, distance_km),
           driver_name = ?,
           driver_mobile = ?,
           vehicle_details = ?,
           tracking_note = ?
       WHERE id = ? AND captain_id IS NULL`,
      [
        captainUserId,
        offerRows[0].distance_km,
        captain.owner_name,
        captain.mobile,
        `${captain.vehicle_type.toUpperCase()} (${captain.vehicle_number})`,
        `Accepted by Captain ${captain.owner_name}`,
        deliveryId
      ]
    );

    await conn.query(
      "UPDATE delivery_assignments SET status = 'ACCEPTED', responded_at = NOW() WHERE delivery_id = ? AND captain_id = ?",
      [deliveryId, captainUserId]
    );

    await conn.query(
      "UPDATE delivery_assignments SET status = 'EXPIRED', responded_at = NOW() WHERE delivery_id = ? AND captain_id <> ? AND status = 'PENDING'",
      [deliveryId, captainUserId]
    );

    await recordDeliveryHistory(
      conn,
      deliveryId,
      "ACCEPTED",
      captainUserId,
      `Accepted exclusively by Captain ${captain.owner_name}`
    );

    await conn.commit();
    notifyUsers = [delivery.retailer_id, delivery.wholesaler_id];
    orderNumber = delivery.order_number;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  await sendPushToUsers(notifyUsers, {
    type: "DELIVERY_STATUS",
    title: `Captain Assigned: ${orderNumber}`,
    body: "A RetailBridge Captain has accepted your delivery.",
    data: { deliveryId, orderNumber, status: "ACCEPTED" }
  }).catch(() => {});

  return { deliveryId, status: "ACCEPTED" };
}

/**
 * Exclusively assign one or multiple selected deliveries (e.g. multi-wholesaler checkout batch) to a captain.
 */
async function acceptDeliveryBatch(deliveryIds, captainUserId) {
  const uniqueIds = [...new Set((deliveryIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort(
    (a, b) => a - b
  );
  if (!uniqueIds.length) {
    const err = new Error("Select at least one delivery stop to accept.");
    err.status = 400;
    throw err;
  }

  const conn = await pool.getConnection();
  const notifications = [];

  try {
    await conn.beginTransaction();

    const [capRows] = await conn.query(
      `SELECT u.id, u.owner_name, u.mobile, cp.vehicle_type, cp.vehicle_number, cp.availability
       FROM users u
       JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.id = ? AND u.role = 'captain'`,
      [captainUserId]
    );
    if (!capRows.length) {
      const err = new Error("Captain profile not found.");
      err.status = 404;
      throw err;
    }
    const captain = capRows[0];
    if (captain.availability !== "ONLINE") {
      const err = new Error("Switch your availability to ONLINE before accepting deliveries.");
      err.status = 400;
      throw err;
    }

    for (const deliveryId of uniqueIds) {
      const [delRows] = await conn.query(
        `SELECT d.*, o.order_number, o.retailer_id, o.wholesaler_id, o.status AS order_status
         FROM deliveries d
         JOIN orders o ON o.id = d.order_id
         WHERE d.id = ?
         FOR UPDATE`,
        [deliveryId]
      );
      if (!delRows.length) {
        const err = new Error(`Delivery #${deliveryId} not found.`);
        err.status = 404;
        throw err;
      }
      const delivery = delRows[0];
      if (delivery.order_status === "cancelled") {
        const err = new Error(`Order ${delivery.order_number} was cancelled by the retailer.`);
        err.status = 409;
        throw err;
      }
      if (delivery.provider !== "captain") {
        const err = new Error(`Order ${delivery.order_number} is handled by own vehicle.`);
        err.status = 400;
        throw err;
      }
      if (delivery.captain_id !== null) {
        const err = new Error(`Order ${delivery.order_number} was already accepted by another captain.`);
        err.status = 409;
        throw err;
      }

      const [offerRows] = await conn.query(
        `SELECT id, distance_km, status FROM delivery_assignments
         WHERE delivery_id = ? AND captain_id = ?
         FOR UPDATE`,
        [deliveryId, captainUserId]
      );
      if (!offerRows.length || offerRows[0].status !== "PENDING") {
        const err = new Error(`Order ${delivery.order_number} is no longer available to you.`);
        err.status = 409;
        throw err;
      }

      await conn.query(
        `UPDATE deliveries
         SET captain_id = ?,
             status = 'ACCEPTED',
             accepted_at = NOW(),
             distance_km = COALESCE(?, distance_km),
             driver_name = ?,
             driver_mobile = ?,
             vehicle_details = ?,
             tracking_note = ?
         WHERE id = ? AND captain_id IS NULL`,
        [
          captainUserId,
          offerRows[0].distance_km,
          captain.owner_name,
          captain.mobile,
          `${captain.vehicle_type.toUpperCase()} (${captain.vehicle_number})`,
          `Accepted by Captain ${captain.owner_name}`,
          deliveryId
        ]
      );

      await conn.query(
        "UPDATE delivery_assignments SET status = 'ACCEPTED', responded_at = NOW() WHERE delivery_id = ? AND captain_id = ?",
        [deliveryId, captainUserId]
      );
      await conn.query(
        "UPDATE delivery_assignments SET status = 'EXPIRED', responded_at = NOW() WHERE delivery_id = ? AND captain_id <> ? AND status = 'PENDING'",
        [deliveryId, captainUserId]
      );
      await recordDeliveryHistory(
        conn,
        deliveryId,
        "ACCEPTED",
        captainUserId,
        uniqueIds.length > 1
          ? `Accepted as part of ${uniqueIds.length}-stop pickup batch by Captain ${captain.owner_name}`
          : `Accepted exclusively by Captain ${captain.owner_name}`
      );

      notifications.push({
        users: [delivery.retailer_id, delivery.wholesaler_id],
        deliveryId,
        orderNumber: delivery.order_number
      });
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  for (const n of notifications) {
    await sendPushToUsers(n.users, {
      type: "DELIVERY_STATUS",
      title: `Captain Assigned: ${n.orderNumber}`,
      body: "A RetailBridge Captain has accepted your delivery.",
      data: { deliveryId: n.deliveryId, orderNumber: n.orderNumber, status: "ACCEPTED" }
    }).catch(() => {});
  }

  return { deliveryIds: uniqueIds, acceptedCount: uniqueIds.length, status: "ACCEPTED" };
}

/**
 * Reject a delivery offer (or release an accepted delivery within 2 minutes)
 * while keeping the order available for other nearby captains.
 */
async function rejectDelivery(deliveryId, captainUserId, reason = null) {
  const conn = await pool.getConnection();
  let orderId = null;
  let releasedFromAccepted = false;
  let notifyUsers = [];
  let orderNumber = "";

  try {
    await conn.beginTransaction();

    const [delRows] = await conn.query(
      `SELECT d.id, d.order_id, d.captain_id, d.status, d.accepted_at, d.picked_up_at,
              o.order_number, o.retailer_id, o.wholesaler_id
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       WHERE d.id = ?
       FOR UPDATE`,
      [deliveryId]
    );
    if (!delRows.length) {
      const err = new Error("Delivery not found.");
      err.status = 404;
      throw err;
    }

    const del = delRows[0];
    orderId = del.order_id;
    orderNumber = del.order_number;

    if (del.captain_id !== null) {
      if (Number(del.captain_id) !== Number(captainUserId)) {
        const err = new Error("This delivery has already been accepted by another captain.");
        err.status = 409;
        throw err;
      }
      if (del.status !== "ACCEPTED" || del.picked_up_at) {
        const err = new Error("You cannot reject this order after picking it up.");
        err.status = 409;
        throw err;
      }
      const acceptedAtMs = del.accepted_at ? new Date(del.accepted_at).getTime() : 0;
      if (!acceptedAtMs || Date.now() - acceptedAtMs > CAPTAIN_REJECT_WINDOW_MS) {
        const err = new Error("The 2-minute rejection window has expired. Please proceed with pickup.");
        err.status = 409;
        throw err;
      }

      releasedFromAccepted = true;
      notifyUsers = [del.retailer_id, del.wholesaler_id];

      await conn.query(
        `UPDATE deliveries
         SET captain_id = NULL,
             status = 'PENDING',
             accepted_at = NULL,
             driver_name = NULL,
             driver_mobile = NULL,
             vehicle_details = NULL,
             tracking_note = 'Captain rejected within 2-minute window; searching nearby captain.'
         WHERE id = ?`,
        [deliveryId]
      );

      await conn.query(
        `INSERT INTO delivery_assignments (delivery_id, captain_id, status, responded_at)
         VALUES (?, ?, 'REJECTED', NOW())
         ON DUPLICATE KEY UPDATE status = 'REJECTED', responded_at = NOW()`,
        [deliveryId, captainUserId]
      );

      await recordDeliveryHistory(
        conn,
        deliveryId,
        "REJECTED",
        captainUserId,
        reason
          ? `Captain rejected within 2-min window (${reason}); re-offering to nearby captains`
          : "Captain rejected within 2-minute window; re-offering to nearby captains"
      );

      await conn.commit();
    } else {
      const [offerRows] = await conn.query(
        "SELECT id, status FROM delivery_assignments WHERE delivery_id = ? AND captain_id = ? FOR UPDATE",
        [deliveryId, captainUserId]
      );
      if (!offerRows.length || offerRows[0].status !== "PENDING") {
        const err = new Error("No pending delivery request found for this captain.");
        err.status = 404;
        throw err;
      }

      await conn.query(
        "UPDATE delivery_assignments SET status = 'REJECTED', responded_at = NOW() WHERE id = ?",
        [offerRows[0].id]
      );

      await recordDeliveryHistory(
        conn,
        deliveryId,
        "REJECTED",
        captainUserId,
        reason ? `Captain rejected: ${reason}` : "Captain rejected delivery request"
      );

      const [remaining] = await conn.query(
        "SELECT COUNT(*) AS cnt FROM delivery_assignments WHERE delivery_id = ? AND status = 'PENDING'",
        [deliveryId]
      );

      if (remaining[0].cnt === 0) {
        await conn.query(
          "UPDATE deliveries SET status = 'REJECTED', tracking_note = ? WHERE id = ?",
          ["Waiting for another available captain.", deliveryId]
        );
      }

      await conn.commit();
    }
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  if (releasedFromAccepted && notifyUsers.length) {
    await sendPushToUsers(notifyUsers, {
      type: "DELIVERY_STATUS",
      title: `Reassigning Captain: ${orderNumber}`,
      body: "Previous captain declined within 2 minutes. Finding another nearby captain.",
      data: { deliveryId, orderNumber, status: "PENDING" }
    }).catch(() => {});
  }

  // Re-offer to any nearby online captains who have not rejected this delivery
  const redispatch = await dispatchDeliveryToCaptains(orderId, { actorId: captainUserId }).catch(() => ({
    matched: 0
  }));

  return { deliveryId, rejected: true, releasedFromAccepted, redispatch };
}

/**
 * Advance delivery lifecycle status strictly for the assigned captain.
 */
async function updateCaptainDeliveryStatus(deliveryId, captainUserId, targetStatus, note = null) {
  if (!["PICKED_UP", "OUT_FOR_DELIVERY", "DELIVERED"].includes(targetStatus)) {
    const err = new Error("Invalid delivery status transition.");
    err.status = 400;
    throw err;
  }

  const conn = await pool.getConnection();
  let notifyUsers = [];
  let orderNumber = "";

  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT d.*, o.order_number, o.retailer_id, o.wholesaler_id
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       WHERE d.id = ?
       FOR UPDATE`,
      [deliveryId]
    );
    if (!rows.length) {
      const err = new Error("Delivery not found.");
      err.status = 404;
      throw err;
    }

    const delivery = rows[0];
    if (Number(delivery.captain_id) !== Number(captainUserId)) {
      const err = new Error("You are not assigned to this delivery.");
      err.status = 403;
      throw err;
    }

    const expectedNext = NEXT_CAPTAIN_STATUS[delivery.status];
    if (expectedNext !== targetStatus) {
      const err = new Error(`Cannot change delivery from ${delivery.status} to ${targetStatus}.`);
      err.status = 400;
      throw err;
    }

    const timeColumn =
      targetStatus === "PICKED_UP"
        ? "picked_up_at"
        : targetStatus === "OUT_FOR_DELIVERY"
          ? "out_for_delivery_at"
          : "delivered_at";

    await conn.query(
      `UPDATE deliveries
       SET status = ?, ${timeColumn} = NOW(), tracking_note = ?
       WHERE id = ? AND captain_id = ?`,
      [targetStatus, note || `Delivery marked as ${targetStatus}`, deliveryId, captainUserId]
    );

    const syncedOrderStatus = ORDER_STATUS_SYNC[targetStatus];
    if (syncedOrderStatus) {
      await conn.query("UPDATE orders SET status = ? WHERE id = ?", [syncedOrderStatus, delivery.order_id]);
    }

    if (targetStatus === "DELIVERED") {
      await conn.query(
        `UPDATE captain_profiles
         SET total_deliveries = total_deliveries + 1,
             total_earnings = total_earnings + ?
         WHERE user_id = ?`,
        [Number(delivery.delivery_fee || 0), captainUserId]
      );
    }

    await recordDeliveryHistory(conn, deliveryId, targetStatus, captainUserId, note);
    await conn.commit();

    notifyUsers = [delivery.retailer_id, delivery.wholesaler_id];
    orderNumber = delivery.order_number;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  await sendPushToUsers(notifyUsers, {
    type: "DELIVERY_STATUS",
    title: `Order ${orderNumber}: ${targetStatus.replace(/_/g, " ")}`,
    body: `Delivery status updated to ${targetStatus}.`,
    data: { deliveryId, orderNumber, status: targetStatus }
  }).catch(() => {});

  return { deliveryId, status: targetStatus };
}

module.exports = {
  DELIVERY_STATUSES,
  CAPTAIN_REJECT_WINDOW_MS,
  getConfiguredRadiusKm,
  recordDeliveryHistory,
  dispatchDeliveryToCaptains,
  acceptDelivery,
  acceptDeliveryBatch,
  rejectDelivery,
  updateCaptainDeliveryStatus
};
