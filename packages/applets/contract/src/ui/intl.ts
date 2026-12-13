// `next-intl` for the contract editor's components: the kit's translator over this package's messages
// (`messages/en/app.json`, extracted from the web app's `app.contract.*` catalog by scripts/workbench/app-messages.mjs;
// the other locales come from the catalog the workbench publishes).
import { registerMessages } from "@commandagi/appkit-ui/intl";
import en from "../../messages/en/app.json";

registerMessages(en);

export * from "@commandagi/appkit-ui/intl";
