import { useQuery } from "@tanstack/react-query";
import { whatsappService } from "../../../api/services/inventoryModule.service";

/** What every greyed-out WhatsApp button says on hover while WhatsApp is switched off on the server */
export const WHATSAPP_OFF = "WhatsApp is temporarily unavailable";

/**
 * Whether WhatsApp is on (server setting WHATSAPP_ENABLED; GET /inventory/whatsapp/enabled, any signed-in user).
 * On while loading or when the answer cannot be read: the server refuses a WhatsApp send on its own when it is off.
 * @returns {boolean}
 */
export default function useWhatsAppOn() {
  const query = useQuery({
    queryKey: ["inventory", "whatsapp", "enabled"],
    queryFn: async ({ signal }) => (await whatsappService.enabled({ signal }))?.data ?? null,
    staleTime: 5 * 60 * 1000,
    retry: false,
    meta: { silent: true },
  });
  return query.data?.enabled !== false;
}
