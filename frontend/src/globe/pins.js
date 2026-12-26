// Pin maths for the globe: pure functions (no three.js, no DOM), unit tested
// in tests/pins.test.js. Vectors are plain [x, y, z] arrays.

const DEG = Math.PI / 180;

/** Same mapping as the globe's borders (globe-source prototype), so pins line up. */
export function latLonToXYZ(lat, lon, r = 1) {
  const phi = (90 - lat) * DEG;
  const th = (lon + 180) * DEG;
  return [-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th)];
}

export function xyzToLatLon([x, y, z]) {
  const r = Math.hypot(x, y, z);
  const lat = 90 - Math.acos(Math.max(-1, Math.min(1, y / r))) / DEG;
  let lon = Math.atan2(z, -x) / DEG - 180;
  if (lon < -180) lon += 360;
  return { lat, lon };
}

/**
 * Privacy: the API's city pin is the average of that city's photo positions,
 * so a city with one photo would be drawn at that photo's exact spot. Two
 * decimals (~1 km) is plenty for a pin on a globe.
 */
export const roundCoord = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => {
  const l = Math.hypot(...v);
  return l === 0 ? v : v.map((c) => c / l);
};

export const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));

/**
 * How far a point on the sphere is in front of the horizon seen from the
 * camera: > 0 visible, <= 0 behind the globe. From distance d a sphere of
 * radius R shows the cap where dot(point, camera) > R / d. That is less
 * than a full hemisphere (about 73 degrees from the centre at d = 3.5).
 */
export function horizonMargin(point, camera, radius = 1) {
  const c = Math.hypot(...camera);
  return dot(unit(point), unit(camera)) - radius / c;
}

export const FADE_BAND = 0.12;
const CLICKABLE_FROM = 0.35;

/** Opacity and scale for a pin near the edge: fades and shrinks rather than popping. */
export function edgeFade(margin, band = FADE_BAND) {
  if (margin <= 0) return { visible: false, clickable: false, opacity: 0, scale: 0.6 };
  const t = Math.min(1, margin / band);
  const eased = t * t * (3 - 2 * t); // smoothstep: gentle at both ends
  return {
    visible: true,
    clickable: eased >= CLICKABLE_FROM, // a faint pin at the edge cannot be clicked
    opacity: eased,
    scale: 0.6 + 0.4 * eased,
  };
}

/** Weighted mean position on the sphere (works across the antimeridian). */
function meanPosition(items) {
  const sum = [0, 0, 0];
  for (const { lat, lon, weight } of items) {
    const p = latLonToXYZ(lat, lon);
    for (let i = 0; i < 3; i++) sum[i] += p[i] * weight;
  }
  return xyzToLatLon(unit(sum));
}

const union = (lists) => [...new Set(lists.flat())];

/** One pin per city (city + country), adding counts and ids. */
export function mergeByCity(pins) {
  const groups = new Map();
  for (const pin of pins) {
    const key = `${pin.city}|${pin.country_code ?? ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pin);
  }
  return [...groups.values()].map((group) => {
    const { lat, lon } = meanPosition(group.map((p) => ({ lat: p.lat, lon: p.lon, weight: p.count })));
    return {
      ...group[0],
      lat,
      lon,
      count: group.reduce((n, p) => n + p.count, 0),
      photo_ids: union(group.map((p) => p.photo_ids ?? [])),
      trip_ids: union(group.map((p) => p.trip_ids ?? [])),
      places: union(group.map((p) => p.places ?? [])),
    };
  });
}

/**
 * The pins as a list grouped by country: [{country, code, count, cities}].
 * Countries with the most photos come first, and so do cities within one;
 * ties are alphabetical, so the order never jumps around.
 */
export function groupByCountry(pins) {
  const groups = new Map();
  for (const pin of mergeByCity(pins.filter((p) => p.city))) {
    const code = pin.country_code ?? "";
    if (!groups.has(code)) groups.set(code, { country: pin.country || code || "Elsewhere", code, count: 0, cities: [] });
    const group = groups.get(code);
    group.count += pin.count;
    group.cities.push(pin);
  }
  for (const group of groups.values()) group.cities.sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
  return [...groups.values()].sort((a, b) => b.count - a.count || a.country.localeCompare(b.country));
}

/** A city's neighbourhoods on one short line: "Eixample, Gràcia +2" ("" if none). */
export function placesLine(pin, max = 2) {
  const places = pin.places ?? []; // missing on an older API
  const more = places.length - max;
  return places.slice(0, max).join(", ") + (more > 0 ? ` +${more}` : "");
}

/**
 * Smallest angle (radians) between two pins before they overlap on screen,
 * so clusters merge when zoomed out and split when zoomed in. Near the centre
 * of the globe one radian of surface spans R * f / (d - R) pixels, where f is
 * the focal length in pixels.
 */
export function clusterThreshold({ distance, fovDeg, viewportHeight, minPx = 32, radius = 1 }) {
  const focal = viewportHeight / 2 / Math.tan((fovDeg * DEG) / 2);
  const pxPerRadian = (radius * focal) / Math.max(1e-6, distance - radius);
  return minPx / pxPerRadian;
}

/**
 * Greedy clustering by angular distance: biggest pins claim their neighbours.
 * Deterministic (ties broken by city name), and every photo stays counted.
 */
export function clusterPins(pins, thresholdRad) {
  const sorted = [...pins].sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
  const clusters = [];
  for (const pin of sorted) {
    const p = latLonToXYZ(pin.lat, pin.lon);
    const home = clusters.find((c) => angleBetween(c.anchor, p) < thresholdRad);
    if (home) home.members.push(pin);
    else clusters.push({ anchor: p, members: [pin] });
  }
  return clusters.map(({ members }) => {
    const { lat, lon } = meanPosition(members.map((m) => ({ lat: m.lat, lon: m.lon, weight: m.count })));
    const lead = members[0];
    return {
      key: members.map((m) => `${m.city}|${m.country_code ?? ""}`).sort().join("+"),
      city: lead.city,
      country: lead.country,
      cities: members.map((m) => m.city),
      lat,
      lon,
      count: members.reduce((n, m) => n + m.count, 0),
      photo_ids: union(members.map((m) => m.photo_ids ?? [])),
      trip_ids: union(members.map((m) => m.trip_ids ?? [])),
      thumb_url: lead.thumb_url ?? null,
      pins: members,
      isCluster: members.length > 1,
    };
  });
}

/** Centre and angular radius (radians) of a set of pins, or null. */
export function fitView(pins) {
  if (!pins.length) return null;
  const points = pins.map((p) => latLonToXYZ(p.lat, p.lon));
  const sum = points.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]);
  if (Math.hypot(...sum) < 1e-9) return { lat: 0, lon: 0, radius: Math.PI }; // spread round the globe
  const centre = unit(sum);
  const { lat, lon } = xyzToLatLon(centre);
  return { lat, lon, radius: Math.max(...points.map((p) => angleBetween(centre, p))) };
}

/**
 * Camera distance that fits a cap of the given angular radius in view.
 * A point at angle theta from the centre is seen at atan(R sin theta /
 * (d - R cos theta)) from the view axis; solve for d at the allowed angle.
 */
export function distanceToFit(angularRadius, { fovDeg, aspect, min, max, radius = 1, margin = 0.8 }) {
  if (angularRadius >= Math.PI / 2.2) return max; // wider than the visible cap
  const vHalf = (fovDeg * DEG) / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * aspect);
  const allowed = Math.min(vHalf, hHalf) * margin;
  const inView = radius * Math.cos(angularRadius) + (radius * Math.sin(angularRadius)) / Math.tan(allowed);
  // The whole cap must also be in front of the horizon: the camera sees the
  // cap dot(p, camera) > R / d, so d >= R / cos(theta). Without this, wide
  // trips zoomed back in and their outer pins ended up behind the globe.
  // 5% extra keeps edge pins out of the fade band.
  const inFront = (radius / Math.cos(angularRadius)) * 1.05;
  return Math.min(max, Math.max(min, inView, inFront));
}

/**
 * How far (radians) to aim the camera past a pin so that the pin appears
 * `px` pixels below the centre of the view, e.g. to make room for its card
 * above it. A surface point at angle a from the view centre appears
 * f * R sin(a) / (d - R cos(a)) pixels from the centre (f = focal length in
 * pixels); that grows with a, so solve it by bisection up to the horizon.
 */
export function angleForScreenOffset(px, { distance, fovDeg, viewportHeight, radius = 1 }) {
  if (px <= 0) return 0;
  const focal = viewportHeight / 2 / Math.tan((fovDeg * DEG) / 2);
  const offset = (a) => (focal * radius * Math.sin(a)) / (distance - radius * Math.cos(a));
  let lo = 0;
  let hi = Math.acos(radius / distance) * 0.95; // stay inside the visible cap
  if (offset(hi) <= px) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (offset(mid) < px) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
