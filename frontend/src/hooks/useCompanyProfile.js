import { useQuery } from "@tanstack/react-query";
import apiClient from "../api/client";
import { setCompanyTimeZone } from "../utils/companyTime";

/**
 * Our company as the screens show and compute it (owner 2026-11-21: never a name, state or address typed in a screen):
 * GET /inventory/settings/company → { name, legalName, gstin, stateCode, address, phone, email, website, timeZone, logoUrl }, or null
 * while it loads. Its GST state code decides IGST against CGST + SGST on purchase documents
 */
export default function useCompanyProfile() {
  const query = useQuery({
    queryKey: ["company", "profile"],
    queryFn: async ({ signal }) => {
      const profile = (await apiClient.get("/inventory/settings/company", { signal }))?.data ?? null;
      // Its time zone is every screen's "today" and time label (utils/companyTime)
      if (profile?.timeZone) setCompanyTimeZone(profile.timeZone);
      return profile;
    },
    staleTime: 30 * 60 * 1000,
    meta: { silent: true },
  });
  return query.data || null;
}
