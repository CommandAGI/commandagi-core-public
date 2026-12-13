/** The options page: what the extension can and cannot do, in the browser's language, and where Sign in goes. */
import { ambientChrome } from "./chrome-api.js";
import { localizePage } from "./i18n.js";
import { PLATFORM_KEY, platformNamed } from "./sign-in.js";

localizePage(document);

const chrome = ambientChrome();
const select = document.getElementById("platform") as HTMLSelectElement;
void chrome.storage.local.get([PLATFORM_KEY]).then((bag) => {
  select.value = platformNamed(bag[PLATFORM_KEY]);
});
// The next sign-in goes there; a browser already signed in keeps its account until it signs in again.
select.addEventListener("change", () => {
  void chrome.storage.local.set({ [PLATFORM_KEY]: platformNamed(select.value) });
});
