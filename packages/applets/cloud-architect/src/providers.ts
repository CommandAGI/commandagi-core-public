// The cloud-provider connections catalog for the Architect. Some providers connect through the
// platform's Connections flow (OAuth/API-key, so an agent can actually plan/apply against them);
// others we cannot broker directly yet and instead point the user at the exact console page to create
// credentials — a HYPERLINKED direction they follow (per the product spec: "some connections might
// just be hyperlinked directions the user follows"). No secrets live here; this is a static catalog.

import { type CloudProvider } from "./model";

export type ConnectMode =
  | { kind: "connection"; /** the platform Connections provider id to open */ providerId: string }
  | { kind: "link"; /** external console URL for creating credentials */ url: string };

/**
 * One provider's STRUCTURE. Its display label and one-line blurb are not here.
 *
 * They were, until 2026-08-13, and they could not be translated from here: this is a module-scope
 * constant, evaluated before any locale exists. They live in the catalog under
 * `app.cloud.provider.<id>.{label,blurb}` and are looked up by `id` at each render site — the same
 * stable-id shape the viewer registry uses. The label is a brand name and reads identically in all
 * three locales; it still gets a key, because a rendered label the catalog does not know about is one
 * no check can see. The blurbs are ordinary copy and were plain English on the page.
 */
export interface ProviderEntry {
  id: CloudProvider;
  /** Terraform provider source (for docs + the required_providers hint). */
  source: string;
  /** How a user wires it up. */
  connect: ConnectMode;
  /** Terraform registry docs. */
  docs: string;
}

export const PROVIDER_CATALOG: ProviderEntry[] = [
  {
    id: "aws",
    source: "hashicorp/aws",
    connect: { kind: "link", url: "https://console.aws.amazon.com/iam/home#/security_credentials" },
    docs: "https://registry.terraform.io/providers/hashicorp/aws/latest/docs",
  },
  {
    id: "gcp",
    source: "hashicorp/google",
    connect: {
      kind: "link",
      url: "https://console.cloud.google.com/apis/credentials/serviceaccountkey",
    },
    docs: "https://registry.terraform.io/providers/hashicorp/google/latest/docs",
  },
  {
    id: "azure",
    source: "hashicorp/azurerm",
    connect: {
      kind: "link",
      url: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    },
    docs: "https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs",
  },
  {
    id: "cloudflare",
    source: "cloudflare/cloudflare",
    connect: { kind: "link", url: "https://dash.cloudflare.com/profile/api-tokens" },
    docs: "https://registry.terraform.io/providers/cloudflare/cloudflare/latest/docs",
  },
  {
    id: "kubernetes",
    source: "hashicorp/kubernetes",
    connect: {
      kind: "link",
      url: "https://registry.terraform.io/providers/hashicorp/kubernetes/latest/docs",
    },
    docs: "https://registry.terraform.io/providers/hashicorp/kubernetes/latest/docs",
  },
  {
    id: "github",
    source: "integrations/github",
    connect: { kind: "connection", providerId: "github" },
    docs: "https://registry.terraform.io/providers/integrations/github/latest/docs",
  },
  {
    id: "datadog",
    source: "DataDog/datadog",
    connect: { kind: "link", url: "https://app.datadoghq.com/organization-settings/api-keys" },
    docs: "https://registry.terraform.io/providers/DataDog/datadog/latest/docs",
  },
];
