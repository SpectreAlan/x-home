import { withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi({ requireAuth: false }, async () => {
  const cfg = await getSystemPublicConfig();
  return cfg;
});
