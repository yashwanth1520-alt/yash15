const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const { VEHICLE_TYPES, getUserSessionPayload, captainPhotoUpload, cleanupUploadedFile } = require("./auth");
const { parseCoordinate, hasCoords } = require("../services/geo");
const {
  acceptDelivery,
  acceptDeliveryBatch,
  rejectDelivery,
  updateCaptainDeliveryStatus,
  dispatchDeliveryToCaptains,
  recordDeliveryHistory
} = require("../services/assignment");

const captainOnly = requireRole("captain");

async function scanPendingOrdersForCaptain(captainId) {
  const [pendingOrders] = await pool.query(
    `SELECT d.order_id
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     WHERE d.provider = 'captain'
       AND d.captain_id IS NULL
       AND d.status IN ('PENDING', 'ASSIGNED', 'REJECTED')
       AND o.status <> 'cancelled'
     ORDER BY d.id DESC
     LIMIT 20`
  );
  for (const row of pendingOrders) {
    await dispatchDeliveryToCaptains(row.order_id, { actorId: captainId }).catch(() => {});
  }
}

router.get("/dashboard", captainOnly, async (req, res) => {
  try {
    if (typeof pool.ensureCaptainPhotoColumn === "function") {
      await pool.ensureCaptainPhotoColumn();
    }
    const captainId = req.session.user.id;
    const [profileRows] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.email, u.mobile, u.upi_id,
              cp.vehicle_type, cp.vehicle_number, cp.license_number, cp.photo_url,
              cp.availability, cp.current_latitude, cp.current_longitude,
              cp.service_radius_km, cp.location_updated_at,
              cp.total_deliveries, cp.total_earnings
       FROM users u
       JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.id = ?`,
      [captainId]
    );
    if (!profileRows.length) {
      return res.status(404).json({ message: "Captain profile not found." });
    }

    // Available offers (sanitized: no retailer phone or street address until accepted)
    const [requests] = await pool.query(
      `SELECT da.id AS assignment_id, da.distance_km, da.offered_at,
              d.id AS delivery_id, d.order_id, d.delivery_fee, d.status AS delivery_status,
              o.order_number, o.checkout_group_id, o.total AS order_total, o.payment_method, o.created_at AS order_created_at,
              w.shop_name AS pickup_shop_name, w.shop_address AS pickup_address,
              w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
              a.city AS dropoff_city, a.state AS dropoff_state, a.pincode AS dropoff_pincode,
              a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
       FROM delivery_assignments da
       JOIN deliveries d ON d.id = da.delivery_id
       JOIN orders o ON o.id = d.order_id
       JOIN users w ON w.id = o.wholesaler_id
       JOIN addresses a ON a.id = o.address_id
       WHERE da.captain_id = ?
         AND da.status = 'PENDING'
         AND d.captain_id IS NULL
         AND d.provider = 'captain'
         AND o.status <> 'cancelled'
       ORDER BY da.offered_at DESC`,
      [captainId]
    );

    for (const r of requests) {
      const [items] = await pool.query(
        "SELECT product_name, quantity FROM order_items WHERE order_id = ?",
        [r.order_id]
      );
      r.items = items;
      r.item_count = items.length;
      r.total_quantity = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
      r.order_summary = items.map((i) => `${i.product_name} × ${i.quantity}`).join(", ");
    }

    const groupMap = new Map();
    for (const r of requests) {
      if (!r.checkout_group_id) continue;
      if (!groupMap.has(r.checkout_group_id)) groupMap.set(r.checkout_group_id, []);
      groupMap.get(r.checkout_group_id).push(r);
    }

    const batches = [];
    for (const [groupId, stops] of groupMap) {
      if (stops.length < 2) continue;
      const totalProducts = stops.reduce((s, st) => s + st.item_count, 0);
      const totalUnits = stops.reduce((s, st) => s + st.total_quantity, 0);
      const totalFee = stops.reduce((s, st) => s + Number(st.delivery_fee || 0), 0);
      const vType = profileRows[0].vehicle_type;
      const smallVehicle = vType === "bike" || vType === "scooter";
      batches.push({
        checkout_group_id: groupId,
        stop_count: stops.length,
        total_products: totalProducts,
        total_units: totalUnits,
        total_delivery_fee: totalFee,
        dropoff_city: stops[0].dropoff_city,
        dropoff_state: stops[0].dropoff_state,
        dropoff_pincode: stops[0].dropoff_pincode,
        capacity_hint:
          smallVehicle && totalUnits > 25
            ? `Large load (${totalUnits} units across ${stops.length} wholesalers) — consider picking fewer stops for ${vType}.`
            : `Fits standard ${vType} pickup (${stops.length} wholesaler stops, ${totalProducts} products / ${totalUnits} units).`,
        stops
      });
    }

    // Deliveries assigned exclusively to this captain
    const [deliveries] = await pool.query(
      `SELECT d.id AS delivery_id, d.order_id, d.status, d.delivery_fee, d.distance_km,
              d.accepted_at, d.picked_up_at, d.out_for_delivery_at, d.delivered_at, d.tracking_note,
              o.order_number, o.subtotal AS order_subtotal, o.delivery_charge, o.platform_fee,
              o.admin_upi_id, o.total AS order_total, o.payment_method, o.payment_status,
              o.wholesaler_paid, o.wholesaler_paid_at, o.wholesaler_payout_ref, o.status AS order_status,
              w.shop_name AS pickup_shop_name, w.owner_name AS wholesaler_owner_name,
              w.upi_id AS wholesaler_upi_id, w.shop_address AS pickup_address, w.mobile AS pickup_mobile,
              w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
              a.recipient_name, a.mobile AS recipient_mobile, a.address_line, a.city, a.state, a.pincode,
              a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN users w ON w.id = o.wholesaler_id
       JOIN addresses a ON a.id = o.address_id
       WHERE d.captain_id = ?
       ORDER BY COALESCE(d.accepted_at, d.assigned_at, o.created_at) DESC`,
      [captainId]
    );

    for (const del of deliveries) {
      const [items] = await pool.query(
        "SELECT product_name, quantity, unit_price, line_total FROM order_items WHERE order_id = ?",
        [del.order_id]
      );
      del.items = items;
    }

    const acceptedCount = deliveries.filter((d) => d.status === "ACCEPTED").length;
    const activeCount = deliveries.filter((d) =>
      ["ACCEPTED", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(d.status)
    ).length;
    const completedCount = deliveries.filter((d) => d.status === "DELIVERED").length;

    res.json({
      profile: profileRows[0],
      stats: {
        availableRequests: requests.length,
        acceptedDeliveries: acceptedCount,
        activeDeliveries: activeCount,
        completedDeliveries: completedCount,
        totalDeliveries: profileRows[0].total_deliveries,
        totalEarnings: Number(profileRows[0].total_earnings || 0)
      },
      requests,
      batches,
      deliveries
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load captain dashboard." });
  }
});

router.patch("/profile", captainOnly, captainPhotoUpload.single("photo"), async (req, res) => {
  const { owner_name, email, upi_id, vehicle_type, vehicle_number, license_number, service_radius_km } = req.body;
  if (vehicle_type && !VEHICLE_TYPES.includes(vehicle_type)) {
    cleanupUploadedFile(req.file);
    return res.status(400).json({ message: "Invalid vehicle type." });
  }
  const normalizedVehicle = vehicle_number
    ? String(vehicle_number).trim().toUpperCase().replace(/\s+/g, "")
    : null;
  if (vehicle_number !== undefined && (!normalizedVehicle || normalizedVehicle.length < 4)) {
    cleanupUploadedFile(req.file);
    return res.status(400).json({ message: "Enter a valid vehicle number." });
  }
  const normalizedUpi = upi_id !== undefined ? (String(upi_id || "").trim() || null) : undefined;
  if (normalizedUpi && !/^[\w.-]+@[\w.-]+$/.test(normalizedUpi)) {
    cleanupUploadedFile(req.file);
    return res.status(400).json({ message: "Enter a valid UPI ID (e.g. captain@ybl)." });
  }

  const conn = await pool.getConnection();
  try {
    if (typeof pool.ensureCaptainPhotoColumn === "function") {
      await pool.ensureCaptainPhotoColumn();
    }
    await conn.beginTransaction();
    if ((owner_name && owner_name.trim()) || (email && email.trim()) || normalizedUpi !== undefined) {
      await conn.query(
        `UPDATE users
         SET owner_name = COALESCE(?, owner_name),
             email = COALESCE(?, email),
             upi_id = ${normalizedUpi !== undefined ? "?" : "upi_id"}
         WHERE id = ?`,
        [
          owner_name && owner_name.trim() ? owner_name.trim() : null,
          email && email.trim() ? email.trim() : null,
          ...(normalizedUpi !== undefined ? [normalizedUpi] : []),
          req.session.user.id
        ]
      );
    }
    if (normalizedVehicle) {
      const [dup] = await conn.query(
        "SELECT user_id FROM captain_profiles WHERE vehicle_number = ? AND user_id <> ?",
        [normalizedVehicle, req.session.user.id]
      );
      if (dup.length) {
        await conn.rollback();
        cleanupUploadedFile(req.file);
        return res.status(409).json({ message: "Vehicle number is already registered." });
      }
    }

    const radius = Number(service_radius_km);
    const safeRadius = Number.isFinite(radius) && radius >= 1 && radius <= 100 ? radius : null;
    const photoUrl = req.file ? `/uploads/captains/${req.file.filename}` : null;

    await conn.query(
      `UPDATE captain_profiles
       SET vehicle_type = COALESCE(?, vehicle_type),
           vehicle_number = COALESCE(?, vehicle_number),
           license_number = COALESCE(?, license_number),
           service_radius_km = COALESCE(?, service_radius_km),
           photo_url = COALESCE(?, photo_url)
       WHERE user_id = ?`,
      [
        vehicle_type || null,
        normalizedVehicle,
        license_number !== undefined ? (license_number ? String(license_number).trim() : null) : null,
        safeRadius,
        photoUrl,
        req.session.user.id
      ]
    );
    await conn.commit();

    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [req.session.user.id]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ message: "Captain profile updated.", user: req.session.user });
  } catch (err) {
    await conn.rollback();
    cleanupUploadedFile(req.file);
    console.error(err);
    res.status(500).json({ message: "Could not update profile." });
  } finally {
    conn.release();
  }
});

router.patch("/availability", captainOnly, async (req, res) => {
  const { availability, latitude, longitude } = req.body;
  if (!["ONLINE", "OFFLINE"].includes(availability)) {
    return res.status(400).json({ message: "Availability must be ONLINE or OFFLINE." });
  }

  const lat = parseCoordinate(latitude, -90, 90);
  const lng = parseCoordinate(longitude, -180, 180);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ message: "Invalid GPS coordinates." });
  }

  const [existing] = await pool.query(
    "SELECT current_latitude, current_longitude FROM captain_profiles WHERE user_id = ?",
    [req.session.user.id]
  );
  if (!existing.length) {
    return res.status(404).json({ message: "Captain profile not found." });
  }

  const finalLat = lat !== null ? lat : existing[0].current_latitude;
  const finalLng = lng !== null ? lng : existing[0].current_longitude;

  if (availability === "ONLINE" && !hasCoords(finalLat, finalLng)) {
    return res.status(400).json({
      message: "Location permission is required to go ONLINE and receive nearby delivery requests."
    });
  }

  await pool.query(
    `UPDATE captain_profiles
     SET availability = ?,
         current_latitude = COALESCE(?, current_latitude),
         current_longitude = COALESCE(?, current_longitude),
         location_updated_at = IF(? IS NOT NULL AND ? IS NOT NULL, NOW(), location_updated_at)
     WHERE user_id = ?`,
    [availability, lat, lng, lat, lng, req.session.user.id]
  );

  if (availability === "ONLINE") {
    await scanPendingOrdersForCaptain(req.session.user.id);
  }

  res.json({ message: `You are now ${availability}.`, availability });
});

router.patch("/location", captainOnly, async (req, res) => {
  const lat = parseCoordinate(req.body.latitude, -90, 90);
  const lng = parseCoordinate(req.body.longitude, -180, 180);
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ message: "Valid latitude and longitude are required." });
  }

  await pool.query(
    `UPDATE captain_profiles
     SET current_latitude = ?, current_longitude = ?, location_updated_at = NOW()
     WHERE user_id = ?`,
    [lat, lng, req.session.user.id]
  );

  await pool.query("UPDATE users SET latitude = ?, longitude = ? WHERE id = ?", [
    lat,
    lng,
    req.session.user.id
  ]);

  res.json({ message: "Location updated.", latitude: lat, longitude: lng });
});

router.post("/deliveries/accept-batch", captainOnly, async (req, res) => {
  try {
    const result = await acceptDeliveryBatch(req.body?.deliveryIds, req.session.user.id);
    res.json({
      message:
        result.acceptedCount > 1
          ? `Accepted all ${result.acceptedCount} wholesaler pickups together.`
          : "Selected delivery accepted.",
      ...result
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not accept selected deliveries." });
  }
});

router.post("/deliveries/reject-batch", captainOnly, async (req, res) => {
  try {
    const ids = [...new Set((req.body?.deliveryIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ message: "No delivery IDs provided." });
    for (const id of ids) {
      await rejectDelivery(id, req.session.user.id, req.body?.reason || "Captain declined batch");
    }
    res.json({ message: "Selected requests rejected and kept available for other captains." });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not reject deliveries." });
  }
});

router.get("/deliveries/:deliveryId", captainOnly, async (req, res) => {
  const captainId = req.session.user.id;
  const deliveryId = Number(req.params.deliveryId);

  const [rows] = await pool.query(
    `SELECT d.*, o.order_number, o.subtotal AS order_subtotal, o.delivery_charge, o.platform_fee,
            o.admin_upi_id, o.total AS order_total, o.payment_method, o.payment_status,
            o.wholesaler_paid, o.wholesaler_paid_at, o.wholesaler_payout_ref,
            w.shop_name AS pickup_shop_name, w.owner_name AS wholesaler_owner_name,
            w.upi_id AS wholesaler_upi_id, w.shop_address AS pickup_address, w.mobile AS pickup_mobile,
            w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
            a.recipient_name, a.mobile AS recipient_mobile, a.address_line, a.city, a.state, a.pincode,
            a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     JOIN users w ON w.id = o.wholesaler_id
     JOIN addresses a ON a.id = o.address_id
     WHERE d.id = ?`,
    [deliveryId]
  );
  if (!rows.length) {
    return res.status(404).json({ message: "Delivery not found." });
  }

  const del = rows[0];
  const isAssignedCaptain = Number(del.captain_id) === Number(captainId);

  if (!isAssignedCaptain) {
    const [offer] = await pool.query(
      "SELECT id, distance_km, status FROM delivery_assignments WHERE delivery_id = ? AND captain_id = ? AND status = 'PENDING'",
      [deliveryId, captainId]
    );
    if (!offer.length || del.captain_id !== null) {
      return res.status(403).json({ message: "You are not authorized to view this delivery." });
    }

    const [items] = await pool.query("SELECT product_name, quantity FROM order_items WHERE order_id = ?", [
      del.order_id
    ]);

    return res.json({
      delivery_id: del.id,
      order_id: del.order_id,
      order_number: del.order_number,
      status: del.status,
      delivery_fee: del.delivery_fee,
      distance_km: offer[0].distance_km ?? del.distance_km,
      pickup_shop_name: del.pickup_shop_name,
      pickup_address: del.pickup_address,
      pickup_latitude: del.pickup_latitude,
      pickup_longitude: del.pickup_longitude,
      dropoff_city: del.city,
      dropoff_state: del.state,
      dropoff_pincode: del.pincode,
      dropoff_latitude: del.dropoff_latitude,
      dropoff_longitude: del.dropoff_longitude,
      order_summary: items.map((i) => `${i.product_name} × ${i.quantity}`).join(", "),
      is_assigned_to_me: false
    });
  }

  const [items] = await pool.query(
    "SELECT product_name, quantity, unit_price, line_total FROM order_items WHERE order_id = ?",
    [del.order_id]
  );
  const [history] = await pool.query(
    "SELECT status, note, created_at FROM delivery_status_history WHERE delivery_id = ? ORDER BY created_at ASC, id ASC",
    [del.id]
  );

  res.json({
    ...del,
    items,
    history,
    is_assigned_to_me: true
  });
});

router.post("/deliveries/:deliveryId/accept", captainOnly, async (req, res) => {
  try {
    const result = await acceptDelivery(Number(req.params.deliveryId), req.session.user.id);
    res.json({ message: "Delivery accepted.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not accept delivery." });
  }
});

router.post("/deliveries/:deliveryId/reject", captainOnly, async (req, res) => {
  try {
    const result = await rejectDelivery(
      Number(req.params.deliveryId),
      req.session.user.id,
      req.body?.reason || null
    );
    res.json({ message: "Delivery rejected. Keeping order available for nearby captains.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not reject delivery." });
  }
});

router.post("/deliveries/:deliveryId/pickup", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "PICKED_UP",
      req.body?.note || "Order picked up from wholesaler"
    );
    res.json({ message: "Pickup confirmed.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not confirm pickup." });
  }
});

router.post("/deliveries/:deliveryId/start", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "OUT_FOR_DELIVERY",
      req.body?.note || "Captain is out for delivery"
    );
    res.json({ message: "Delivery started.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not start delivery." });
  }
});

router.post("/deliveries/:deliveryId/deliver", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "DELIVERED",
      req.body?.note || "Order delivered to retailer"
    );
    res.json({ message: "Order marked as delivered.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not mark delivered." });
  }
});

router.post("/deliveries/:deliveryId/pay-wholesaler", captainOnly, async (req, res) => {
  const deliveryId = Number(req.params.deliveryId);
  const captainId = req.session.user.id;
  const payoutRef = req.body?.payout_ref ? String(req.body.payout_ref).trim().slice(0, 120) : null;

  const conn = await pool.getConnection();
  try {
    if (typeof pool.ensureSchemaColumns === "function") {
      await pool.ensureSchemaColumns();
    }
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT d.id AS delivery_id, d.order_id, d.status, d.captain_id,
              o.order_number, o.subtotal, o.wholesaler_paid, w.shop_name AS wholesaler_name
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN users w ON w.id = o.wholesaler_id
       WHERE d.id = ?
       FOR UPDATE`,
      [deliveryId]
    );
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ message: "Delivery not found." });
    }
    const row = rows[0];
    if (Number(row.captain_id) !== Number(captainId)) {
      await conn.rollback();
      return res.status(403).json({ message: "You are not assigned to this delivery." });
    }

    await conn.query(
      `UPDATE orders
       SET wholesaler_paid = 1,
           wholesaler_paid_at = COALESCE(wholesaler_paid_at, NOW()),
           wholesaler_payout_ref = COALESCE(?, wholesaler_payout_ref)
       WHERE id = ?`,
      [payoutRef, row.order_id]
    );

    const refNote = payoutRef ? ` (Ref: ${payoutRef})` : "";
    await recordDeliveryHistory(
      conn,
      row.delivery_id,
      row.status,
      captainId,
      `Captain paid ₹${Number(row.subtotal || 0).toFixed(2)} to wholesaler ${row.wholesaler_name}${refNote}`
    );

    await conn.commit();
    res.json({
      message: `Recorded ₹${Number(row.subtotal || 0).toFixed(2)} payout to ${row.wholesaler_name}.`,
      delivery_id: row.delivery_id,
      order_id: row.order_id,
      wholesaler_paid: true,
      wholesaler_payout_ref: payoutRef
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: "Could not record wholesaler payout." });
  } finally {
    conn.release();
  }
});

module.exports = router;
