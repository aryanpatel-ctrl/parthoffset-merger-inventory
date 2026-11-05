import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Select } from "@chakra-ui/react";
import apiClient from "../../../api/client";

/**
 * The plant a Manufacturing page shows. It offers a choice only to someone with several plants; with one, nothing shows and
 * the server takes that plant. Kept in the address, so a link opens the same plant.
 */
export const usePlant = () => {
  const [params, setParams] = useSearchParams();
  const plantId = params.get("plant") || "";
  const plants = useQuery({ queryKey: ["job-floor-plants"], queryFn: async () => (await apiClient.get("/job-floor/plants"))?.data ?? [], staleTime: 300000 });
  const choose = (id) => {
    const next = new URLSearchParams(params);
    if (id) next.set("plant", id); else next.delete("plant");
    setParams(next, { replace: true });
  };
  return { plantId, plants: plants.data ?? [], choose, asked: plantId ? `plantId=${plantId}` : "" };
};

export default function PlantPicker({ plant }) {
  if (plant.plants.length < 2) return null;
  return (
    <Select size="sm" w="170px" aria-label="Plant" value={plant.plantId || plant.plants[0]._id} onChange={(e) => plant.choose(e.target.value)}>
      {plant.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
    </Select>
  );
}
