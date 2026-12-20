import { withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    // Read-only public config: skip DB nonce writes to prevent anonymous DB write amplification
    persistNonce: false,
    ingressLimit: {
      bucket: "public-config",
      maxRequests: 40,
      windowMs: 60_000,
    },
  },
  async () => {
    const cfg = await getSystemPublicConfig();
    return cfg;
  }
);
