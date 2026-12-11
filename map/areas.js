// Central Saint Petersburg: dense historic urban core, bounded to keep the Neva mostly outside the playable area.
export const DISTRICT_1 = Object.freeze({
  id: 'district-1-central-spb',
  name: 'Центр Санкт-Петербурга',
  cellMeters: 8,
  rotationDegrees: 0,
  // From the Admiralty / Palace Square area east toward the Fontanka and south toward the Obvodny Canal.
  // The northern edge follows the southern bank of the Neva rather than including the river as playable space.
  boundary: Object.freeze([
    [30.2970, 59.9370],
    [30.3000, 59.9415],
    [30.3090, 59.9440],
    [30.3430, 59.9445],
    [30.3610, 59.9430],
    [30.3720, 59.9370],
    [30.3720, 59.9150],
    [30.2970, 59.9150]
  ]),
  overpassBounds: Object.freeze({
    south: 59.9135,
    west: 30.2950,
    north: 59.9460,
    east: 30.3740
  })
});
