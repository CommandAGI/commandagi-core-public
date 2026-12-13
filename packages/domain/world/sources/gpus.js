/**
 * The GPU catalog of the compute price adapters (docs/sources.md § azure-retail-prices, § vast-ai): which GPU, and how
 * many, an offer holds, by the provider's own name for it. A slug names one GPU model the same way for every provider
 * (`gpu:<slug>`, docs/records.md § 2.3), so the same GPU can be compared across providers. Pure data.
 */

/** Azure VM sizes (armSkuName) with GPUs: the slug and the count, from Azure's size pages. */
export const AZURE_SKUS = Object.freeze({
    Standard_ND96isr_H100_v5: { gpu: 'h100-sxm', count: 8 },
    Standard_NC40ads_H100_v5: { gpu: 'h100-nvl', count: 1 },
    Standard_NC80adis_H100_v5: { gpu: 'h100-nvl', count: 2 },
    Standard_ND96isr_H200_v5: { gpu: 'h200', count: 8 },
    Standard_ND96isr_MI300X_v5: { gpu: 'mi300x', count: 8 },
    Standard_ND96amsr_A100_v4: { gpu: 'a100-80gb', count: 8 },
    Standard_NC24ads_A100_v4: { gpu: 'a100-80gb', count: 1 },
    Standard_NC48ads_A100_v4: { gpu: 'a100-80gb', count: 2 },
    Standard_NC96ads_A100_v4: { gpu: 'a100-80gb', count: 4 },
    Standard_ND96asr_v4: { gpu: 'a100-40gb', count: 8 },
});

/** Vast.ai's `gpu_name` values and their slugs; a name not listed is slugged as written ("RTX 5090" → rtx-5090). */
const VAST_NAMES = { 'H100 SXM': 'h100-sxm', 'H100 NVL': 'h100-nvl', 'H100 PCIE': 'h100-pcie', H200: 'h200', 'H200 NVL': 'h200-nvl', B200: 'b200', 'A100 SXM4': 'a100-sxm4', 'A100 PCIE': 'a100-pcie', L40S: 'l40s', 'RTX 4090': 'rtx-4090', 'RTX 5090': 'rtx-5090', MI300X: 'mi300x' };

export const gpuSlug = name => VAST_NAMES[name] ?? (String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || null);
