function getGoogleMapsApiKey() {
  return String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
}

function isGoogleMapsConfigured() {
  return Boolean(getGoogleMapsApiKey());
}

/**
 * Resolve street address into latitude/longitude via Google Geocoding API.
 * Returns null gracefully when API key is missing or geocoding fails.
 */
async function geocodeAddressWithGoogle(addressText) {
  const apiKey = getGoogleMapsApiKey();
  const query = String(addressText || "").trim();
  if (!apiKey || !query) return null;

  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&region=in&key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url);
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.status !== "OK" || !data.results?.length) {
      return null;
    }
    const loc = data.results[0].geometry?.location;
    if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) return null;
    return {
      latitude: Number(Number(loc.lat).toFixed(8)),
      longitude: Number(Number(loc.lng).toFixed(8)),
      formattedAddress: data.results[0].formatted_address || query
    };
  } catch {
    return null;
  }
}

/**
 * Fetch driving directions from Google Directions API when configured.
 */
async function getDirectionsWithGoogle(originLat, originLng, destLat, destLng) {
  const apiKey = getGoogleMapsApiKey();
  const oLat = Number(originLat);
  const oLng = Number(originLng);
  const dLat = Number(destLat);
  const dLng = Number(destLng);

  if (!apiKey || ![oLat, oLng, dLat, dLng].every(Number.isFinite)) {
    return null;
  }

  try {
    const url =
      `https://maps.googleapis.com/maps/api/directions/json?origin=${oLat},${oLng}` +
      `&destination=${dLat},${dLng}&mode=driving&region=in&key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url);
    const data = await response.json().catch(() => null);
    const route = data?.routes?.[0];
    const leg = route?.legs?.[0];
    if (!response.ok || data?.status !== "OK" || !route || !leg) {
      return null;
    }
    return {
      provider: "google_maps",
      distanceMeters: leg.distance?.value ?? null,
      distanceText: leg.distance?.text || null,
      distanceKm: leg.distance?.value ? Number((leg.distance.value / 1000).toFixed(2)) : null,
      durationSeconds: leg.duration?.value ?? null,
      durationText: leg.duration?.text || null,
      overviewPolyline: route.overview_polyline?.points || null,
      startAddress: leg.start_address || null,
      endAddress: leg.end_address || null
    };
  } catch {
    return null;
  }
}

function buildGoogleMapsNavUrl(originLat, originLng, destLat, destLng) {
  const hasOrigin = Number.isFinite(Number(originLat)) && Number.isFinite(Number(originLng));
  const hasDest = Number.isFinite(Number(destLat)) && Number.isFinite(Number(destLng));
  if (hasOrigin && hasDest) {
    return `https://www.google.com/maps/dir/?api=1&origin=${originLat},${originLng}&destination=${destLat},${destLng}&travelmode=driving`;
  }
  if (hasDest) {
    return `https://www.google.com/maps/search/?api=1&query=${destLat},${destLng}`;
  }
  return null;
}

module.exports = {
  getGoogleMapsApiKey,
  isGoogleMapsConfigured,
  geocodeAddressWithGoogle,
  getDirectionsWithGoogle,
  buildGoogleMapsNavUrl
};
