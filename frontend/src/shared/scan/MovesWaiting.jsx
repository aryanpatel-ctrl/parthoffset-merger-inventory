import { useEffect } from "react";
import { Button } from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import { sendMoves, useMoves } from "./moveQueue";

const EVERY = 20_000;

/** In the top bar while scans wait to be sent or were refused: sends them when the internet is back; opens their list */
export default function MovesWaiting() {
  const navigate = useNavigate();
  const moves = useMoves();
  const waiting = moves.filter((m) => m.state === "waiting").length;
  const refused = moves.length - waiting;
  useEffect(() => {
    if (!waiting) return undefined;
    sendMoves();
    const timer = setInterval(sendMoves, EVERY);
    window.addEventListener("online", sendMoves);
    return () => { clearInterval(timer); window.removeEventListener("online", sendMoves); };
  }, [waiting]);
  if (!moves.length) return null;
  return (
    <Button size="xs" colorScheme={refused ? "red" : "orange"} flexShrink={0} onClick={() => navigate("/admin/inventory/stock-transfer", { state: { scan: true } })} data-testid="moves-waiting">
      {[waiting ? `${waiting} scan${waiting > 1 ? "s" : ""} waiting` : "", refused ? `${refused} refused` : ""].filter(Boolean).join(", ")}
    </Button>
  );
}
