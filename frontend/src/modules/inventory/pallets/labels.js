import { printLabels } from "../../../shared/scan/printLabels";
import { said } from "./parts";

/** One label a pallet: its number as the QR, what it is and how much, where it came from, whose it is */
export const printPallets = (title, pallets) => printLabels({
  title,
  labels: pallets.map((p) => ({ code: p.batch, title: p.item.name, lines: [[p.item.size, p.item.gsm ? `${p.item.gsm} GSM` : ""].filter(Boolean).join(", "), said(p.item, p.quantity), p.from || "", p.item.owner ? `Owner: ${p.item.owner}` : ""] })),
});
