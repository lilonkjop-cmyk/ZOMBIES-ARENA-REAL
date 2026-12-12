// Hamburg city map, centered on the St. Nikolai Memorial in Altstadt.
// The memorial is the geographic anchor of the complete campaign map; the five
// playable areas will expand contiguously outward from this central district.
export const DISTRICT_1 = Object.freeze({
  id: 'district-1-hamburg-center',
  name: 'Гамбург — центр у мемориала Святого Николая',
  cellMeters: 8,
  rotationDegrees: 0,
  // Approx. 4.2 x 3.3 km initial city-map footprint centered on Mahnmal St. Nikolai.
  // Exact five campaign-area boundaries are to be selected after reviewing OSM preview.
  boundary: Object.freeze([
    [9.9594, 53.5328],
    [10.0224, 53.5328],
    [10.0224, 53.5623],
    [9.9594, 53.5623]
  ]),
  overpassBounds: Object.freeze({
    south: 53.5318,
    west: 9.9584,
    north: 53.5633,
    east: 10.0234
  })
});
