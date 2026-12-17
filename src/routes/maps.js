const router = require("express").Router();
const { requireAuth } = require("../middleware/auth");
const {
  getGoogleMapsApiKey,
  isGoogleMapsConfigured,
  geocodeAddressWithGoogle,
  getDirectionsWithGoogle,
  buildGoogleMapsNavUrl
} = require("../services/googleMaps");

router.get("/config", (_req, res) => {
  const apiKey = getGoogleMapsApiKey();
  res.json({
    enabled: Boolean(apiKey),
    apiKey: apiKey || null
  });
});

router.post("/geocode", requireAuth, async (req, res) => {
  const { address } = req.body || {};
  if (!address || !String(address).trim()) {
    return res.status(400).json({ message: "Address text is required." });
  }
  if (!isGoogleMapsConfigured()) {
    return res.status(503).json({
      enabled: false,
      message: "Google Maps API key is not configured yet in .env (GOOGLE_MAPS_API_KEY)."
    });
  }
  const result = await geocodeAddressWithGoogle(address);
  if (!result) {
    return res.status(404).json({ enabled: true, message: "Could not find coordinates for this address." });
  }
  res.json({ enabled: true, ...result });
});

router.get("/directions", requireAuth, async (req, res) => {
  const { originLat, originLng, destLat, destLng } = req.query;
  const fallbackUrl = buildGoogleMapsNavUrl(originLat, originLng, destLat, destLng);

  const dirs = await getDirectionsWithGoogle(originLat, originLng, destLat, destLng);
  if (dirs) {
    return res.json({
      enabled: true,
      googleMapsUrl: fallbackUrl,
      ...dirs
    });
  }

  res.json({
    enabled: isGoogleMapsConfigured(),
    provider: "google_link_fallback",
    googleMapsUrl: fallbackUrl
  });
});

module.exports = router;
