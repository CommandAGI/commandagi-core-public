/** Immutable publisher pins, independent of our destination paths and capture-time receipts. */
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
export function inventoryFingerprintHeader(manifest){return JSON.stringify({source:manifest.source??manifest.publisher});}
export function inventoryFingerprintObject(object){
 // Transport defaults and the conditional headers derived from these pins are execution details. Native
 // discovery omits them; the one-time CLI adds them. They must not trigger another full corpus acquisition.
 const {key:_key,observed_at:_observed,observedAt:_observedAt,captured_at:_captured,release:_release,request_headers:_headers,...pins}=object;
 pins.transport ??= 'https';
 return '\n'+JSON.stringify(stable(pins));
}
