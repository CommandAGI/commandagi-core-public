/**
 * THE DEV BOARDS WE CAN WIRE (the modular engineering job's wiring step, packages/runtime/local-host/wiring.mjs, and
 * the maker API's choice of a design's dev board, deployments/platform/cloudflare/api-worker/src/data/maker-process.ts
 * `selectBlocks`): one list, so the API never chooses a board the wiring has no pin table for (production,
 * 2026-11-13: an ItsyBitsy RP2040 chosen, and the wiring step answered "we have no pin table for ItsyBitsy RP2040 yet").
 * Pure: no I/O.
 */
/**
 * The dev boards' pin tables, read from each maker's pinout page (the row names it). `i2c` is the bus the board's
 * connector carries (`qwiic`: the STEMMA QT/Qwiic socket's own bus where the board has one), `spi` and `uart` the
 * default pins, `gpio` the free pins in the order this step uses them (no strapping pin, no pin wired inside the
 * module). A catalogue row may carry its own `pinout` of this shape, which wins.
 */
export const DEV_BOARDS = [
    {
        match: /xiao[\s_-]*esp32[\s_-]*s3/i, chip: 'ESP32-S3', source: 'wiki.seeedstudio.com/xiao_esp32s3_getting_started § pin map',
        i2c: { sda: { gpio: 5, pin: 'D4' }, scl: { gpio: 6, pin: 'D5' } },
        spi: { sck: { gpio: 7, pin: 'D8' }, miso: { gpio: 8, pin: 'D9' }, mosi: { gpio: 9, pin: 'D10' } },
        uart: { tx: { gpio: 43, pin: 'D6' }, rx: { gpio: 44, pin: 'D7' } },
        gpio: [{ gpio: 1, pin: 'D0' }, { gpio: 2, pin: 'D1' }, { gpio: 3, pin: 'D2' }, { gpio: 4, pin: 'D3' }],
    },
    {
        match: /qt[\s_-]*py[\s_-]*esp32[\s_-]*s3/i, chip: 'ESP32-S3', source: 'learn.adafruit.com/adafruit-qt-py-esp32-s3 § pinouts',
        i2c: { sda: { gpio: 7, pin: 'SDA' }, scl: { gpio: 6, pin: 'SCL' } },
        qwiic: { sda: { gpio: 41, pin: 'SDA1' }, scl: { gpio: 40, pin: 'SCL1' } },
        spi: { sck: { gpio: 36, pin: 'SCK' }, miso: { gpio: 37, pin: 'MI' }, mosi: { gpio: 35, pin: 'MO' } },
        uart: { tx: { gpio: 5, pin: 'TX' }, rx: { gpio: 16, pin: 'RX' } },
        gpio: [{ gpio: 18, pin: 'A0' }, { gpio: 17, pin: 'A1' }, { gpio: 9, pin: 'A2' }, { gpio: 8, pin: 'A3' }],
    },
    {
        match: /esp32[\s_-]*s3[\s_-]*devkitc/i, chip: 'ESP32-S3', source: 'docs.espressif.com ESP32-S3-DevKitC-1 user guide § header blocks (GPIO35–37 left out: octal PSRAM on the N8R8 module)',
        i2c: { sda: { gpio: 8, pin: 'GPIO8' }, scl: { gpio: 9, pin: 'GPIO9' } },
        spi: { sck: { gpio: 12, pin: 'GPIO12' }, miso: { gpio: 13, pin: 'GPIO13' }, mosi: { gpio: 11, pin: 'GPIO11' } },
        uart: { tx: { gpio: 17, pin: 'GPIO17' }, rx: { gpio: 18, pin: 'GPIO18' } },
        gpio: [1, 2, 4, 5, 6, 7, 10, 14, 15, 16, 21, 38, 39, 40, 41, 42, 47, 48].map(g => ({ gpio: g, pin: `GPIO${g}` })),
    },
];
export function pinTableOf(board) {
    if (board?.pinout?.chip && Array.isArray(board.pinout.gpio))
        return { ...board.pinout, source: board.pinout.source ?? `catalogue ${board.id}` };
    return DEV_BOARDS.find(b => b.match.test(`${board?.name ?? ''} ${board?.mpn ?? ''}`)) ?? null;
}

