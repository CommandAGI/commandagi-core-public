/** Alibaba.com's open platform, one protocol (docs/alibaba.md): types for alibaba.js. */
export type OperationKind = 'read' | 'write' | 'sensitive';
export interface AlibabaRequest { method: 'POST'; path: string; form: Record<string, string> }
export interface AlibabaAnswer { status: number; headers?: Record<string, string>; body: unknown }
export interface AppFields { APP_KEY?: string; APP_SECRET?: string; [field: string]: unknown }
export interface Money { amount: number; currency: string }

export declare const GATEWAY: 'https://openapi-api.alibaba.com';
export declare const REST: '/rest';
export declare const AUTHORIZE_URL: 'https://openapi-auth.alibaba.com/oauth/authorize';
export declare const SERVICE: 'alibaba';
export declare const APP_FIELDS: readonly ['APP_KEY', 'APP_SECRET'];
export declare const OPERATIONS: Readonly<Record<string, { kind: OperationKind; what: string }>>;
export declare function operationKind(path: unknown): OperationKind;
export declare function normalPath(path: unknown): string;
export declare function paramText(v: unknown): string;
export declare function stringToSign(path: string, params: Record<string, unknown>): string;
export declare function sign(path: string, params: Record<string, unknown>, secret: string | undefined): Promise<string>;
export declare function signedForm(
  path: string,
  params: Record<string, unknown> | null | undefined,
  opts: { appKey: string | undefined; appSecret: string | undefined; accessToken?: string | null; now: () => number },
): Promise<AlibabaRequest>;
export declare function pushSignature(appKey: string, rawBody: string, appSecret: string): Promise<string>;
export declare class AlibabaRefused extends Error {
  constructor(message: string, o: { status: number; kind: string; code?: string | null; requestId?: string | null; body?: unknown });
  status: number;
  kind: 'system' | 'isv' | 'isp' | 'http' | 'rate';
  code: string | null;
  requestId: string | null;
  body: unknown;
}
export declare function answerBody(answer: AlibabaAnswer, what?: string): any;
export declare function call(
  send: (req: AlibabaRequest) => Promise<AlibabaAnswer>,
  path: string,
  params: Record<string, unknown> | null | undefined,
  opts: { app: AppFields | null | undefined; accessToken?: string | null; now: () => number },
): Promise<any>;
export interface LadderBand { min: number | null; max: number | null; price: number | null; currency: string | null }
export interface Sku { skuId: string; status: string | null; unit: string | null; image: string | null; ladder: LadderBand[]; options: Record<string, string> }
export interface Product {
  productId: string | null; title: string | null; url: string | null; description: string | null; category: string | null;
  images: string[]; currency: string | null; moq: number | null; online: boolean | null; status: string | null;
  inquiry: boolean | null; countryRisk: boolean | null; company: string | null; seller: string | null; skus: Sku[];
}
export declare function productOf(body: unknown): Product;
export declare function inventoryOf(body: unknown): Map<string, { count: number; unit: string | null; from: string | null }>;
export declare function productIdsOf(body: unknown): { ids: string[]; total: number | null };
export declare function ladderPrice(
  ladder: ReadonlyArray<LadderBand> | null | undefined,
  qty: number,
): { price: number | null; currency: string | null } | null;
export declare function freightOf(body: unknown): Array<{
  vendorCode: string | null; vendorName: string | null; type: string | null; tradeTerm: string | null;
  fee: Money | null; days: [number, number] | null; from: string | null; to: string | null;
}>;
export declare const TRADE_STATUS: Readonly<Record<string, { state: string | null; payment: string | null }>>;
export declare const PAY_STATUS: Readonly<Record<string, string>>;
export declare const PAYMENT_STATES: readonly string[];
export declare function orderCreated(body: unknown): { tradeId: string; payUrl: string | null };
export interface Order {
  tradeId: string | null; said: string | null; state: string | null; payment: string | null; payStep: string | null;
  total: Money | null; products: Money | null; shipping: Money | null; advance: Money | null; balance: Money | null;
  discount: Money | null; vat: Money | null; duty: Money | null;
  seller: { id: string; name: string | null } | null;
  lines: Array<{ productId: string | null; skuId: string | null; qty: number | null; unit: string | null; unitPrice: Money | null; options: Record<string, string> }>;
  carrier: { code: string; name: string | null } | null;
}
export declare function orderOf(body: unknown): Order;
export declare function payResultOf(body: unknown): { payment: string; said: string | null; payUrl: string | null; reason: string | null };
export declare const EVENT_STATUS: Readonly<Record<string, string>>;
export interface TrackingEvent { at: string | null; status: string; code?: string; description?: string; place?: string }
export declare function packagesOf(body: unknown): Array<{ carrier: string | null; trackingNumber: string | null; url: string | null; said: string | null; status: string; events: TrackingEvent[] }>;
export declare function authorizeUrl(o: { appKey: string; redirectUri: string; state?: string }): string;
export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
  account: string | null;
  accountPlatform: string | null;
  buyerId: string | null;
  userId: string | null;
  havanaId: string | null;
}
export declare function tokensOf(body: unknown, now: () => number): Tokens;
