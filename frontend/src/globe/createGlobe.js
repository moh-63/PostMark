// The 3D globe: a white sphere with grey ocean and vector borders (three.js),
// with trip pins drawn as an HTML layer on top. Loaded lazily by the pages
// that show it (see load.js), together with the country data.
//
// Look and scene come from the prototype (assets/globe-source.js); pin maths
// lives in pins.js (pure functions, unit tested).
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DirectionalLight,
  Group,
  HemisphereLight,
  LinearFilter,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { feature, mesh } from "topojson-client";
import worldUrl from "world-atlas/countries-50m.json?url";
import {
  angleForScreenOffset,
  clusterPins,
  clusterThreshold,
  distanceToFit,
  edgeFade,
  fitView,
  horizonMargin,
  latLonToXYZ,
  mergeByCity,
  placesLine,
  roundCoord,
} from "./pins.js";

const COLORS = { ocean: 0xeceff3, land: 0xffffff, border: 0x8c96a3, coast: 0x5f6b7a };
const R = 1;
const FOV = 35;
// Closest zoom. The prototype stopped at 1.8, but from there cities a few
// hundred km apart (Lisbon and Porto) could never split out of a cluster.
// Up close the land fill softens a little; the vector borders stay crisp.
const MIN_DISTANCE = 1.15;
const FIT_MIN_DISTANCE = 1.6; // automatic fits stop here, so a one-city trip keeps some context
const MAX_DISTANCE = 6;
const START_ROTATION = -2.0; // facing Europe/Africa
const IDLE_RESUME_MS = 4000;
const FLY_MS = 1200;
const CARD_GAP = 18; // px between a pin and the bottom of its card (matches the popup transform)
const CARD_MARGIN = 12; // px kept free around the card inside the globe

export class GlobeUnavailableError extends Error {}

/** True if the browser can create a WebGL context (not all can: old devices, some VMs). */
export function hasWebGL() {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

let worldPromise = null; // the country data is fetched once per page
const loadWorld = () => (worldPromise ??= fetch(worldUrl).then((r) => r.json()));

/**
 * @param {HTMLElement} container  sized by CSS; the globe fills it
 * @param {{ label?: string, renderPopup?: (pin) => Node | null }} [options]
 */
export async function createGlobe(container, options = {}) {
  if (!hasWebGL()) throw new GlobeUnavailableError("WebGL is not available");
  const world = await loadWorld();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // --- renderer, scene, camera (as in the prototype) ---------------------------
  let renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true });
  } catch (error) {
    throw new GlobeUnavailableError(error.message);
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.className = "globe__canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", options.label ?? "Globe with the places from your trips");

  const pinLayer = document.createElement("div");
  pinLayer.className = "globe__pins";
  const tooltip = document.createElement("div");
  tooltip.className = "globe__tooltip";
  tooltip.hidden = true;
  const popup = document.createElement("div");
  popup.className = "globe__popup card";
  popup.hidden = true;
  container.classList.add("globe");
  container.append(canvas, pinLayer, tooltip, popup);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 100);
  camera.position.set(0, 0.9, 3.5);

  const group = new Group();
  group.rotation.y = START_ROTATION;
  scene.add(group);

  // Land/ocean texture, neutral greys only. Smaller on phones: it is drawn
  // once on the CPU and a 4096 x 2048 canvas is 32 MB of memory.
  const small = container.clientWidth < 700;
  const W = Math.min(small ? 2048 : 4096, renderer.capabilities.maxTextureSize);
  const texture = new CanvasTexture(drawLand(world, W, W / 2));
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false; // mipmaps blur into a ring at the poles
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  group.add(new Mesh(new SphereGeometry(R, 128, 96), new MeshStandardMaterial({ map: texture, roughness: 0.95, metalness: 0 })));

  const countries = world.objects.countries;
  group.add(borderLines(mesh(world, countries, (a, b) => a !== b), COLORS.border, R * 1.0015, 0.9)); // borders
  group.add(borderLines(mesh(world, countries, (a, b) => a === b), COLORS.coast, R * 1.0015, 0.9)); // coastlines

  scene.add(new HemisphereLight(0xffffff, 0xe3e7ec, 2.2));
  const key = new DirectionalLight(0xffffff, 1.6);
  key.position.set(3, 3, 4);
  scene.add(key);

  // Thin soft rim so the white globe separates from a white page.
  scene.add(new Mesh(new SphereGeometry(R * 1.08, 64, 48), new ShaderMaterial({
    transparent: true,
    side: BackSide,
    depthWrite: false,
    vertexShader: "varying vec3 n; void main(){ n = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }",
    fragmentShader: "varying vec3 n; void main(){ float i = pow(max(0., 0.62 - n.z), 2.2); gl_FragColor = vec4(0.55,0.6,0.68, i*0.55); }",
  })));

  // --- controls and auto-rotate -------------------------------------------------
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.autoRotateSpeed = 0.6;

  let wantsAutoRotate = !reducedMotion;
  let resumeTimer = 0;
  const pauseAutoRotate = () => {
    clearTimeout(resumeTimer);
    controls.autoRotate = false;
  };
  const resumeLater = () => {
    clearTimeout(resumeTimer);
    if (!wantsAutoRotate || !popup.hidden) return;
    resumeTimer = setTimeout(() => {
      controls.autoRotate = wantsAutoRotate && popup.hidden;
      wake();
    }, IDLE_RESUME_MS);
  };
  controls.autoRotate = wantsAutoRotate;
  controls.addEventListener("start", () => {
    pauseAutoRotate();
    hideTooltip();
  });
  controls.addEventListener("end", resumeLater);

  // --- pins ---------------------------------------------------------------------
  let pins = [];
  let clusters = [];
  let clusterDistance = 0;
  const pinNodes = new Map(); // cluster key -> { node, cluster, world }
  let highlight = null; // predicate: pins that stand out (e.g. the selected trip)
  let clickHandler = () => {};
  let popupFor = null; // cluster key the popup is anchored to

  function rebuildClusters() {
    const distance = camera.position.length();
    const height = container.clientHeight || 1;
    clusterDistance = distance;
    clusters = clusterPins(pins, clusterThreshold({ distance, fovDeg: FOV, viewportHeight: height }));
    const keep = new Set();
    for (const cluster of clusters) {
      keep.add(cluster.key);
      const local = new Vector3(...latLonToXYZ(cluster.lat, cluster.lon, R));
      const entry = pinNodes.get(cluster.key) ?? { node: makePinNode(), world: new Vector3() };
      entry.cluster = cluster;
      entry.world.copy(local).applyMatrix4(group.matrixWorld);
      updatePinNode(entry);
      pinNodes.set(cluster.key, entry);
    }
    for (const [key, entry] of pinNodes) {
      if (!keep.has(key)) {
        entry.node.remove();
        pinNodes.delete(key);
        if (popupFor === key) closePopup();
      }
    }
  }

  function makePinNode() {
    // Pins are mouse/touch targets; keyboard users get the same pins as a
    // list next to the globe (the page renders it), so these stay out of the
    // tab order and the accessibility tree.
    const node = document.createElement("button");
    node.type = "button";
    node.className = "globe-pin";
    node.tabIndex = -1;
    node.setAttribute("aria-hidden", "true");
    const count = document.createElement("span");
    count.className = "globe-pin__count";
    node.append(count);
    node.addEventListener("pointerenter", () => showTooltip(node));
    node.addEventListener("pointerleave", hideTooltip);
    node.addEventListener("click", (event) => {
      event.stopPropagation();
      const entry = [...pinNodes.values()].find((e) => e.node === node);
      if (!entry || node.dataset.clickable !== "true") return;
      // A cluster zooms in until it splits; if it is already at the closest
      // zoom (cities a few km apart), act on its biggest city. Every city is
      // also in the list next to the globe.
      const canZoom = camera.position.length() > MIN_DISTANCE * 1.05;
      if (entry.cluster.isCluster && canZoom) zoomToSplit(entry.cluster);
      else clickHandler(entry.cluster.pins[0], entry.cluster);
    });
    pinLayer.append(node);
    return node;
  }

  function updatePinNode({ node, cluster }) {
    node.querySelector(".globe-pin__count").textContent = cluster.count > 1 ? String(cluster.count) : "";
    node.classList.toggle("globe-pin--cluster", cluster.isCluster);
    node.classList.toggle("globe-pin--dim", Boolean(highlight) && !cluster.pins.some(highlight));
    node.dataset.label = describe(cluster);
  }

  const describe = (c) => {
    const place = c.isCluster ? `${c.cities[0]} + ${c.cities.length - 1} more` : c.city;
    const within = c.isCluster ? "" : placesLine(c.pins[0]);
    return [place, within, `${c.count} ${c.count === 1 ? "photo" : "photos"}`].filter(Boolean).join(" · ");
  };

  function showTooltip(node) {
    tooltip.textContent = node.dataset.label ?? ""; // text, never HTML
    tooltip.hidden = node.dataset.clickable !== "true";
    tooltip.style.transform = aboveOf(node);
  }
  const aboveOf = (node) => `${node.style.transform.replace(/ scale\([^)]*\)/, "")} translate(-50%, calc(-100% - 14px))`;
  function hideTooltip() {
    tooltip.hidden = true;
  }

  function zoomToSplit(cluster) {
    const view = fitView(cluster.pins);
    const distance = Math.max(MIN_DISTANCE, camera.position.length() * 0.6);
    flyTo(view.lat, view.lon, distance);
  }

  // --- popup anchored to a pin ----------------------------------------------------
  function openPopup(pin, node = options.renderPopup?.(pin)) {
    if (!node) return;
    const entry = [...pinNodes.values()].find((e) => e.cluster.pins.some((p) => p === pin));
    if (!entry) return;
    popup.replaceChildren(node);
    popup.style.visibility = "";
    popup.hidden = false;
    popupFor = entry.cluster.key;
    // Place it before the browser paints: otherwise the card showed for one
    // frame at the globe's top-left corner, then jumped next to its pin.
    placePins();
    pauseAutoRotate();
    wake();
  }
  /** Height of a card before it is shown (rendered invisibly, then measured). */
  function measureCard(node) {
    popup.replaceChildren(node);
    popup.style.visibility = "hidden";
    popup.hidden = false;
    const height = popup.offsetHeight;
    popup.hidden = true;
    popup.style.visibility = "";
    return height;
  }

  /**
   * Where to aim the camera so the pin sits low enough for its card to fit
   * above it: centred if there is room, otherwise further down. Aiming north
   * of the pin moves it down the screen. The camera looks at the globe at an
   * angle, so "north" is not exactly "down": instead of trusting the
   * approximation, place a probe camera at each candidate aim, project the
   * pin exactly as the real camera would, and bisect until it lands on the
   * wanted pixel. Cheap (no rendering), and still one smooth flight.
   */
  const probe = camera.clone();
  function aimFor(pin, cardHeight, distance) {
    const h = container.clientHeight;
    const needed = cardHeight ? cardHeight + CARD_GAP + CARD_MARGIN : 0;
    const wantY = Math.min(h - 2 * CARD_MARGIN, Math.max(h / 2, needed)); // px from the top
    if (wantY <= h / 2 + 1) return { lat: pin.lat, lon: pin.lon };

    const pinWorld = new Vector3(...latLonToXYZ(pin.lat, pin.lon, R)).applyMatrix4(group.matrixWorld);
    probe.aspect = camera.aspect;
    probe.updateProjectionMatrix();
    const pinYFor = (lat) => {
      const dir = new Vector3(...latLonToXYZ(lat, pin.lon, 1)).applyMatrix4(group.matrixWorld).normalize();
      probe.position.copy(dir.multiplyScalar(distance));
      probe.lookAt(0, 0, 0);
      probe.updateMatrixWorld();
      return ((1 - pinWorld.clone().project(probe).y) / 2) * h;
    };
    // Bracket with the approximation, then bisect on latitude.
    const guess = angleForScreenOffset(wantY - h / 2, { distance, fovDeg: FOV, viewportHeight: h, radius: R });
    let lo = pin.lat;
    let hi = Math.min(85, pin.lat + (2 * guess * 180) / Math.PI + 1);
    if (pinYFor(hi) < wantY) return { lat: hi, lon: pin.lon }; // as far as it can go
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (pinYFor(mid) < wantY) lo = mid;
      else hi = mid;
    }
    return { lat: (lo + hi) / 2, lon: pin.lon };
  }

  function closePopup() {
    if (popup.hidden) return;
    popup.hidden = true;
    popup.replaceChildren();
    popupFor = null;
    resumeLater();
  }
  const onDocumentPointer = (event) => {
    if (!popup.hidden && !popup.contains(event.target)) closePopup();
  };
  const onKey = (event) => event.key === "Escape" && closePopup();
  document.addEventListener("pointerdown", onDocumentPointer);
  document.addEventListener("keydown", onKey);

  // --- per-frame pin placement ----------------------------------------------------
  const projected = new Vector3();
  function placePins() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    for (const entry of pinNodes.values()) {
      const fade = edgeFade(horizonMargin(entry.world.toArray(), camera.position.toArray(), R));
      projected.copy(entry.world).project(camera);
      const x = ((projected.x + 1) / 2) * w;
      const y = ((1 - projected.y) / 2) * h;
      const { node } = entry;
      node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${fade.scale.toFixed(3)})`;
      const dim = node.classList.contains("globe-pin--dim") ? 0.35 : 1; // not in the selected trip
      node.style.opacity = (fade.opacity * dim).toFixed(3);
      node.style.visibility = fade.visible ? "visible" : "hidden";
      node.style.pointerEvents = fade.clickable ? "auto" : "none"; // hidden pins cannot be clicked
      node.dataset.clickable = String(fade.clickable);
      if (entry.cluster.key === popupFor) {
        // Keep the card inside the globe sideways: near an edge it slides in
        // rather than being cut off (it stays above its pin vertically).
        const half = popup.offsetWidth / 2 + CARD_MARGIN;
        const cardX = Math.min(w - half, Math.max(half, x));
        popup.style.transform = `translate3d(${cardX.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, calc(-100% - ${CARD_GAP}px))`;
        if (!fade.clickable) closePopup(); // the pin went round the horizon
      }
    }
    if (!tooltip.hidden) {
      const hovered = [...pinNodes.values()].find((e) => e.node.matches(":hover"));
      if (hovered?.node.dataset.clickable === "true") tooltip.style.transform = aboveOf(hovered.node);
      else hideTooltip();
    }
  }

  // --- fly-to animation -------------------------------------------------------------
  let flight = null;
  function flyTo(lat, lon, distance = camera.position.length()) {
    const target = new Vector3(...latLonToXYZ(lat, lon, 1)).applyMatrix4(group.matrixWorld).normalize();
    const to = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, distance));
    pauseAutoRotate();
    if (reducedMotion) {
      camera.position.copy(target.multiplyScalar(to));
      controls.update();
      flight = null;
      resumeLater();
      wake();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      flight = {
        fromDir: camera.position.clone().normalize(),
        fromLen: camera.position.length(),
        toDir: target,
        toLen: to,
        start: null, // set on the first visible frame, so the flight is seen in full
        resolve,
      };
      wake();
    });
  }

  function stepFlight(now) {
    if (!flight) return false;
    flight.start ??= now;
    const t = Math.min(1, (now - flight.start) / FLY_MS);
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; // ease in-out
    const dir = slerp(flight.fromDir, flight.toDir, e);
    camera.position.copy(dir.multiplyScalar(flight.fromLen + (flight.toLen - flight.fromLen) * e));
    if (t === 1) {
      const { resolve } = flight;
      flight = null;
      resumeLater();
      resolve();
    }
    return true;
  }

  // --- render loop: only while visible, only when something changed ---------------------
  let dirty = true;
  let onScreen = true;
  let looping = false;
  function tick(now) {
    const flying = stepFlight(now);
    const moved = controls.update();
    if (!clusterDistance || Math.abs(camera.position.length() - clusterDistance) / clusterDistance > 0.03) rebuildClusters();
    if (flying || moved || dirty) {
      renderer.render(scene, camera);
      placePins();
      dirty = false;
    } else if (!controls.autoRotate) {
      // Nothing moves: stop asking for frames until something happens
      // (a drag, a fly-to, new pins, auto-rotate resuming). Saves battery.
      renderer.setAnimationLoop(null);
      looping = false;
    }
  }
  function startLoop() {
    const shouldRun = onScreen && document.visibilityState === "visible";
    if (shouldRun && !looping) renderer.setAnimationLoop(tick);
    if (!shouldRun && looping) renderer.setAnimationLoop(null);
    looping = shouldRun;
  }
  function wake() {
    dirty = true; // draw at least one frame
    startLoop();
  }
  // Drags and wheel/trackpad zoom move the camera inside their own event
  // handlers (OrbitControls calls update() there) and emit "change": that
  // frame must be drawn. Waking only the loop was not enough: the next tick
  // found nothing left to move, drew nothing and stopped, so a zoom on a
  // still globe stayed invisible until the next drag. "change" only fires
  // when the camera really moved, so this cannot keep the loop running.
  controls.addEventListener("change", wake);

  const resizer = new ResizeObserver(() => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    rebuildClusters();
    wake();
  });
  resizer.observe(container);

  const visibility = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    wake();
  });
  visibility.observe(container);
  const onVisibility = () => wake();
  document.addEventListener("visibilitychange", onVisibility);

  group.updateMatrixWorld(true);
  wake();

  // --- public API ----------------------------------------------------------------
  return {
    /** Pins from the API ({city, country_code, lat, lon, count, ...}); one per city. */
    setPins(list, { highlight: predicate = null } = {}) {
      highlight = predicate;
      pins = mergeByCity(list.filter((p) => p.lat != null && p.lon != null)).map((p) => ({
        ...p,
        lat: roundCoord(p.lat), // ~1 km: never draw a photo's exact spot
        lon: roundCoord(p.lon),
      }));
      closePopup();
      rebuildClusters();
      wake();
    },
    /** callback(pin): a single city pin was clicked (clusters zoom in instead). */
    onPinClick(callback) {
      clickHandler = callback;
    },
    /** Open the popup for a pin (e.g. from the accessible list): bring it round first. */
    async showPin(pin) {
      const target = pins.find((p) => p.city === pin.city && p.country_code === pin.country_code);
      if (!target) return;
      closePopup();
      // Measure the card first, so one flight lands the pin where its whole
      // card fits above it (on phones the globe is shorter than centre + card).
      const card = options.renderPopup?.(target) ?? null;
      const cardHeight = card ? measureCard(card) : 0;
      let distance = Math.min(camera.position.length(), 2.6);
      let aim = aimFor(target, cardHeight, distance);
      await flyTo(aim.lat, aim.lon, distance);
      rebuildClusters();
      placePins();
      const entry = [...pinNodes.values()].find((e) => e.cluster.pins.includes(target));
      if (entry?.cluster.isCluster) {
        distance = MIN_DISTANCE; // split it out of its cluster
        aim = aimFor(target, cardHeight, distance);
        await flyTo(aim.lat, aim.lon, distance);
      }
      rebuildClusters();
      placePins();
      if (card) openPopup(target, card);
    },
    openPopup,
    closePopup,
    flyTo,
    /** Rotate and zoom so that all the given pins are in view. */
    fitPins(list) {
      const view = fitView(list.filter((p) => p.lat != null));
      if (!view) return flyTo(0, 0, MAX_DISTANCE);
      return flyTo(view.lat, view.lon, distanceToFit(view.radius, { fovDeg: FOV, aspect: camera.aspect, min: FIT_MIN_DISTANCE, max: MAX_DISTANCE }));
    },
    setAutoRotate(on) {
      wantsAutoRotate = on && !reducedMotion;
      if (wantsAutoRotate) resumeLater();
      else pauseAutoRotate();
    },
    dispose() {
      renderer.setAnimationLoop(null);
      looping = false;
      clearTimeout(resumeTimer);
      resizer.disconnect();
      visibility.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("pointerdown", onDocumentPointer);
      document.removeEventListener("keydown", onKey);
      controls.dispose();
      scene.traverse((object) => {
        object.geometry?.dispose();
        object.material?.map?.dispose();
        object.material?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss(); // browsers allow only a few WebGL contexts at once
      container.classList.remove("globe");
      for (const node of [canvas, pinLayer, tooltip, popup]) node.remove();
    },
  };
}

// --- scene helpers (unchanged from the prototype, apart from structure) --------------

function drawLand(world, W, H) {
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d");
  g.fillStyle = `#${COLORS.ocean.toString(16).padStart(6, "0")}`;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#ffffff";
  const land = feature(world, world.objects.land);
  const px = ([lon, lat]) => [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];
  const geometry = land.type === "FeatureCollection" ? land.features[0].geometry : land.geometry;
  for (const poly of geometry.coordinates) {
    g.beginPath();
    for (const ring of poly) {
      // Unwrap longitudes so shapes crossing the antimeridian stay continuous.
      const pts = [];
      let off = 0;
      ring.forEach((p, i) => {
        if (i && Math.abs(p[0] + off - pts[i - 1][0]) > 180) off += pts[i - 1][0] > p[0] + off ? 360 : -360;
        pts.push([p[0] + off, p[1]]);
      });
      const net = pts[pts.length - 1][0] - pts[0][0];
      if (Math.abs(net) > 180) {
        // The ring encircles a pole: close it through the pole.
        const pole = ring.reduce((a, p) => a + p[1], 0) < 0 ? -90 : 90;
        pts.push([pts[pts.length - 1][0], pole], [pts[0][0], pole]);
      }
      for (const dx of [-360, 0, 360]) {
        pts.forEach((p, i) => {
          const [x, y] = px([p[0] + dx, p[1]]);
          if (i) g.lineTo(x, y);
          else g.moveTo(x, y);
        });
      }
      g.closePath();
    }
    g.fill("nonzero");
  }
  return cv;
}

/** Vector borders as 3D line segments: crisp at any zoom. */
function borderLines(geo, color, r, opacity) {
  const out = [];
  const push = (lon, lat) => out.push(...latLonToXYZ(lat, lon, r));
  for (const line of geo.coordinates) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      if (Math.abs(b[0] - a[0]) > 170 || (Math.abs(a[0]) > 179.9 && a[0] === b[0])) continue; // antimeridian cut edges
      if (a[1] < -84 && b[1] < -84) continue;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.5)); // densify
      let prev = a;
      for (let k = 1; k <= n; k++) {
        const cur = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        push(prev[0], prev[1]);
        push(cur[0], cur[1]);
        prev = cur;
      }
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute("position", new BufferAttribute(new Float32Array(out), 3));
  return new LineSegments(geom, new LineBasicMaterial({ color, transparent: true, opacity }));
}

/** Spherical interpolation between two unit vectors. */
function slerp(a, b, t) {
  const cos = Math.max(-1, Math.min(1, a.dot(b)));
  const angle = Math.acos(cos);
  if (angle < 1e-4) return a.clone().lerp(b, t).normalize();
  const sin = Math.sin(angle);
  return a.clone().multiplyScalar(Math.sin((1 - t) * angle) / sin).add(b.clone().multiplyScalar(Math.sin(t * angle) / sin));
}
