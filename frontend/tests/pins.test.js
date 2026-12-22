import { describe, expect, it } from "vitest";
import {
  angleBetween,
  angleForScreenOffset,
  clusterPins,
  clusterThreshold,
  distanceToFit,
  edgeFade,
  fitView,
  horizonMargin,
  latLonToXYZ,
  groupByCountry,
  mergeByCity,
  placesLine,
  roundCoord,
  xyzToLatLon,
} from "../src/globe/pins.js";

const pin = (city, lat, lon, count = 1, extra = {}) => ({
  city, country: "Country", country_code: "CC", lat, lon, count,
  photo_ids: [`${city}-photo`], trip_ids: ["t1"], thumb_url: null, ...extra,
});
const len = ([x, y, z]) => Math.hypot(x, y, z);

describe("lat/lon <-> sphere", () => {
  it("puts points on the sphere and converts back", () => {
    for (const [lat, lon] of [[38.72, -9.14], [-33.87, 151.21], [0, 179.9], [64.1, -21.9]]) {
      const p = latLonToXYZ(lat, lon, 2);
      expect(len(p)).toBeCloseTo(2, 9);
      const back = xyzToLatLon(p);
      expect(back.lat).toBeCloseTo(lat, 9);
      expect(back.lon).toBeCloseTo(lon, 9);
    }
  });

  it("matches the prototype's mapping (borders and pins line up)", () => {
    // Prototype: x = -r sin(phi) cos(th), y = r cos(phi), z = r sin(phi) sin(th)
    expect(latLonToXYZ(90, 0)[1]).toBeCloseTo(1); // north pole on +y
    expect(latLonToXYZ(0, -180)[0]).toBeCloseTo(-1); // lon -180 on -x
  });

  it("rounds positions to about 1 km before drawing (privacy)", () => {
    expect(roundCoord(38.722345)).toBe(38.72);
    expect(roundCoord(-9.139399)).toBe(-9.14);
  });
});

describe("hemisphere visibility", () => {
  const camera = [0, 0, 3.5]; // looking at the globe from +z

  it("a pin facing the camera is visible, one behind the globe is not", () => {
    expect(horizonMargin([0, 0, 1], camera)).toBeGreaterThan(0);
    expect(horizonMargin([0, 0, -1], camera)).toBeLessThan(0);
  });

  it("uses the true horizon (R / distance), not the 90 degree terminator", () => {
    // From distance 3.5 the visible cap ends where dot(pin, camera) = 1/3.5,
    // i.e. about 73.4 degrees from the view axis, not 90.
    const at = (deg) => [Math.sin(deg * Math.PI / 180), 0, Math.cos(deg * Math.PI / 180)];
    expect(horizonMargin(at(72), camera)).toBeGreaterThan(0);
    expect(horizonMargin(at(75), camera)).toBeLessThan(0);
    expect(horizonMargin(at(85), camera)).toBeLessThan(0); // past the horizon though < 90
  });
});

describe("fading near the edge", () => {
  it("is fully hidden and not clickable behind the horizon", () => {
    expect(edgeFade(-0.2)).toEqual({ visible: false, clickable: false, opacity: 0, scale: 0.6 });
    expect(edgeFade(0).visible).toBe(false);
  });

  it("fades in smoothly instead of popping", () => {
    const steps = [0.01, 0.03, 0.06, 0.09, 0.12].map((m) => edgeFade(m));
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].opacity).toBeGreaterThan(steps[i - 1].opacity);
      expect(steps[i].scale).toBeGreaterThan(steps[i - 1].scale);
    }
    expect(steps[0].opacity).toBeLessThan(0.05); // barely there at the very edge
    expect(steps.at(-1)).toMatchObject({ opacity: 1, scale: 1, clickable: true });
  });

  it("a faint pin near the edge cannot be clicked", () => {
    expect(edgeFade(0.02)).toMatchObject({ visible: true, clickable: false });
  });
});

describe("one pin per city", () => {
  it("merges pins of the same city and country, adding counts and ids", () => {
    const merged = mergeByCity([
      pin("Lisbon", 38.72, -9.14, 3, { trip_ids: ["t1"] }),
      pin("Lisbon", 38.70, -9.20, 1, { trip_ids: ["t2"], photo_ids: ["x"] }),
      pin("Porto", 41.15, -8.61, 2),
    ]);
    expect(merged).toHaveLength(2);
    const lisbon = merged.find((p) => p.city === "Lisbon");
    expect(lisbon.count).toBe(4);
    expect(lisbon.trip_ids.sort()).toEqual(["t1", "t2"]);
    expect(lisbon.photo_ids).toContain("x");
    expect(lisbon.lat).toBeGreaterThan(38.70); // count-weighted position
    expect(lisbon.lat).toBeLessThan(38.72);
  });

  it("shows a city's neighbourhoods on one short line", () => {
    const [barcelona] = mergeByCity([
      pin("Barcelona", 41.39, 2.16, 3, { places: ["Eixample", "la Vila de Gràcia"] }),
      pin("Barcelona", 41.38, 2.18, 1, { places: ["Eixample", "Ciutat Vella"] }),
    ]);
    expect(placesLine(barcelona)).toBe("Eixample, la Vila de Gràcia +1");
    expect(placesLine({ places: ["Eixample"] })).toBe("Eixample");
    expect(placesLine({})).toBe(""); // an API without places
  });

  it("groups the list by country, most photos first", () => {
    const es = { country: "Spain", country_code: "ES" };
    const tr = { country: "Turkey", country_code: "TR" };
    const groups = groupByCountry([
      pin("Barcelona", 41.39, 2.16, 4, es),
      pin("Göreme", 38.64, 34.83, 8, tr),
      pin("Granada", 37.18, -3.6, 8, es),
      pin("Mardin", 37.31, 40.74, 8, tr),
      pin(null, 0, 0, 1, tr), // no city: not a place to list
    ]);
    expect(groups.map((g) => [g.country, g.count, g.cities.map((c) => c.city)])).toEqual([
      ["Turkey", 16, ["Göreme", "Mardin"]],
      ["Spain", 12, ["Granada", "Barcelona"]],
    ]);
    expect(groupByCountry([])).toEqual([]);
  });

  it("keeps same-named cities in different countries apart", () => {
    const merged = mergeByCity([
      pin("Valencia", 39.47, -0.38, 1, { country_code: "ES" }),
      pin("Valencia", 10.16, -68.0, 1, { country_code: "VE" }),
    ]);
    expect(merged).toHaveLength(2);
  });

  it("averages across the antimeridian correctly", () => {
    const [p] = mergeByCity([pin("Taveuni", -16.8, 179.9), pin("Taveuni", -16.8, -179.9)]);
    expect(Math.abs(p.lon)).toBeGreaterThan(179); // not 0 (the naive average)
  });
});

describe("clustering", () => {
  const pins = [pin("Lisbon", 38.72, -9.14, 5), pin("Sintra", 38.80, -9.38, 2), pin("Tokyo", 35.68, 139.69, 4)];

  it("merges nearby pins when zoomed out and keeps far ones apart", () => {
    const clusters = clusterPins(pins, 2 * Math.PI / 180); // 2 degrees
    expect(clusters).toHaveLength(2);
    const lisbon = clusters.find((c) => c.city === "Lisbon");
    expect(lisbon).toMatchObject({ count: 7, isCluster: true });
    expect(lisbon.cities).toEqual(["Lisbon", "Sintra"]); // biggest first
  });

  it("splits them again when zoomed in", () => {
    const clusters = clusterPins(pins, 0.05 * Math.PI / 180);
    expect(clusters).toHaveLength(3);
    expect(clusters.every((c) => !c.isCluster)).toBe(true);
  });

  it("the threshold shrinks as the camera moves closer", () => {
    const far = clusterThreshold({ distance: 6, fovDeg: 35, viewportHeight: 800 });
    const near = clusterThreshold({ distance: 1.8, fovDeg: 35, viewportHeight: 800 });
    expect(near).toBeLessThan(far);
    expect(far).toBeGreaterThan(0);
  });

  it("is deterministic and keeps every photo", () => {
    const a = clusterPins(pins, 0.03);
    const b = clusterPins([...pins].reverse(), 0.03);
    expect(a.map((c) => c.key)).toEqual(b.map((c) => c.key));
    expect(a.reduce((n, c) => n + c.count, 0)).toBe(11);
  });
});

describe("fitting a trip in view", () => {
  it("centres on the pins and measures their spread", () => {
    const view = fitView([pin("Lisbon", 38.72, -9.14), pin("Porto", 41.15, -8.61)]);
    expect(view.lat).toBeCloseTo(39.94, 1);
    expect(view.lon).toBeCloseTo(-8.85, 1);
    expect(angleBetween(latLonToXYZ(38.72, -9.14), latLonToXYZ(view.lat, view.lon))).toBeCloseTo(view.radius, 6);
  });

  it("returns nothing for no pins", () => {
    expect(fitView([])).toBeNull();
  });

  it("zooms closer for a small trip than for a wide one", () => {
    const opts = { fovDeg: 35, aspect: 1.5, min: 1.8, max: 6 };
    const city = distanceToFit(0.002, opts); // one city
    const europe = distanceToFit(0.3, opts); // ~2,000 km across
    const world = distanceToFit(1.4, opts);
    expect(city).toBe(1.8); // clamped to the closest zoom
    expect(europe).toBeGreaterThan(city);
    expect(europe).toBeLessThan(6);
    expect(world).toBe(6); // more than a hemisphere: show the whole globe
  });

  it("never zooms back in as a trip gets wider (outer pins stay in front)", () => {
    const opts = { fovDeg: 35, aspect: 1.5, min: 1.8, max: 6 };
    let previous = 0;
    for (let r = 0; r < 1.42; r += 0.02) {
      const d = distanceToFit(r, opts);
      expect(d).toBeGreaterThanOrEqual(previous);
      if (d < 6) expect(horizonMargin(latLonToXYZ(0, (r * 180) / Math.PI), latLonToXYZ(0, 0, d))).toBeGreaterThan(0);
      previous = d;
    }
  });
});

describe("angleBetween", () => {
  it("is 0 for the same point and pi for opposite points", () => {
    expect(angleBetween([0, 0, 1], [0, 0, 1])).toBeCloseTo(0);
    expect(angleBetween([0, 0, 1], [0, 0, -1])).toBeCloseTo(Math.PI);
  });
});

describe("placing a pin lower on screen (room for its card)", () => {
  const view = { distance: 2.6, fovDeg: 35, viewportHeight: 420 };
  const screenOffset = (angle) => {
    // Forward model: pixels below the centre for a surface point `angle` radians from the view centre.
    const f = view.viewportHeight / 2 / Math.tan((view.fovDeg * Math.PI) / 360);
    return (f * Math.sin(angle)) / (view.distance - Math.cos(angle));
  };

  it("needs no turn for no offset", () => {
    expect(angleForScreenOffset(0, view)).toBe(0);
  });

  it("finds the angle that moves the pin the requested number of pixels", () => {
    for (const px of [20, 80, 150]) {
      expect(screenOffset(angleForScreenOffset(px, view))).toBeCloseTo(px, 1);
    }
  });

  it("needs a bigger turn when the camera is further away (each degree covers fewer pixels)", () => {
    expect(angleForScreenOffset(100, { ...view, distance: 5 })).toBeGreaterThan(angleForScreenOffset(100, view));
  });
});
