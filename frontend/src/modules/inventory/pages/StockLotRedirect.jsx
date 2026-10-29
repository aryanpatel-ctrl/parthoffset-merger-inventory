import { useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, Center, Spinner, Text } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { qk, getErrorMessage } from "../../../api/query";
import { inventoryStockService } from "../../../api/services/inventoryModule.service";
import { itemPageUrl } from "../utils/stockMovement";

/** Old per-lot address (/inventory/stock/view/:id): opens the item's page with that lot highlighted */
export default function StockLotRedirect() {
  const { id } = useParams();
  const navigate = useNavigate();
  const lot = useQuery({
    queryKey: qk.inventory.stock.detail(id),
    queryFn: async ({ signal }) => (await inventoryStockService.getById(id, { signal }))?.data,
  });
  useEffect(() => {
    if (lot.data) navigate(`${itemPageUrl(lot.data)}?lot=${id}`, { replace: true });
  }, [lot.data, id, navigate]);
  if (lot.isError) {
    return (
      <Center minH="240px" flexDirection="column" gap={3}>
        <Text fontSize="sm" color="fg.muted">{getErrorMessage(lot.error, "Stock row not found.")}</Text>
        <Button size="sm" variant="secondary" onClick={() => navigate("/admin/manufacturing/tracking")}>Back to Stock Balance</Button>
      </Center>
    );
  }
  return <Center minH="240px"><Spinner size="md" color="fg.subtle" /></Center>;
}
