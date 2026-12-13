# a Google Takeout Location History, written by hand

These two files are written by hand in the shape Google documents for Takeout's Location History, not exported from a
real account: every place, time and device tag is made up.

- `Semantic Location History/2026/2026_NOVEMBER.json`: Timeline's month file, `timelineObjects` of `placeVisit` (a stay:
  `location { latitudeE7, longitudeE7, placeId, address, name }`, `duration { startTimestamp, endTimestamp }`) and
  `activitySegment` (a move: `startLocation`, `endLocation`, `duration`, `distance`, `activityType`). The Basel stay
  uses the older `startTimestampMs` form that exports before 2022 carry.
- `Records.json`: the raw fixes, `locations[] { latitudeE7, longitudeE7, accuracy, source, timestamp }`, one in the older
  `timestampMs` form, one with no time and one with no point (both are left out by the importer).

The field names are those of the Location History JSON that Takeout wrote until Timeline moved to the phone in 2024,
as Google's Takeout help and the public parsers of real exports describe them. They were not checked against a real
export here: none is on this machine. An export of the on-device Timeline (`Timeline.json`, `semanticSegments`) is
another format: its fixture is `../location-timeline/`.
