/** The ports the serial chooser offers, and how each is labelled. */
export type SerialPortLike = {
  portId: string;
  portName: string;
  displayName?: string;
  serialNumber?: string;
  vendorId?: string;
};

/**
 * Linux reports every /dev/ttyS* (most are motherboard UARTs with nothing behind them), which buries the one USB
 * adapter in a row of thirty buttons. A port with a USB vendor id is a device someone plugged in; offer those. With
 * none, offer every port. The person still picks: this only removes ports nothing is plugged into.
 */
export function serialChoices<P extends SerialPortLike>(ports: P[]): { port: P; label: string }[] {
  const usb = ports.filter((p) => p.vendorId);
  return (usb.length ? usb : ports).map((p) => ({
    port: p,
    label: [p.displayName && p.displayName !== p.portName ? `${p.displayName} (${p.portName})` : p.portName, p.serialNumber]
      .filter(Boolean)
      .join(" · "),
  }));
}

/** What Electron's device-permission check gives for a serial port: no portId, and the USB ids as numbers where the
 *  chooser gives them as decimal strings. */
export type CheckedSerialDevice = { name?: string; vendor_id?: number; product_id?: number; serial_number?: string };

/**
 * The chooser's port and the permission check's device describe one port in two shapes, so a chosen port is kept by
 * an identity both have: the USB vendor, product and serial number, or the name for a port with no USB ids.
 */
export function chosenPortKey(p: SerialPortLike & { productId?: string }): string {
  return p.vendorId
    ? `usb:${Number(p.vendorId)}:${p.productId ? Number(p.productId) : ""}:${p.serialNumber ?? ""}`
    : `name:${p.displayName || p.portName}`;
}
export function checkedPortKey(d: CheckedSerialDevice): string {
  return d.vendor_id != null ? `usb:${d.vendor_id}:${d.product_id ?? ""}:${d.serial_number ?? ""}` : `name:${d.name ?? ""}`;
}
