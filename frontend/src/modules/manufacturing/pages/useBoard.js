import { useQuery } from "@tanstack/react-query";
import apiClient from "../../../api/client";

/** The Manufacturing board (GET /production-jobs/board): every job that needs something, by its stage; read again every 30 seconds */
export const useBoard = () => {
  const query = useQuery({
    queryKey: ["manufacturing-board"],
    queryFn: async () => (await apiClient.get("/production-jobs/board"))?.data ?? { jobs: [], counts: {} },
    refetchInterval: 30_000,
  });
  return { jobs: query.data?.jobs ?? [], counts: query.data?.counts ?? {}, loading: query.isLoading, failed: query.isError ? query.error || true : false, reload: query.refetch };
};

export const jobId = (j) => j._id ?? j.id;
/** A job on the floor opens its Shop Floor page (owner 2026-11-21), any other its Work Order */
export const jobPage = (j) => (["in_process", "stopped"].includes(j.status) ? `/admin/manufacturing/shop-floor/${jobId(j)}` : `/admin/manufacturing/jobs/${jobId(j)}`);
