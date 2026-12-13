export interface PinRef { gpio: number; pin: string }
export interface DevBoard { match: RegExp; chip: string; source: string; i2c: { sda: PinRef; scl: PinRef }; qwiic?: { sda: PinRef; scl: PinRef }; spi: { sck: PinRef; miso: PinRef; mosi: PinRef }; uart: { tx: PinRef; rx: PinRef }; gpio: PinRef[] }
export const DEV_BOARDS: DevBoard[];
/** A board's pin table: its catalogue row's own `pinout`, else the list's by its name or MPN; null when none. */
export function pinTableOf(board: { name?: string; mpn?: string | null; pinout?: unknown } | null | undefined): (Partial<DevBoard> & { source: string }) | null;
