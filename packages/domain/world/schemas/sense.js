/**
 * What a device senses about the world (docs/records.md § 2 and § 3.3): a camera's detections, its calibration and
 * pose, a range, and a position made from them. Pure data. A channel's `format` may name one of these classes; then its
 * records are held to it (docs/devices.md). Positions are metres in the record's `frame`; angles radians.
 */
export default {
    'vision.detection': {
        describe: 'An object a detector found in one camera frame, at a pixel',
        subject: 'the camera (unit:<world>/<unit>)',
        at: 'the frame\'s capture time',
        key: '<camera>:<frame>:<label>:<index>',
        fields: {
            px: { type: 'number[]', unit: '{px}', semantic: 'position', u: 'none-given', describe: '[u, v]: the pixel of the object\'s point (column, row), from the top left' },
            label: { type: 'string', u: 'exact', semantic: 'text', describe: 'what the detector says it is' },
            score: { type: 'number?', unit: '1', semantic: 'ratio', u: 'exact', describe: 'the detector\'s score' },
            frame: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the frame id' },
        },
        quality: { clock: true },
    },
    'sense.camera-intrinsics': {
        describe: 'A camera\'s calibration: focal lengths, principal point and the lens\'s distortion (Brown–Conrady: k1, k2, k3? radial; p1?, p2? tangential)',
        subject: 'the camera',
        at: 'when the calibration was made',
        key: '<camera>:intrinsics:<at>',
        fields: {
            fx: { type: 'number', unit: '{px}', semantic: 'quantity', u: 'none-given' },
            fy: { type: 'number', unit: '{px}', semantic: 'quantity', u: 'none-given' },
            cx: { type: 'number', unit: '{px}', semantic: 'position', u: 'none-given' },
            cy: { type: 'number', unit: '{px}', semantic: 'position', u: 'none-given' },
            k1: { type: 'number', unit: '1', semantic: 'ratio', u: 'none-given' },
            k2: { type: 'number', unit: '1', semantic: 'ratio', u: 'none-given' },
            k3: { type: 'number?', unit: '1', semantic: 'ratio', u: 'none-given' },
            p1: { type: 'number?', unit: '1', semantic: 'ratio', u: 'none-given' },
            p2: { type: 'number?', unit: '1', semantic: 'ratio', u: 'none-given' },
            width: { type: 'integer?', unit: '{px}', semantic: 'count', u: 'exact' },
            height: { type: 'integer?', unit: '{px}', semantic: 'count', u: 'exact' },
        },
    },
    'sense.pose': {
        describe: 'Where a thing is and how it is turned: a position and a unit quaternion [w, x, y, z] in a frame',
        subject: 'the thing (a camera, a tool, a unit)',
        at: 'the time of the pose',
        key: '<thing>:pose:<at>',
        fields: {
            position: { type: 'number[]', unit: 'm', semantic: 'position', u: 'none-given', describe: '[x, y, z]' },
            orientation: { type: 'number[]', unit: '1', semantic: 'angle', u: 'none-given', describe: '[w, x, y, z]: the rotation from the thing\'s frame to `frame`; its u is a small rotation { sd } in rad about each axis' },
            frame: { type: 'string', u: 'exact', semantic: 'id', describe: 'the frame the pose is in (world, base …)' },
        },
        quality: { clock: true },
    },
    'sense.range': {
        describe: 'A distance measured along a camera\'s ray (a depth sensor, a laser rangefinder)',
        subject: 'the sensor',
        at: 'the time of the measurement',
        key: '<sensor>:range:<at>',
        fields: {
            distance: { type: 'number', unit: 'm', semantic: 'position', u: 'none-given', describe: 'from the camera\'s centre to the object, along the ray' },
        },
        quality: { clock: true },
    },
    'sense.position': {
        describe: 'A point in a frame: where a detected thing is',
        subject: 'the thing (the detection\'s label and camera)',
        at: 'the detection\'s time',
        key: 'project:<at>:<hash of the input keys>',
        fields: {
            x: { type: 'number', unit: 'm', semantic: 'position', u: 'none-given' },
            y: { type: 'number', unit: 'm', semantic: 'position', u: 'none-given' },
            z: { type: 'number', unit: 'm', semantic: 'position', u: 'none-given' },
            frame: { type: 'string', u: 'exact', semantic: 'id', describe: 'the pose\'s frame' },
            label: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the detection\'s label' },
        },
    },
};
