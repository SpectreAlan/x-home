import { initBotId } from "botid/client/core";
import { PROTECTED_BOTID_ROUTES } from "@/lib/botid-routes";

initBotId({
  protect: PROTECTED_BOTID_ROUTES,
});
