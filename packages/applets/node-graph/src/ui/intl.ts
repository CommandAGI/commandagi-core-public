// `next-intl` for the components copied from the web app: the kit's translator over this package's messages
// (`messages/en/app.json`, extracted from the web app's catalog by scripts/workbench/app-messages.mjs). English is
// the only catalog this package ships: every other locale comes from the catalog the workbench publishes
// (`commandagiLocale`), so a `messages/<locale>/app.json` copy here would have no reader and could drift
// (tests/workbench/i18n.test.mjs holds that).
import { registerMessages } from "@commandagi/appkit-ui/intl";
import en from "../../messages/en/app.json";

registerMessages(en);

export * from "@commandagi/appkit-ui/intl";
