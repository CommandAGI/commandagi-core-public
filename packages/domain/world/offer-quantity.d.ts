import type { OfferLike } from "./logistics.js";

export function orderedQuantity(offer: Pick<OfferLike, "moq" | "orderMultiple">, required: number): number;
export function breakAt(offer: Pick<OfferLike, "priceBreaks">, quantity: number): NonNullable<OfferLike["priceBreaks"]>[number] | null;
export function unitPriceAt(offer: Pick<OfferLike, "priceBreaks">, quantity: number): number | null;
export type QuantityUnit = "each" | "g" | "kg" | "m" | "mm" | "ml";
/** The units a part's quantity may be stated in. */
export const QUANTITY_UNITS: QuantityUnit[];
/** Whether a quantity is a measure (a unit other than each, or a share of one unit), not a count. */
export function measured(qty: number, unit?: string | null): boolean;
/** An amount as a person reads it: 53000 g is { value: 53, unit: "kg" }; a count has a null unit. */
export function amountOf(value: number, unit?: string | null): { value: number; unit: string | null };
/** What one unit of an offer holds, in words: "1 kg", "2 m", "100". */
export function packWords(pack: number, unit?: string | null): string;
