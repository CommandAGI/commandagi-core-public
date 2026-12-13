# a phone's Timeline export (Timeline.json), written by hand

`Timeline.json` is written by hand, not exported from a real phone: every place, time and device value is made up. It
has the shape of the file a phone writes since Timeline moved onto the device in 2024 (Android: Settings → Location →
Location services → Timeline → Export Timeline data; Google's help: https://support.google.com/maps/answer/14169818).
Google publishes no schema for it. The field names are those that the public parsers of real exports read (for
example the `semanticSegments` / `rawSignals` / `userLocationProfile` layout described in Google's Maps help forum
threads on the 2024 export and in open-source Timeline viewers); they were not checked against a real export here,
because none is on this machine.

- `semanticSegments[]`: `startTime`, `endTime` (ISO with their offset), and one of
  - `visit.topCandidate { placeId, semanticType, probability, placeLocation.latLng }`: a stay (two here, and one with
    no point, which is left out);
  - `activity { start.latLng, end.latLng, distanceMeters, topCandidate.type }`: a move (a train);
  - `timelinePath[] { point, time }`: the points along the way (two, and one that is not a point, left out).
- `rawSignals[]`: a `position { LatLng, accuracyMeters, altitudeMeters, source, timestamp }` (one, and one with no
  time, left out), a `wifiScan` and an `activityRecord` (neither says where the phone was; both are left out).
- `userLocationProfile`: frequent places and a persona; they have no time, so they are no event.

A point is a string, `"48.8583701°, 2.2944813°"`.
