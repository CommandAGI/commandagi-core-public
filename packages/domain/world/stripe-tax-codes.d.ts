export type StripeTaxCodeType = "Physical goods" | "Digital products" | "Services";
export interface StripeTaxCode {
  code: string;
  name: string;
  type: StripeTaxCodeType;
}
export const STRIPE_TAX_CODES: readonly StripeTaxCode[];
export function stripeTaxCode(code: string): StripeTaxCode | null;
export function taxCodeTypeOfKind(kind: "physical" | "digital" | "subscription"): StripeTaxCodeType;
