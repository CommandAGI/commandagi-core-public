/**
 * Mail domains that hand out throwaway mailboxes: an address there proves no lasting mailbox, so it earns no free
 * credits (docs/billing.md § free credits). Data, not a rule: add a domain on its own line. A subdomain of a listed
 * domain is listed too (`signup-promo.js` isDisposable).
 */
export const DISPOSABLE_DOMAINS = new Set([
    '10minutemail.com', '20minutemail.com', '33mail.com', 'anonaddy.me', 'burnermail.io', 'byom.de', 'deadaddress.com',
    'discard.email', 'dispostable.com', 'dropmail.me', 'emailondeck.com', 'fakeinbox.com', 'fakemail.net', 'getairmail.com',
    'getnada.com', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net',
    'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com', 'inboxbear.com', 'inboxkitten.com', 'incognitomail.org',
    'jetable.org', 'mail.tm', 'mail-temp.com', 'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net',
    'mailnesia.com', 'mailpoof.com', 'mailsac.com', 'mintemail.com', 'mohmal.com', 'moakt.com', 'mytemp.email',
    'nada.email', 'sharklasers.com', 'spam4.me', 'spambox.us', 'spamgourmet.com', 'temp-mail.io', 'temp-mail.org',
    'tempail.com', 'tempinbox.com', 'tempmail.dev', 'tempmail.net', 'tempmailo.com', 'tempr.email', 'throwawaymail.com',
    'tmail.ws', 'tmpmail.net', 'tmpmail.org', 'trashmail.com', 'trashmail.de', 'trashmail.net', 'yopmail.com', 'yopmail.fr',
    'yopmail.net', 'emailfake.com', 'fexbox.org', 'grr.la', 'pokemail.net', 'spamdecoy.net', 'mvrht.net', 'mailto.plus',
    'rover.info', 'cs.email', 'tmails.net', 'linshiyouxiang.net', '1secmail.com', '1secmail.net', '1secmail.org',
    'wegwerfmail.de', 'wegwerfemail.de', 'einrot.com', 'kurzepost.de', 'objectmail.com', 'proxymail.eu', 'trbvm.com',
]);
