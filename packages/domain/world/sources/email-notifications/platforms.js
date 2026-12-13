/**
 * Each platform's notification mail patterns (../email-notifications.js): its sender domains, how its mails name an
 * order, a listing and a conversation, its new-message mail, and the subjects of its order mails. Written by hand to
 * the platforms' notification forms, not from captured mail (fixtures/email-notifications/README.md): unverified-live.
 *
 *   domains        sender domains; a subdomain matches (notice.aliexpress.com is aliexpress.com)
 *   order, listing a pattern whose first group is the platform's order number or listing id, in the subject or body
 *   url            the first link to the conversation or order in the mail
 *   conversation   the conversation id in that link
 *   message        the new-message mail: `subject` (group `who`: the sender's name), `whoText` (the name in the body
 *                  when the subject has none), `who` (the name when the mail gives none: a store's service desk),
 *                  `text` (the message or its preview), `id` (a message id the mail prints), `whole` (the mail holds
 *                  the whole message), `bySender` (the sender is a relay address, one per conversation: Craigslist),
 *                  `case` (the conversation's id in the subject: a support case)
 *   offers, kinds  [subject pattern, class, kind] for offers and for order mails, the first that matches (what
 *                  happened to an order before the order itself: a shipped mail names its order too)
 */
const C = 'commerce.commitment', F = 'commerce.fulfillment';
const fulfillment = [
    [/\b(has been|was|is) delivered\b|^Delivered:/i, F, 'delivery'],
    [/\b(has |have )?(been )?shipped\b|\bon (its|the) way\b|^Shipped:/i, F, 'shipment'],
    [/\bdispute\b/i, F, 'dispute'],
    [/\breturn\b/i, F, 'return'],
    [/\brefund/i, F, 'refund'],
    [/\bcancel/i, F, 'cancellation'],
];
/** German (Kleinanzeigen), Spanish (Wallapop) and Chinese (1688) subjects of the same events. */
const fulfillmentDe = [
    [/zugestellt/i, F, 'delivery'], [/versendet|verschickt|unterwegs/i, F, 'shipment'], [/Rückgabe|Rücksendung/i, F, 'return'],
    [/Erstattung|erstattet/i, F, 'refund'], [/storniert|Stornierung/i, F, 'cancellation'], [/gekauft|Kauf bestätigt|Bestellung bestätigt|bezahlt/i, C, 'order'],
];
const fulfillmentEs = [
    [/entregad/i, F, 'delivery'], [/(?<!te ha )enviado|en camino/i, F, 'shipment'], [/devoluci[oó]n/i, F, 'return'],
    [/reembols/i, F, 'refund'], [/cancelad/i, F, 'cancellation'], [/compra confirmada|has comprado|pedido confirmado/i, C, 'order'],
];
const fulfillmentZh = [
    [/已签收|已送达/, F, 'delivery'], [/已发货/, F, 'shipment'], [/退货/, F, 'return'], [/退款/, F, 'refund'], [/取消/, F, 'cancellation'],
    [/下单成功|已付款|付款成功/, C, 'order'],
];
/** An order mail in English: placed, confirmed, paid. */
const placed = [/\border\b.*\b(confirmed|placed|received|paid)\b|order confirmation|you (made|completed) a purchase|purchase confirm|thanks for your (order|purchase)/i, C, 'order'];

/** A platform of the second group: what it does not say is absent (no order, no listing, no link). */
const platform = (id, name, domains, rest) => ({ id, name, domains, order: null, listing: null, url: null, conversation: null, item: null, amount: null, kinds: [], ...rest });

export const PLATFORMS = [
    {
        id: 'aliexpress',
        name: 'AliExpress',
        domains: ['aliexpress.com'],
        order: /Order (?:ID|No\.?|number)?\s*[:#]?\s*(\d{12,20})/i,
        listing: null,
        url: /(https:\/\/www\.aliexpress\.com\/p\/message\/[^\s"<>]+|https:\/\/www\.aliexpress\.com\/p\/order\/[^\s"<>]+)/,
        conversation: /channelId=([\w-]+)/,
        item: /Item:\s*([^\n]+)/i,
        amount: /Total:\s*([^\n]+)/i,
        message: { subject: /^You have a new message from (?<who>.+)$/i, text: /Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/i },
        kinds: [...fulfillment, [/order .*(is )?confirmed|order (has been )?placed|payment (was )?successful/i, C, 'order']],
    },
    {
        id: 'alibaba',
        name: 'Alibaba.com',
        domains: ['alibaba.com'],
        order: /(?:Trade Assurance )?order (?:No\.?|number|#)?\s*[:#]?\s*(\d{12,20})/i,
        listing: null,
        url: /(https:\/\/message\.alibaba\.com\/[^\s"<>]+)/,
        conversation: /[?&]conversationId=([\w-]+)/,
        item: /Product:\s*([^\n]+)/i,
        amount: /(?:Amount|Total):\s*([^\n]+)/i,
        message: { subject: /^You have (?:received )?a new message from (?<who>.+)$/i, text: /Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/i },
        kinds: [...fulfillment, [/order .*(confirmed|created)|payment (received|successful)/i, C, 'order']],
    },
    {
        id: 'ebay',
        name: 'eBay',
        domains: ['ebay.com'],
        order: /Order (?:number|no\.?)\s*[:#]?\s*(\d{2}-\d{5}-\d{5})/i,
        listing: /(?:#|Item (?:number|ID)\s*[:#]?\s*)(\d{12})\b/i,
        url: /(https:\/\/www\.ebay\.com\/(?:mesg|cnt)\/[^\s"<>]+)/,
        conversation: /[?&](?:conversationId|threadId)=([\w-]+)/,
        item: /(?:about|Item):\s*([^\n#]+?)(?:\s+#\d{12})?\s*$/im,
        amount: /(?:Offer|Counteroffer|Price|Total)[^:\n]*:\s*([^\n]+)/i,
        message: {
            subject: /^(?:New message: )?(?<who>[\w.-]+) sent (?:you )?a message about .+$/i,
            text: /^Message from [^:\n]+:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im,
            id: /[?&]messageId=(\d+)/,
            from: /^Message from ([\w.-]+):/im,
            whole: true,
        },
        offers: [[/\bcounteroffer\b/i, 'commerce.counteroffer', 'counteroffer'], [/\b(made you an offer|received an offer|new offer)\b/i, 'commerce.offer', 'offer']],
        kinds: [...fulfillment, [/order confirmed|you('ve| have) (bought|purchased)|your order is confirmed/i, C, 'order']],
    },
    {
        id: 'amazon',
        name: 'Amazon',
        domains: ['marketplace.amazon.com', 'amazon.com'],
        order: /Order\s*(?:#|ID|number)?\s*[:#]?\s*(\d{3}-\d{7}-\d{7})/i,
        listing: /ASIN:\s*([A-Z0-9]{10})/,
        url: /(https:\/\/www\.amazon\.com\/(?:gp\/help\/contact|messaging|gp\/your-account\/order-details|progress-tracker)[^\s"<>]*)/,
        conversation: null,
        item: /Item:\s*([^\n]+)/i,
        amount: /Order Total:\s*([^\n]+)/i,
        message: {
            subject: /^(?:Message from seller|Inquiry from Amazon customer|Message from Amazon customer) (?<who>.+?)(?: \(Order: [\d-]+\))?$/i,
            text: /-+ ?Message:? ?-+\s*\n([\s\S]+?)\n-+ ?End message ?-+/i,
            whole: true,
        },
        kinds: [...fulfillment, [/^Your Amazon\.com order|^Ordered:/i, C, 'order']],
    },
    {
        id: 'etsy',
        name: 'Etsy',
        domains: ['etsy.com'],
        order: /(?:Order|receipt|Purchase from [^(]+)\s*\(?#?\s*(\d{10})\)?/i,
        listing: /listing\/(\d{8,12})/,
        url: /(https:\/\/www\.etsy\.com\/(?:messages|your\/purchases)\/[^\s"<>]+)/,
        conversation: /\/messages\/(\d+)/,
        item: /Item:\s*([^\n]+)/i,
        amount: /Order total:\s*([^\n]+)/i,
        message: { subject: /^(?:Etsy Conversation with|New message from) (?<who>[^:]+?)(?::.*)?$/i, text: /^(?:\S.*) wrote:\s*\n([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        kinds: [...fulfillment, [/^Your Etsy Purchase from/i, C, 'order']],
    },
    {
        id: 'facebook-marketplace',
        name: 'Facebook Marketplace',
        domains: ['facebookmail.com'],
        order: null,
        listing: /marketplace\/item\/(\d+)/,
        url: /(https:\/\/www\.facebook\.com\/marketplace\/t\/\d+\/?)/,
        conversation: /marketplace\/t\/(\d+)/,
        item: /about (?:your listing )?"?([^"\n]+)"?$/im,
        amount: null,
        message: { subject: /^(?<who>.+?) sent you a message about .+$/i, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
        kinds: [],
    },
    {
        id: 'lcsc',
        name: 'LCSC',
        domains: ['lcsc.com'],
        order: /\b(WM\d{10,14})\b/,
        listing: null,
        url: /(https:\/\/www\.lcsc\.com\/(?:order|ticket)\/[^\s"<>]+)/,
        conversation: /ticket\/(\d+)/,
        item: null,
        amount: /(?:Order Total|Total):\s*([^\n]+)/i,
        message: { subject: /^(?:New reply to your ticket|Reply to your ticket) #\d+(?: from (?<who>.+))?$/i, text: /Reply:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/i, whole: true },
        kinds: [...fulfillment, [/order (confirmation|confirmed|received)|payment (received|confirmed)/i, C, 'order']],
    },
    {
        id: 'jlcpcb',
        name: 'JLCPCB',
        domains: ['jlcpcb.com'],
        order: /\b([WY]\d{12,16})\b/,
        listing: null,
        url: /(https:\/\/(?:cart\.)?jlcpcb\.com\/(?:user-center|order|message)[^\s"<>]*)/,
        conversation: /[?&]orderNo=([WY]\d+)/,
        item: null,
        amount: /(?:Order Total|Total|Amount):\s*([^\n]+)/i,
        message: { subject: /^(?:You have a new message from (?<who>JLCPCB[^\n]*)|.*\b(?:engineer|audit) (?:question|issue|confirmation)\b.*)$/i, text: /Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/i, whole: true },
        kinds: [...fulfillment, [/\border\b.*\b(confirmed|placed|paid)\b|payment (received|successful)/i, C, 'order']],
    },
    platform('craigslist', 'Craigslist', ['craigslist.org'], {
        // A reply to a post comes from a relay address (one per conversation); Craigslist's terms allow reading it
        // with an email client. Its other mails (post, edit, delete notices) are no conversation.
        listing: /\/(\d{10})\.html/,
        url: /(https:\/\/[a-z]+\.craigslist\.org\/[^\s"<>]+\.html)/,
        message: { subject: /^Re: .+$/i, whoText: /^From:\s*([^\n<]+?)\s*(?:<|$)/im, text: /^(?!From:)([^\n]+(?:\n(?!\n)[^\n]+)*)/m, whole: true, bySender: true },
    }),
    platform('mercari', 'Mercari', ['mercari.com'], {
        listing: /\b(m\d{11})\b/,
        url: /(https:\/\/www\.mercari\.com\/(?:transaction|us\/item|messages)\/[^\s"<>]+)/,
        conversation: /\/messages\/([\w-]+)/,
        amount: /(?:Price|Total):\s*([^\n]+)/i,
        message: { subject: /^(?<who>.+?) sent you a message(?: about .+)?$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        offers: [[/\bmade (you )?an offer\b/i, 'commerce.offer', 'offer']],
        kinds: [...fulfillment, placed],
    }),
    platform('poshmark', 'Poshmark', ['poshmark.com'], {
        listing: /listing\/[\w-]+-([0-9a-f]{24})/,
        url: /(https:\/\/poshmark\.com\/(?:listing|offers|order)\/[^\s"<>]+)/,
        amount: /(?:Offer|Total|Price):\s*([^\n]+)/i,
        message: { subject: /^@?(?<who>[\w.-]+) commented on (?:your listing )?.+$/i, text: /^Comment:\s*\n?([^\n]+)/im },
        offers: [[/\bcounter ?offer\b/i, 'commerce.counteroffer', 'counteroffer'], [/\b(sent you an offer|new offer)\b/i, 'commerce.offer', 'offer']],
        kinds: [...fulfillment, placed],
    }),
    platform('reverb', 'Reverb', ['reverb.com'], {
        order: /order #?\s*(\d{7,10})/i,
        url: /(https:\/\/reverb\.com\/my\/(?:messages|orders)\/[^\s"<>]+)/,
        conversation: /\/messages\/(\d+)/,
        amount: /(?:Offer|Counter offer|Total):\s*([^\n]+)/i,
        message: { subject: /^New message from (?<who>.+?)(?: about .+)?$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im, whole: true },
        offers: [[/\bcounter ?offer\b/i, 'commerce.counteroffer', 'counteroffer'], [/\breceived an offer\b/i, 'commerce.offer', 'offer']],
        kinds: [...fulfillment, placed],
    }),
    platform('digikey', 'DigiKey', ['digikey.com'], {
        order: /Sales Order\s*#?\s*(\d{7,10})/i,
        url: /(https:\/\/www\.digikey\.com\/(?:MyDigiKey|en\/resources\/customer-service)[^\s"<>]*)/,
        amount: /(?:Order Total|Total):\s*([^\n]+)/i,
        message: { subject: /^(?:Re: )?Digi-?Key (?:Case|Inquiry) #?\d+.*$/i, case: /(?:Case|Inquiry) #?(\d+)/i, who: 'DigiKey', text: /^Response:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im, whole: true },
        kinds: [...fulfillment, [/order (acknowledgement|confirmation)/i, C, 'order']],
    }),
    platform('mouser', 'Mouser', ['mouser.com'], {
        order: /(?:Web Order|Sales Order)\s*#?\s*(\d{7,10})/i,
        amount: /(?:Order Total|Total):\s*([^\n]+)/i,
        message: { subject: /^Mouser Electronics Customer Service - Case \d+$/i, case: /Case (\d+)/i, who: 'Mouser', text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im, whole: true },
        kinds: [[/shipment notification/i, F, 'shipment'], ...fulfillment, placed],
    }),
    platform('tindie', 'Tindie', ['tindie.com'], {
        order: /Order #?\s*(\d{5,9})/i,
        url: /(https:\/\/www\.tindie\.com\/(?:messages|orders)\/[^\s"<>]+)/,
        conversation: /\/messages\/(\d+)/,
        amount: /(?:Total):\s*([^\n]+)/i,
        message: { subject: /^New message from (?<who>.+)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im, whole: true },
        kinds: [...fulfillment, [/^Order #?\d+ from /i, C, 'order']],
    }),
    platform('kleinanzeigen', 'Kleinanzeigen', ['kleinanzeigen.de'], {
        listing: /Anzeige(?:n-ID|nnummer)?:?\s*(\d{9,11})/i,
        url: /(https:\/\/www\.kleinanzeigen\.de\/m-nachrichten\.html[^\s"<>]*)/,
        conversation: /[?&]conversationId=([\w-]+)/,
        message: { subject: /^(?:Nutzer-Anfrage zu deiner Anzeige|Neue Nachricht von (?<who>[^"]+?)(?: zu)?)(?: ".+")?$/i, whoText: /^Nachricht von ([^:\n]+):/im, text: /^Nachricht von [^:\n]+:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        kinds: fulfillmentDe,
    }),
    platform('vinted', 'Vinted', ['vinted.com', 'vinted.de', 'vinted.fr', 'vinted.co.uk', 'vinted.es', 'vinted.it', 'vinted.nl', 'vinted.pl'], {
        order: /Order (?:ID|no\.?)\s*[:#]?\s*(\d{8,12})/i,
        url: /(https:\/\/www\.vinted\.[a-z.]+\/inbox\/[^\s"<>]+)/,
        conversation: /\/inbox\/(\d+)/,
        amount: /(?:Total|Price):\s*([^\n]+)/i,
        message: { subject: /^(?:New message from (?<who>.+)|You have a new message)$/i, whoText: /^([^:\n]+) wrote:/im, text: /wrote:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/i },
        kinds: [...fulfillment, placed],
    }),
    platform('temu', 'Temu', ['temu.com'], {
        order: /\b(PO-\d{3}-\d{8,20})\b/,
        url: /(https:\/\/www\.temu\.com\/(?:bgt_order_detail|chat)[^\s"<>]*)/,
        amount: /(?:Order total|Total):\s*([^\n]+)/i,
        message: { subject: /^You have a new message from (?<who>Temu[^\n]*)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        kinds: [...fulfillment, placed],
    }),
    platform('offerup', 'OfferUp', ['offerup.com'], {
        listing: /item\/detail\/(\d+)/,
        url: /(https:\/\/offerup\.com\/(?:inbox|item\/detail)\/[^\s"<>]+)/,
        conversation: /\/inbox\/([\w-]+)/,
        message: { subject: /^(?<who>.+?) sent you a message(?: about .+)?$/i, text: /^[^:\n]+:\s*"([^"\n]+)"\s*$/m },
        offers: [[/\bmade (you )?an offer\b/i, 'commerce.offer', 'offer']],
        amount: /Offer:\s*([^\n]+)/i,
    }),
    platform('nextdoor', 'Nextdoor', ['nextdoor.com'], {
        url: /(https:\/\/nextdoor\.com\/(?:inbox|for_sale_and_free)\/[^\s"<>]+)/,
        conversation: /\/inbox\/([\w-]+)/,
        message: { subject: /^(?<who>.+?) sent you a (?:private )?message$/i, text: /^[^:\n]+:\s*"([^"\n]+)"\s*$/m },
    }),
    platform('instagram', 'Instagram', ['mail.instagram.com', 'instagram.com'], {
        url: /(https:\/\/www\.instagram\.com\/direct\/t\/\d+\/?)/,
        conversation: /\/direct\/t\/(\d+)/,
        message: { subject: /^(?<who>.+?)(?: \(@[\w.]+\))? sent you a message$/i, whoText: /\(@([\w.]+)\)/, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
    }),
    platform('messenger', 'Messenger', ['facebookmail.com'], {
        // Messenger and Marketplace mail from one domain: a Marketplace message says what it is "about", Messenger's does not.
        url: /(https:\/\/www\.(?:facebook|messenger)\.com\/messages\/t\/\d+\/?)/,
        conversation: /\/messages\/t\/(\d+)/,
        message: { subject: /^(?<who>.+?) sent you a message$/i, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
    }),
    platform('x', 'X', ['x.com', 'twitter.com'], {
        url: /(https:\/\/(?:x|twitter)\.com\/messages\/[\w-]+)/,
        conversation: /\/messages\/([\w-]+)/,
        message: { subject: /^(?<who>.+?) sent you a Direct Message\.?$/i, whoText: /@(\w{1,15})\b/, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
    }),
    platform('tiktok-shop', 'TikTok Shop', ['tiktok.com'], {
        order: /Order (?:ID|number)\s*[:#]?\s*(\d{15,20})/i,
        url: /(https:\/\/(?:www|shop)\.tiktok\.com\/[^\s"<>]+)/,
        conversation: /[?&]order=(\d+)/,
        amount: /(?:Total|Order total):\s*([^\n]+)/i,
        message: { subject: /^You have a new message from (?<who>.+)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        kinds: [...fulfillment, placed],
    }),
    platform('made-in-china', 'Made-in-China.com', ['made-in-china.com'], {
        url: /(https:\/\/(?:membercenter|www)\.made-in-china\.com\/[^\s"<>]*(?:inquiry|message)[^\s"<>]*)/,
        conversation: /[?&](?:inquiryId|msgId)=([\w-]+)/,
        message: { subject: /^You have (?:received )?a new (?:inquiry reply|message) from (?<who>.+)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
    }),
    platform('dhgate', 'DHgate', ['dhgate.com'], {
        order: /Order (?:No\.?|number)\s*[:#]?\s*(\d{8,12})/i,
        url: /(https:\/\/(?:www|message)\.dhgate\.com\/[^\s"<>]+)/,
        conversation: /[?&]msgid=([\w-]+)/i,
        amount: /(?:Total|Amount):\s*([^\n]+)/i,
        message: { subject: /^You have a new message from (?:seller )?(?<who>.+)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
        kinds: [...fulfillment, placed],
    }),
    platform('global-sources', 'Global Sources', ['globalsources.com'], {
        url: /(https:\/\/[a-z]+\.globalsources\.com\/[^\s"<>]*(?:inquiry|message)[^\s"<>]*)/,
        conversation: /[?&]inquiryId=([\w-]+)/,
        message: { subject: /^(?<who>.+?) (?:replied to|has replied to) your inquiry$/i, text: /^Reply:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
    }),
    platform('indiamart', 'IndiaMART', ['indiamart.com'], {
        url: /(https:\/\/(?:my|seller)\.indiamart\.com\/[^\s"<>]+)/,
        conversation: /[?&](?:enqid|queryid)=(\d+)/i,
        item: /Enquiry for:?\s*([^\n]+)/i,
        message: { subject: /^(?:Buyer )?Enquiry(?: for .+| from (?<who>.+))?$/i, whoText: /^From:\s*([^\n]+)/im, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
    }),
    platform('thomasnet', 'Thomasnet', ['thomasnet.com'], {
        url: /(https:\/\/www\.thomasnet\.com\/[^\s"<>]*(?:rfq|messages)[^\s"<>]*)/,
        conversation: /[?&](?:rfqId|threadId)=([\w-]+)/,
        message: { subject: /^(?:(?<who>.+?) (?:responded to your RFQ|sent you a message)|New message from .+)$/i, text: /^Message:\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/im },
    }),
    platform('1688', '1688', ['1688.com'], {
        order: /订单号[:：]?\s*(\d{12,20})/,
        url: /(https:\/\/(?:trade|message|work)\.1688\.com\/[^\s"<>]+)/,
        conversation: /[?&]cid=([\w-]+)/,
        amount: /(?:实付款|金额)[:：]\s*([^\n]+)/,
        message: { subject: /^您有一条来自(?<who>.+?)的新消息$/, text: /^消息[:：]\s*\n?([^\n]+(?:\n(?!\n)[^\n]+)*)/m },
        kinds: fulfillmentZh,
    }),
    platform('wallapop', 'Wallapop', ['wallapop.com'], {
        listing: /\/item\/[\w-]+-(\d{6,12})\b/,
        url: /(https:\/\/es\.wallapop\.com\/(?:app\/chat|item)[^\s"<>]*)/,
        conversation: /[?&]conversationId=([\w-]+)/,
        message: { subject: /^(?:(?<who>.+?) te ha enviado un mensaje|Tienes un mensaje nuevo)$/i, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
        kinds: fulfillmentEs,
    }),
    platform('carousell', 'Carousell', ['carousell.com'], {
        url: /(https:\/\/www\.carousell\.[a-z.]+\/inbox\/[^\s"<>]+)/,
        conversation: /\/inbox\/(\d+)/,
        amount: /Offer:\s*([^\n]+)/i,
        message: { subject: /^(?:New chat from (?<who>.+)|You have a new chat)$/i, text: /^[^:\n]+:\s*"?([^"\n]+)"?\s*$/m },
        offers: [[/\bmade an offer\b/i, 'commerce.offer', 'offer']],
    }),
];
