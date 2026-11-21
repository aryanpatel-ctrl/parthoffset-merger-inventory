/**
 * The Job Sheet's paper, picked from the paper master (owner 2026-11-11): one list of the papers of the sheet's Paper Type
 * and GSM, each by its size, code and mill, with the sheets free in stock, those in stock first. It replaces typing the
 * size: the server took the paper from words (quality, GSM, size) and refused a typo, a wrong Paper Type, or two papers
 * of the same words; a picked paper is one item, sent as paperItemId. A size not in the master is added there first.
 *
 *   <PaperPicker quality="FBB" gsm={350} value={paperItemId} code={paperCode} onPick={(paper) => …} />
 *   onPick gets { id, code, quality, gsm, mill, widthIn, lengthIn }
 */
import { useEffect, useMemo, useState } from "react";
import { Box, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { fetchCachedDropdown } from "../../../../hooks/useDropdownData";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";

const idOf = (p) => String(p?._id ?? p?.id ?? "");
// The paper list answers a size as "23.00 (584.20 mm)": its inches are the leading number
const inches = (v) => { const n = parseFloat(String(v ?? "")); return Number.isFinite(n) && n > 0 ? n : null; };
const sizeOf = (p) => ({ widthIn: inches(p.sizeWidth ?? p.widthIn), lengthIn: inches(p.sizeLength ?? p.lengthIn) });
const sheets = (n) => `${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })} sheets free`;

export default function PaperPicker({ quality, gsm, value, code, onPick, isReadOnly = false, isDisabled = false }) {
  const [papers, setPapers] = useState([]);
  const [freeByCode, setFreeByCode] = useState(null);

  useEffect(() => {
    let live = true;
    fetchCachedDropdown("/paper", { status: 1 }).then((rows) => { if (live) setPapers(Array.isArray(rows) ? rows : []); });
    // Free stock per paper: shown when the user may read stock, else the list without it
    apiClient.get("/inventory/stock/items?itemType=paper&zero=hide&page=1&limit=1000")
      .then((res) => {
        const rows = Array.isArray(res?.data) ? res.data : res?.data?.data || [];
        if (live) setFreeByCode(new Map(rows.map((r) => [r.itemCode, Number(r.free ?? r.quantity ?? 0)])));
      })
      .catch(() => { if (live) setFreeByCode(new Map()); });
    return () => { live = false; };
  }, []);

  const wantedQuality = String(quality || "").trim().toLowerCase();
  const wantedGsm = Number(gsm) || null;
  const options = useMemo(() => {
    const list = papers.filter((p) => {
      const { widthIn, lengthIn } = sizeOf(p);
      return widthIn && lengthIn
        && (!wantedQuality || String(p.quality || "").trim().toLowerCase() === wantedQuality)
        && (!wantedGsm || Number(p.gsm) === wantedGsm);
    });
    const free = (p) => freeByCode?.get(p.code || p.paperCode) ?? 0;
    return list
      .map((p) => ({ p, free: free(p), ...sizeOf(p) }))
      .sort((a, b) => (b.free > 0) - (a.free > 0) || a.widthIn - b.widthIn || a.lengthIn - b.lengthIn);
  }, [papers, freeByCode, wantedQuality, wantedGsm]);

  // The paper already on the sheet stays shown even when the filter no longer lists it (its Paper Type changed)
  const chosen = papers.find((p) => idOf(p) === String(value || "") || (code && (p.code || p.paperCode) === code));
  const shown = chosen && !options.some((o) => idOf(o.p) === idOf(chosen)) ? [{ p: chosen, free: freeByCode?.get(chosen.code) ?? 0, ...sizeOf(chosen) }, ...options] : options;
  const labelOf = (o) => [
    `${o.widthIn} × ${o.lengthIn} in`,
    o.p.code || o.p.paperCode,
    o.p.mill || null,
    freeByCode ? (o.free > 0 ? sheets(o.free) : "no stock") : null,
  ].filter(Boolean).join(" · ");

  const waiting = !wantedQuality || !wantedGsm;
  return (
    <Box data-testid="paper-picker" w="100%">
      <CustomSelect
        placeholder={waiting ? "Choose the Paper Type and an ArtWork first" : shown.length ? "Select Paper" : `No ${quality} ${gsm} GSM paper with a size in the paper master`}
        value={chosen ? idOf(chosen) : ""}
        isReadOnly={isReadOnly}
        // The open list says the same as the closed box: which Paper Type and GSM have no paper in the master
        noOptionsMessage={waiting ? "Choose the Paper Type and an ArtWork first" : `No ${quality} ${gsm} GSM paper with a size in the paper master: add it, or check its Quality, GSM, size and that it is Active`}
        isDisabled={isDisabled || isReadOnly || (waiting && !chosen)}
        onChange={(e) => {
          const p = papers.find((x) => idOf(x) === e.target.value);
          if (p) onPick?.({ id: idOf(p), code: p.code || p.paperCode, quality: p.quality, gsm: Number(p.gsm), mill: p.mill || "", ...sizeOf(p) });
        }}
        style={{ height: "1.5rem", fontSize: "0.75rem" }}
      >
        {shown.map((o) => <option key={idOf(o.p)} value={idOf(o.p)}>{labelOf(o)}</option>)}
      </CustomSelect>
      {chosen && wantedQuality && String(chosen.quality || "").trim().toLowerCase() !== wantedQuality && (
        <Text fontSize="10px" color="red.600" mt="1px" data-testid="paper-mismatch">{`The chosen paper is ${chosen.quality}, not the Paper Type ${quality}: choose the paper again`}</Text>
      )}
      {!waiting && (
        <Text fontSize="10px" color="gray.600" mt="1px">{`${quality} · ${gsm} GSM papers from the paper master${freeByCode?.size ? ", those in stock first" : ""}`}</Text>
      )}
    </Box>
  );
}
