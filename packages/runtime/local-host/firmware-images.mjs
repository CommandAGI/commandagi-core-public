/**
 * The firmware images this host offers its drivers while a rollout is under way (./rollouts.mjs): by SHA-256, the
 * image a rollout checked against its release. A driver fetches one by the digest an update names
 * (`services.images.image(sha256)` → bytes, or null): the simulator (adapters/sim-firmware.js), and a device's driver
 * that serves it to the device. An image is offered by each rollout that holds it and withdrawn when the last one ends.
 */
export function createImageStore() {
    const held = new Map();
    return {
        offer(sha256, bytes, by) {
            const e = held.get(sha256) ?? { bytes, by: new Set() };
            e.by.add(by);
            held.set(sha256, e);
        },
        withdraw(sha256, by) {
            const e = held.get(sha256);
            if (!e)
                return;
            e.by.delete(by);
            if (!e.by.size)
                held.delete(sha256);
        },
        image: sha256 => held.get(sha256)?.bytes ?? null,
    };
}
