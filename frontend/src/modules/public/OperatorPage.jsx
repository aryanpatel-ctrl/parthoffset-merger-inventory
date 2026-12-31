/**
 * The operator's phone page (owner 2026-12-26): their one personal link (/operator/<company>/<token>), no sign-in, no
 * menu, in simple English. It shows the job they have now and big buttons only: Start (the first sheet checked point
 * by point), Pause (why, then the good, the waste and the material used since the last start), Start again, Finish, and
 * Help (machine broken, more material, a plate or die problem). One question a screen. The server keeps every rule; its
 * refusals come as codes, said here in simple English
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Image, Select, Spinner, Text, Textarea } from "@chakra-ui/react";
import { PUBLIC_SERVER_ORIGIN as API } from "../../config/constants";
import { pointWord, processWord, REASON_ORDER, reasonWord, REFUSALS, toolNames, toolWord, unitWord, WAITS, WORDS } from "./operatorWords";

const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const round = (v, d) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;
const newScan = () => `PH-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** The photo made small on the phone (1280 px JPEG), so it goes on a slow line */
const shrink = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new window.Image();
  img.onload = () => {
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k));
    c.height = Math.max(1, Math.round(img.height * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    resolve(c.toDataURL("image/jpeg", 0.7));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("photo")); };
  img.src = url;
});

const Big = ({ color, icon, children, ...rest }) => (
  <Button w="100%" minH="72px" h="auto" py={3} fontSize="2xl" fontWeight="bold" colorScheme={color} borderRadius="xl" whiteSpace="normal" lineHeight="1.25" {...rest}>
    {icon && <Text as="span" mr={3} fontSize="3xl" aria-hidden>{icon}</Text>}{children}
  </Button>
);
const Pick = ({ icon, children, sub, ...rest }) => (
  <Button w="100%" minH="72px" h="auto" py={3} justifyContent="flex-start" variant="outline" bg="white" borderWidth="2px" borderColor="gray.300" fontSize="xl" borderRadius="xl" whiteSpace="normal" textAlign="left" lineHeight="1.3" {...rest}>
    {icon && <Text as="span" mr={3} fontSize="3xl" aria-hidden>{icon}</Text>}
    <Box as="span">{children}{sub && <Text as="span" display="block" fontSize="md" fontWeight="normal" color="gray.600">{sub}</Text>}</Box>
  </Button>
);
const Note = ({ color = "gray", icon, children, ...rest }) => (
  <Box bg={`${color}.100`} color={`${color}.900`} borderRadius="xl" p={4} fontSize="xl" fontWeight="bold" textAlign="center" {...rest}>
    {icon && <Text fontSize="4xl" aria-hidden>{icon}</Text>}{children}
  </Box>
);

const CATS = ["good", "sorting", "scrap"];
// What goes into Production: scrap never does
const RUNS = ["good", "sorting"];
const CAT_COLOR = { good: "green", sorting: "orange", scrap: "gray", waste: "red" };
const clock = (s) => `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** The time of this step, going on by itself between two reads of the page */
function Timer({ seconds, at, goes, label }) {
  const [, tick] = useState(0);
  useEffect(() => { if (!goes) return undefined; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [goes]);
  return (
    <Box bg={goes ? "green.100" : "yellow.100"} color={goes ? "green.900" : "yellow.900"} borderRadius="xl" p={3} textAlign="center">
      <Text fontSize="xl" fontWeight="bold">{goes ? "●" : "⏸"} {label}</Text>
      <Text fontSize="5xl" fontWeight="bold" lineHeight="1.1" sx={{ fontVariantNumeric: "tabular-nums" }} data-testid="op-timer">{clock(seconds + (goes ? Math.max(0, (Date.now() - at) / 1000) : 0))}</Text>
    </Box>
  );
}
/** Good, Sorting and Scrap side by side */
const Cats = ({ w, of, unit, only = CATS }) => (
  <Flex gap={2} justify="center" data-testid="op-cats">
    {only.map((c) => <Box key={c} flex="1" bg={`${CAT_COLOR[c]}.50`} borderWidth="1px" borderColor={`${CAT_COLOR[c]}.300`} borderRadius="lg" py={2} textAlign="center">
      <Text fontSize="md" color="gray.700">{w[c]}</Text><Text fontSize="2xl" fontWeight="bold" aria-label={`${w[c]} ${unit}`}>{n(of[c])}</Text></Box>)}
  </Flex>
);

/** A number typed on big keys (no phone keyboard to fight with) */
function Pad({ value, onChange, decimals }) {
  // The first key replaces a figure filled in already
  const fresh = useRef(true);
  const press = (k) => {
    if (k === "⌫") { fresh.current = false; return onChange(value.slice(0, -1)); }
    const now = fresh.current ? "" : value;
    fresh.current = false;
    if (k === "." && (!decimals || now.includes("."))) return undefined;
    const next = k === "." && !now ? "0." : `${now === "0" && k !== "." ? "" : now}${k}`;
    if (next.length > 9 || (next.split(".")[1] || "").length > decimals) return undefined;
    return onChange(next);
  };
  return (
    <Box>
      <Box bg="white" borderWidth="3px" borderColor="blue.400" borderRadius="xl" fontSize="5xl" fontWeight="bold" textAlign="center" minH="76px" lineHeight="70px" data-testid="pad-value">{value || <Text as="span" color="gray.300">0</Text>}</Box>
      <Box display="grid" gridTemplateColumns="repeat(3, 1fr)" gap={2} mt={3}>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", decimals ? "." : "", "0", "⌫"].map((k, i) => (k
          ? <Button key={k} h="62px" fontSize="3xl" bg="white" borderWidth="1px" borderColor="gray.300" borderRadius="xl" onClick={() => press(k)} data-testid={`pad-${k === "⌫" ? "back" : k}`}>{k}</Button>
          : <Box key={`gap-${i}`} />))}
      </Box>
    </Box>
  );
}

function PhotoButton({ w, photo, onPhoto, onFail }) {
  const input = useRef(null);
  return (
    <Box>
      {photo && <Image src={photo} alt="" maxH="200px" mx="auto" mb={3} borderRadius="xl" />}
      <input ref={input} type="file" accept="image/*" capture="environment" hidden data-testid="op-photo"
        onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { try { onPhoto(await shrink(f)); } catch { onFail(); } } }} />
      <Pick icon="📷" onClick={() => input.current?.click()} justifyContent="center">{photo ? w.photoAgain : w.photo}</Pick>
    </Box>
  );
}

export default function OperatorPage() {
  const { company, token } = useParams();
  const base = `${API}/api/public/operator/${encodeURIComponent(company)}/${encodeURIComponent(token)}`;
  const [page, setPage] = useState(null);
  const [gone, setGone] = useState(false);
  const [offline, setOffline] = useState(false);
  const [picked, setPicked] = useState(null);
  // What is being answered: { kind, at (the step), and the answers so far }
  const [flow, setFlow] = useState(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const [said, setSaid] = useState(null);
  const w = WORDS;


  const load = useCallback(async () => {
    try {
      const res = await fetch(base, { cache: "no-store" });
      const json = await res.json();
      if (res.status === 404) return setGone(true);
      if (!res.ok) return setOffline(true);
      setOffline(false);
      setGone(false);
      return setPage({ ...json.data, at: Date.now() });
    } catch { return setOffline(true); }
  }, [base]);
  // Read again by itself: a job given, material approved, a machine ready show without a press
  useEffect(() => {
    load();
    const every = setInterval(() => { if (document.visibilityState === "visible") load(); }, 20000);
    const back = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(every); document.removeEventListener("visibilitychange", back); };
  }, [load]);
  useEffect(() => { if (!said) return undefined; const t = setTimeout(() => setSaid(null), 3500); return () => clearTimeout(t); }, [said]);
  useEffect(() => { window.scrollTo(0, 0); }, [flow?.kind, flow?.at, picked]);

  const jobs = page?.jobs || [];
  // The one they run comes first; several waiting: they pick
  const busyJob = jobs.find((j) => !["ready", "wait", "paused"].includes(j.state));
  const job = busyJob || jobs.find((j) => j.key === picked) || (jobs.length === 1 ? jobs[0] : null);

  const send = async (action, body, ok) => {
    if (busy) return;
    setBusy(true);
    setWrong("");
    try {
      const res = await fetch(`${base}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: job.key, ...body }) });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setPage({ ...json.data, at: Date.now() });
        setFlow(null);
        setSaid(typeof ok === "function" ? ok(json.data) : ok);
      } else if (json.errorCode === "why_less") {
        setFlow((f) => ({ ...f, at: "why" }));
      } else {
        // The server finds it not OK: its photo and why are asked
        if (["photo_needed", "reason_needed", "note_needed"].includes(json.errorCode)) setFlow((f) => ({ ...f, at: "bad" }));
        setWrong(REFUSALS[json.errorCode] || REFUSALS.other);
        // Its state moved on meanwhile (the supervisor, another phone): read again
        if (["not_yours", "wait", "count", "machine_down", "tool", "paused", "not_started", "first_sheet", "rejected"].includes(json.errorCode)) { setFlow(null); load(); }
        else if (!json.errorCode && res.status === 409) load();
      }
    } catch { setWrong(w.noNet); }
    setBusy(false);
  };
  const open = (kind, more = {}) => { setWrong(""); setSaid(null); setFlow({ kind, at: "first", scanId: newScan(), good: "", waste: "", uses: {}, left: {}, i: 0, points: {}, ...more }); };
  const step = (patch) => { setWrong(""); setFlow((f) => ({ ...f, ...patch })); };

  const bar = (
    <Flex justify="space-between" align="center" mb={3}>
      <Text fontSize="lg" fontWeight="bold">{page ? `${w.hello}, ${page.name}` : ""}</Text>
    </Flex>
  );
  const shell = (body) => (
    <Box minH="100vh" bg="gray.50" lang="en">
      <Helmet><title>Parth Offset</title><meta name="robots" content="noindex" /></Helmet>
      <Box maxW="480px" mx="auto" p={4} pb={10}>
        {bar}
        {offline && <Note color="orange" icon="📶" mb={3}>{w.noNet}</Note>}
        {said && <Note color={said.color || "green"} icon={said.icon || "✅"} mb={3} data-testid="op-said">{said.text}</Note>}
        {body}
      </Box>
    </Box>
  );

  if (gone) return shell(<Note color="red" icon="🔒" data-testid="op-gone">{w.badLink}</Note>);
  if (!page) return shell(<Flex justify="center" mt={16}><Spinner size="xl" /></Flex>);
  if (!jobs.length) return shell(<Note icon="🙂" mt={8} data-testid="op-none">{w.noWork}<Text fontSize="lg" fontWeight="normal" mt={1}>{w.noWorkSub}</Text></Note>);

  const unit = (u) => unitWord(u);
  const picture = (j, size) => j.hasPicture && <Image src={`${base}/picture/${encodeURIComponent(j.key)}`} alt="" maxH={size} mx="auto" borderRadius="lg" objectFit="contain" fallback={null} />;

  // One Job Sheet runs many sales orders together; after Blanking each goes by itself
  const jobName = (j) => (j.orders.length > 1 ? `${j.orders.length} ${w.orders}` : j.orders[0] ? `${j.orders[0].product} · ${j.orders[0].sob}` : j.productName);
  if (!job) {
    return shell(
      <Flex direction="column" gap={3}>
        <Text fontSize="2xl" fontWeight="bold" textAlign="center">{w.choose}</Text>
        {jobs.map((j) => (
          <Box key={j.key} as="button" bg="white" borderWidth="2px" borderColor={j.state === "wait" ? "gray.200" : "green.400"} borderRadius="xl" p={3} textAlign="left" onClick={() => setPicked(j.key)} data-testid="op-job">
            {picture(j, "110px")}
            <Text fontSize="xl" fontWeight="bold" mt={1}>{processWord(j)}</Text>
            <Text fontSize="lg">{jobName(j)}</Text>
            <Text fontSize="lg" color="gray.600">{n(j.outQty)} {unit(j.outUnit)}{j.state === "paused" ? ` · ${w.paused}` : j.state === "wait" ? " · ⏳" : ""}</Text>
          </Box>
        ))}
      </Flex>,
    );
  }

  const top = (
    <Box bg="white" borderRadius="xl" borderWidth="1px" borderColor="gray.200" p={4} mb={4} textAlign="center">
      {picture(job, "180px")}
      <Text fontSize="2xl" fontWeight="bold" mt={2} data-testid="op-process">{processWord(job)}{job.machine ? ` · ${job.machine}` : ""}</Text>
      {job.orders.length < 2 && <Text fontSize="lg" color="gray.700">{jobName(job)}</Text>}
      {job.orders.length > 1 && <Box as="details" fontSize="md" color="gray.700"><Box as="summary" fontSize="lg" color="blue.700" py={1}>{jobName(job)}</Box>
        {job.orders.map((o) => <Text key={o.id} textAlign="left" data-testid="op-order">{o.sob} · {o.product} · {n(o.quantity)}</Text>)}</Box>}
      <Text fontSize="sm" color="gray.500">{job.number}</Text>
      <Text fontSize="3xl" fontWeight="bold" color="blue.700" mt={1}>{w.make}: {n(job.outQty)} {unit(job.outUnit)}</Text>
      {(job.good > 0 || job.waste > 0) && <Text fontSize="xl" color="green.700" fontWeight="bold" data-testid="op-sofar">{w.soFar}: {n(job.good)}{job.waste > 0 ? <Text as="span" color="red.600">{`  ·  ${w.wasted}: ${n(job.waste)}`}</Text> : null}</Text>}
    </Box>
  );
  const wrongBox = wrong && <Note color="red" mb={3} data-testid="op-wrong">{wrong}</Note>;

  // ---------------------------------------------------------------- one question a screen
  if (flow) {
    const ask = (title, body, sub) => shell(
      <Box data-testid={`op-ask-${flow.kind}-${flow.at}`}>
        <Text fontSize="sm" color="gray.600" textAlign="center">{processWord(job)} · {jobName(job)}</Text>
        <Text fontSize="2xl" fontWeight="bold" textAlign="center" mb={sub ? 0 : 4} mt={1}>{title}</Text>
        {sub && <Text fontSize="lg" color="gray.600" textAlign="center" mb={4}>{sub}</Text>}
        {wrongBox}
        <Flex direction="column" gap={3}>{body}
          <Button variant="ghost" size="lg" fontSize="xl" isDisabled={busy} onClick={() => { setWrong(""); if (flow.up) step(flow.up); else setFlow(null); }} data-testid="op-cancel">← {w.back}</Button>
        </Flex>
      </Box>,
    );
    // Its weighed or measured materials are typed; its sheets follow from the count
    const typed = job.materials.filter((m) => !m.auto && m.left > 0);
    const made = (Number(flow.good) || 0) + (Number(flow.waste) || 0);
    const input = job.flow ? job.flow.opening.total : job.outQty > 0 && job.inQty > 0 ? (made * job.inQty) / job.outQty : made;
    const share = (m) => String(round(Math.max(0, Math.min((m.planned * input) / (job.inQty || 1), m.left)), m.decimals));
    const counts = () => ({ scanId: flow.scanId, good: Number(flow.good) || 0, waste: Number(flow.waste) || 0, materials: typed.map((m) => ({ id: m.id, quantity: flow.uses[m.id] ?? share(m) })) });

    /** All its materials on one screen, filled in from the plan for what was made: right as they are, or one pressed and changed */
    const materialsAsk = (after, sub) => {
      const m = typed.find((x) => x.id === flow.one);
      if (m) {
        return ask(w.howUsed, <>
          <Pad key={m.id} value={flow.uses[m.id] ?? share(m)} decimals={m.decimals} onChange={(v) => step({ uses: { ...flow.uses, [m.id]: v } })} />
          <Big color="green" onClick={() => step({ one: null })} data-testid="op-next">{w.ok}</Big>
        </>, `${m.name} (${unit(m.unit)})`);
      }
      return ask(w.howUsed, <>
        {typed.map((x) => (
          <Button key={x.id} w="100%" minH="60px" h="auto" py={2} justifyContent="space-between" variant="outline" bg="white" borderWidth="2px" borderColor="gray.300" borderRadius="xl" fontSize="xl" whiteSpace="normal" onClick={() => step({ one: x.id })} data-testid="op-use">
            <Text as="span" textAlign="left" fontWeight="normal">{x.name}</Text>
            <Text as="span" ml={3} whiteSpace="nowrap">{flow.uses[x.id] ?? share(x)} {unit(x.unit)} ✏️</Text>
          </Button>
        ))}
        <Big color="green" icon="✓" onClick={after} isLoading={busy} data-testid="op-next">{w.ok}</Big>
      </>, sub);
    };
    /** Good, waste, then each material, and then what comes after the count */
    const count = (after) => {
      const max = job.outQty > 0 && job.inQty > 0 ? Math.floor(round((job.inputLeft * job.outQty) / job.inQty, 3)) : job.inputLeft;
      if (flow.at === "good" || flow.at === "waste") {
        const good = flow.at === "good";
        return ask(good ? w.howGood : w.howWaste, <>
          <Pad key={flow.at} value={flow[flow.at]} decimals={0} onChange={(v) => step({ [flow.at]: v })} />
          <Big color="green" onClick={() => {
            if (made > max) return setWrong(`${REFUSALS.too_many} (${w.onlyLeft}: ${n(max)})`);
            if (good) return step({ at: "waste" });
            return made > 0 && typed.length ? step({ at: "use", one: null }) : after();
          }} isLoading={busy} data-testid="op-next">{w.next} →</Big>
        </>, `${unit(job.outUnit)} · ${w.sinceLast}`);
      }
      return materialsAsk(after, w.sinceLast);
    };
    const reasons = (list, choose) => [...list].sort((a, b) => ((REASON_ORDER.indexOf(a.code) + 1) || 99) - ((REASON_ORDER.indexOf(b.code) + 1) || 99))
      .map((r) => { const x = reasonWord(r); return <Pick key={r.code} icon={x.icon} onClick={() => choose(r.code)} isDisabled={busy} data-testid={`op-reason-${r.code}`}>{x.text}</Pick>; });

    if (flow.kind === "first" && job.firstSheet) {
      const points = job.firstSheet.points;
      const p = points[flow.i];
      const mark = (value) => step({ points: { ...flow.points, [p.parameter]: value }, i: flow.i + 1 });
      if (p) {
        const limits = [p.min !== null && p.min !== undefined && n(p.min), p.max !== null && p.max !== undefined && n(p.max)].filter((x) => x !== false).join(" - ");
        return ask(pointWord(p.parameter), p.numeric ? <>
          <Pad key={p.parameter} value={String(flow.points[p.parameter] ?? "")} decimals={3} onChange={(v) => step({ points: { ...flow.points, [p.parameter]: v } })} />
          <Big color="green" isDisabled={!flow.points[p.parameter]} onClick={() => mark(flow.points[p.parameter])} data-testid="op-next">{w.next} →</Big>
        </> : <>
          <Big color="green" icon="✓" minH="110px" onClick={() => mark("Pass")} data-testid="op-point-ok">{w.ok}</Big>
          <Big color="red" icon="✕" minH="110px" onClick={() => mark("Fail")} data-testid="op-point-bad">{w.notOk}</Big>
        </>, `${w.firstTitle} · ${flow.i + 1}/${points.length}${p.numeric ? ` · ${limits} ${p.unit || ""}` : p.expected && !/^pass$/i.test(p.expected) ? ` · ${p.expected}` : ""}`);
      }
      // Not OK: its photo and why (owner 2026-12-27), the reasons of Master › Reasons › QC reject, "Other" last
      const off = (x) => { const v = flow.points[x.parameter]; return x.numeric ? (x.min != null && Number(v) < Number(x.min)) || (x.max != null && Number(v) > Number(x.max)) : v === "Fail"; };
      const bad = points.some(off) || flow.at === "bad";
      const list = [...(page.reasons.sheet || [])].sort((a, b) => (a.code === "OTHER") - (b.code === "OTHER"));
      const why = list.find((r) => r.code === flow.reason);
      const note = why?.needsNote ? (flow.note || "").trim() : "";
      const ready = !bad || (flow.photo && why && (!why.needsNote || note));
      return ask(bad ? w.whatWrong : w.firstTitle, <>
        {bad && <Select h="72px" fontSize="xl" bg="white" borderWidth="2px" borderColor="gray.300" borderRadius="xl" value={flow.reason || ""} onChange={(e) => step({ reason: e.target.value })} aria-label={w.chooseWhy} data-testid="op-sheet-reason">
          <option value="">{w.chooseWhy}</option>
          {list.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
        </Select>}
        {bad && why?.needsNote && <Textarea fontSize="xl" bg="white" borderWidth="2px" borderColor="gray.300" borderRadius="xl" maxLength={200} placeholder={w.writeWhy} value={flow.note || ""} onChange={(e) => step({ note: e.target.value })} aria-label={w.writeWhy} data-testid="op-sheet-note" />}
        <PhotoButton w={w} photo={flow.photo} onPhoto={(photo) => step({ photo })} onFail={() => setWrong(REFUSALS.photo)} />
        <Big color={bad ? "red" : "green"} isLoading={busy} isDisabled={!ready} onClick={() => send("first-sheet", { ...(bad ? { reason: flow.reason, note } : {}), points: points.map((x) => ({ parameter: x.parameter, value: flow.points[x.parameter] })), photo: flow.photo }, (d) => (d.firstSheetResult === "rejected"
          ? { color: "orange", icon: "📨", text: w.firstBad } : { text: d.firstSheetResult === "wait_qc" ? w.waitQc : job.flow ? w.sheetOk : w.started }))} data-testid="op-send">{w.send}</Big>
      </>);
    }

    if (flow.kind === "pause") {
      const done = (d) => (d.countKept === false ? { color: "orange", icon: "✋", text: w.countLater } : { text: w.saved });
      if (flow.at === "first") {
        return ask(w.whyStop, <>
          {reasons(page.reasons.pause, (code) => (code === "BREAK" || job.flow ? send("pause", { reason: code }, done) : step({ reason: code, at: "good" })))}
          {job.canMachine && <Pick icon="🔧" onClick={() => open("machine")} isDisabled={busy}>{w.machine}</Pick>}
          {job.tools.length > 0 && <Pick icon="🛠️" onClick={() => open("tool")} isDisabled={busy}>{w.toolBad}</Pick>}
        </>);
      }
      return count(() => send("pause", { reason: flow.reason, ...counts() }, done));
    }

    // Make Ready stops: the sheets it used, of the good, the sorting, and (Die cutting, Pasting) each earlier process's scrap
    if (flow.kind === "stop" && job.flow) {
      const f = job.flow;
      const own = (k) => f.uses.reduce((t, u) => t + ((u.fromSeq || u.category) === k ? u.quantity : 0), 0);
      const kinds = [
        ...["good", "sorting"].map((k) => ({ key: k, name: w[k], color: CAT_COLOR[k], there: f.left[k] + own(k), may: true })),
        ...f.scraps.map((x) => ({ key: x.seq, name: `${x.label} ${w.scrap.toLowerCase()}`, color: "gray", there: x.there + own(x.seq), may: f.canScrap })),
      ];
      const val = (k) => flow.used?.[k] ?? (own(k) ? String(own(k)) : "");
      const one = kinds.find((k) => k.key === flow.part);
      if (one) {
        return ask(unit(job.inUnit) === "pcs" ? w.howPieces : w.howSheets, <>
          <Pad key={one.key} value={val(one.key)} decimals={0} onChange={(v) => step({ used: { ...flow.used, [one.key]: v } })} />
          <Big color="green" onClick={() => (Number(val(one.key)) > one.there ? setWrong(`${REFUSALS.too_many} (${w.onlyLeft}: ${n(one.there)})`) : step({ part: null, up: null }))} data-testid="op-next">{w.ok}</Big>
        </>, `${one.name} · ${n(one.there)} ${w.there}`);
      }
      const over = kinds.some((k) => Number(val(k.key)) > k.there);
      const runs = kinds.filter((k) => typeof k.key === "string").reduce((t, k) => t + k.there - (Number(val(k.key)) || 0), 0);
      return ask(w.usedReady, <>
        {kinds.map((k) => (
          <Button key={k.key} h="68px" justifyContent="space-between" bg={`${k.color}.50`} borderWidth="2px" borderColor={`${k.color}.300`} borderRadius="xl" fontSize="xl" isDisabled={!k.may || !(k.there > 0)} onClick={() => step({ part: k.key, up: { part: null, up: null } })} data-testid={`op-stop-${k.key}`}>
            <Box as="span" textAlign="left">{k.name}<Text as="span" display="block" fontSize="md" fontWeight="normal">{n(k.there)} {w.there}</Text></Box>
            <Text as="span" fontSize="2xl">{k.may && k.there > 0 ? `${n(val(k.key))} ✏️` : "–"}</Text>
          </Button>
        ))}
        <Text fontSize="xl" fontWeight="bold" textAlign="center" data-testid="op-runs">{w.forProduction}: {n(runs)} {unit(job.inUnit)}</Text>
        <Big color="red" icon="⏹️" isDisabled={over || runs <= 0} isLoading={busy} onClick={() => send("make-ready-stop", { uses: kinds.filter((k) => k.may && Number(val(k.key)) > 0).map((k) => (typeof k.key === "number" ? { category: "scrap", fromSeq: k.key, quantity: Number(val(k.key)) } : { category: k.key, quantity: Number(val(k.key)) })) }, null)} data-testid="op-stop-save">{w.stopReady}</Big>
      </>, unit(job.inUnit) === "pcs" ? w.howPieces : w.howSheets);
    }

    // What came out: Good, Sorting and Scrap (on pieces Good and Waste), for each sales order at Blanking; it must make what went in
    if (flow.kind === "out" && job.flow) {
      const c = job.flow.count;
      const cats = [...CATS.filter((x) => x === "good" || (x === "sorting" ? c.sorting || c.orders : c.scrap)), ...(c.waste ? ["waste"] : [])];
      const parts = c.orders ? c.orders.map((o) => ({ key: o.id, must: o.must, name: `${o.sob} · ${o.product}`, starts: { good: o.good, sorting: o.sorting } })) : [{ key: "all", must: c.must, name: null, starts: {} }];
      const val = (p, x) => flow.out?.[p.key]?.[x] ?? (p.starts[x] ? String(p.starts[x]) : "");
      const total = (p) => cats.reduce((t, x) => t + (Number(val(p, x)) || 0), 0);
      const store = job.materials.filter((m) => m.store && !m.auto && m.left > 0);
      const give = () => {
        const figures = (p) => Object.fromEntries(cats.map((x) => [x, Number(val(p, x)) || 0]));
        return send("output", { scanId: flow.scanId, ...(c.orders ? { orders: parts.map((p) => ({ id: p.key, ...figures(p) })) } : figures(parts[0])), materials: typed.map((m) => ({ id: m.id, quantity: flow.uses[m.id] ?? share(m) })), leftOver: store.map((m) => ({ id: m.id, quantity: flow.left[m.id] || 0 })) },
          (d) => ({ text: d.finished === "qc" ? w.sentQc : w.saved }));
      };
      const last = () => (store.length ? step({ at: "left", up: null }) : give());
      if (flow.at === "use") return materialsAsk(last);
      if (flow.at === "left") return ask(w.leftAsk, <><Big color="blue" icon="📦" onClick={() => step({ at: "leftQty", i: 0 })} data-testid="op-left-yes">{w.yes}</Big><Big color="gray" isLoading={busy} onClick={give} data-testid="op-left-no">{w.no}</Big></>);
      if (flow.at === "leftQty") {
        const m = store[flow.i];
        return ask(w.howLeft, <>
          <Pad key={m.id} value={flow.left[m.id] ?? ""} decimals={m.decimals} onChange={(v) => step({ left: { ...flow.left, [m.id]: v } })} />
          <Big color="green" isLoading={busy} onClick={() => (flow.i + 1 < store.length ? step({ i: flow.i + 1 }) : give())} data-testid="op-next">{w.next} →</Big>
        </>, `${m.name} (${unit(m.unit)})`);
      }
      const p = parts.find((x) => x.key === flow.part);
      if (p) {
        return ask(w[flow.cat], <>
          <Pad key={`${p.key}-${flow.cat}`} value={val(p, flow.cat)} decimals={0} onChange={(v) => step({ out: { ...flow.out, [p.key]: { ...flow.out?.[p.key], [flow.cat]: v } } })} />
          <Big color="green" onClick={() => step({ part: null, up: null })} data-testid="op-next">{w.ok}</Big>
        </>, p.name || `${w.totalOf} ${n(p.must)} ${unit(job.outUnit)}`);
      }
      const fits = parts.every((x) => total(x) === x.must);
      return ask(w.cameOut, <>
        {parts.map((x) => {
          const off = x.must - total(x);
          return (
            <Box key={x.key} bg="white" borderWidth="1px" borderColor="gray.200" borderRadius="xl" p={3} data-testid="op-part">
              {x.name && <Text fontSize="lg" fontWeight="bold" mb={2}>{x.name}</Text>}
              <Flex direction="column" gap={2}>
                {cats.map((k) => (
                  <Button key={k} h="60px" justifyContent="space-between" bg={`${CAT_COLOR[k]}.50`} borderWidth="2px" borderColor={`${CAT_COLOR[k]}.300`} borderRadius="xl" fontSize="xl" onClick={() => step({ part: x.key, cat: k, up: { part: null, up: null } })} data-testid={`op-out-${k}`}>
                    <Text as="span">{w[k]}</Text><Text as="span" fontSize="2xl">{n(val(x, k))} ✏️</Text>
                  </Button>
                ))}
              </Flex>
              <Text mt={2} fontSize="xl" fontWeight="bold" textAlign="center" color={off === 0 ? "green.700" : "red.600"} data-testid="op-total">{w.totalOf} {n(total(x))} / {n(x.must)}{off > 0 ? ` · ${n(off)} ${w.missing}` : off < 0 ? ` · ${n(-off)} ${w.tooMany}` : " ✓"}</Text>
            </Box>
          );
        })}
        <Big color="green" icon="✓" isDisabled={!fits} isLoading={busy} onClick={() => (typed.length ? step({ at: "use", one: null, up: { at: "first", up: null } }) : last())} data-testid="op-send">{w.send}</Big>
      </>, unit(job.outUnit));
    }

    if (flow.kind === "count") return count(() => send("count", counts(), { text: w.saved }));

    if (flow.kind === "finish") {
      const store = job.materials.filter((m) => m.store && m.left > 0);
      const finish = (more = {}) => send("finish", { reason: flow.reason, ...counts(), leftOver: store.map((m) => ({ id: m.id, quantity: flow.left[m.id] || 0 })), ...more }, (d) => ({ text: d.finished === "qc" ? w.sentQc : w.saved }));
      const leftOrEnd = () => (store.length ? step({ at: "left" }) : finish());
      if (flow.at === "first") return ask(w.finishAsk, <><Big color="green" icon="✅" onClick={() => step({ at: "good" })} data-testid="op-yes">{w.yes}</Big><Big color="gray" onClick={() => setFlow(null)}>{w.no}</Big></>);
      if (flow.at === "why") return ask(w.whyLess, reasons(page.reasons.short, (reason) => step({ reason, at: store.length ? "left" : "end" })));
      if (flow.at === "left") return ask(w.leftAsk, <><Big color="blue" icon="📦" onClick={() => step({ at: "leftQty", i: 0 })} data-testid="op-left-yes">{w.yes}</Big><Big color="gray" isLoading={busy} onClick={() => finish({ leftOver: [] })} data-testid="op-left-no">{w.no}</Big></>);
      if (flow.at === "leftQty") {
        const m = store[flow.i];
        return ask(w.howLeft, <>
          <Pad key={m.id} value={flow.left[m.id] ?? ""} decimals={m.decimals} onChange={(v) => step({ left: { ...flow.left, [m.id]: v } })} />
          <Big color="green" isLoading={busy} onClick={() => (flow.i + 1 < store.length ? step({ i: flow.i + 1 }) : finish())} data-testid="op-next">{w.next} →</Big>
        </>, `${m.name} (${unit(m.unit)})`);
      }
      if (flow.at === "end") return ask(w.finishAsk, <Big color="green" icon="✅" isLoading={busy} onClick={() => finish()} data-testid="op-send">{w.send}</Big>);
      // Some of its input is not used: why, before anything is sent
      return count(() => (round(job.inputLeft - input, 3) > 0 ? step({ at: "why" }) : leftOrEnd()));
    }

    if (flow.kind === "help") {
      return ask(w.helpTitle, <>
        {job.canMachine && <Pick icon="🔧" onClick={() => open("machine")} data-testid="op-help-machine">{w.machine}</Pick>}
        {job.materials.length > 0 && <Pick icon="📦" onClick={() => open("material")} data-testid="op-help-material">{w.needMaterial}</Pick>}
        {job.tools.length > 0 && <Pick icon="🛠️" onClick={() => open("tool")} data-testid="op-help-tool">{w.toolBad}</Pick>}
      </>);
    }
    if (flow.kind === "machine") {
      return ask(w.machineSure, <>
        <PhotoButton w={w} photo={flow.photo} onPhoto={(photo) => step({ photo })} onFail={() => setWrong(REFUSALS.photo)} />
        <Big color="red" icon="🔧" isLoading={busy} onClick={() => send("machine", { photo: flow.photo }, { text: w.told })} data-testid="op-send">{w.machine}</Big>
      </>);
    }
    if (flow.kind === "tool") {
      if (!flow.tool) return ask(w.whichTool, job.tools.map((t) => { const x = toolWord(t); return <Pick key={t.id} icon={x.icon} sub={t.code} onClick={() => step({ tool: t.id })} data-testid="op-tool">{x.text}</Pick>; }));
      return ask(w.toolBad, <>
        <PhotoButton w={w} photo={flow.photo} onPhoto={(photo) => step({ photo })} onFail={() => setWrong(REFUSALS.photo)} />
        <Big color="red" icon="🛠️" isLoading={busy} onClick={() => send("tool", { tool: flow.tool, photo: flow.photo }, { text: w.told })} data-testid="op-send">{w.send}</Big>
      </>);
    }
    if (flow.kind === "material") {
      const m = job.materials.find((x) => x.id === flow.material);
      if (!m) return ask(w.whichMaterial, job.materials.map((x) => <Pick key={x.id} icon="📦" onClick={() => step({ material: x.id, at: "much" })} data-testid="op-material">{x.name}</Pick>));
      if (flow.at === "much") {
        return ask(w.howMuch, <>
          <Pad key={m.id} value={flow.quantity || ""} decimals={m.decimals} onChange={(quantity) => step({ quantity })} />
          <Big color="green" isDisabled={!(Number(flow.quantity) > 0)} onClick={() => step({ at: "why" })} data-testid="op-next">{w.next} →</Big>
        </>, `${m.name} (${unit(m.unit)})`);
      }
      return ask(w.whyMore, reasons(page.reasons.extra, (reason) => send("material", { material: m.id, quantity: Number(flow.quantity), reason }, { text: w.told })));
    }
  }

  // ---------------------------------------------------------------- the job
  const help = <Big color="orange" variant="outline" bg="white" icon="🆘" onClick={() => open("help")} data-testid="op-help">{w.help}</Big>;
  const got = job.flow && <Box><Text fontSize="lg" textAlign="center" mb={1}>{w.got}: {n(job.flow.opening.total)} {unit(job.inUnit)}</Text><Cats w={w} of={job.flow.opening} unit={unit(job.inUnit)} only={RUNS} /></Box>;
  /** Make Ready: its time, the sheets it uses, its plate or die, its first sheet, and Stop once they are right */
  const makeReady = () => {
    const f = job.flow;
    const line = { justify: "space-between", align: "center", bg: "white", borderWidth: "1px", borderColor: "gray.200", borderRadius: "xl", p: 3, fontSize: "xl" };
    return (
      <>
        <Timer label={w.readyRuns} seconds={f.seconds.makeReady} at={page.at} goes />
        <Cats w={w} of={f.left} unit={unit(job.inUnit)} only={RUNS} />
        {f.scraps.some((x) => x.there > 0) && <Text fontSize="lg" textAlign="center" color="gray.700" data-testid="op-scraps">{w.scrap}: {f.scraps.filter((x) => x.there > 0).map((x) => `${x.label} ${n(x.there)}`).join(" · ")}</Text>}
        {f.toolsNeeded && (f.toolsOk ? <Note color="green" py={2}>✓ {toolNames(job.tools)} {w.ok}</Note>
          : <Flex {...line} direction="column" gap={2}><Text fontWeight="bold">{w.checkTool} {toolNames(job.tools, true)}</Text>
            <Flex gap={2} w="100%"><Big color="green" icon="✓" isLoading={busy} onClick={() => send("tools-ok", {}, null)} data-testid="op-tool-ok">{w.ok}</Big><Big color="red" icon="✕" onClick={() => open("tool")} data-testid="op-tool-bad">{w.notOk}</Big></Flex></Flex>)}
        {f.firstSheet === "wait_qc" ? <Note color="blue" icon="⏳" data-testid="op-wait-qc">{w.sheetWaits}</Note>
          : f.firstSheet === "approved" ? <Note color="green" py={2}>✓ {w.sheetOk}</Note>
            : job.firstSheet && <Big color="green" variant="outline" bg="white" icon="🔍" onClick={() => open("first")} data-testid="op-first">{job.firstSheet.failedBefore ? w.checkAgain : w.firstTitle}</Big>}
        <Big color="red" icon="⏹️" minH="96px" isDisabled={!!f.stopWhy || f.firstSheet === "wait_qc"} isLoading={busy} onClick={() => open("stop")} data-testid="op-ready-stop">{w.stopReady}</Big>
        <Big color="yellow" icon="⏸️" onClick={() => open("pause")} data-testid="op-pause">{w.pause}</Big>
        {help}
      </>
    );
  };
  return shell(
    <Box data-testid="op-job-now" data-state={job.state}>
      {top}
      {wrongBox}
      <Flex direction="column" gap={3}>
        {job.asks.map((a) => (
          <Note key={a.id} color={a.status === "approved" ? "green" : a.status === "rejected" ? "red" : "blue"} py={2} fontSize="lg" data-testid="op-asked">
            {a.name} {n(a.quantity)} {unit(a.unit)}: {a.status === "approved" ? (a.given ? w.given : w.approved) : a.status === "rejected" ? w.rejected : w.asked}
          </Note>
        ))}
        {job.state === "wait" && job.waits.map((x) => <Note key={x} icon="⏳" data-testid="op-wait">{WAITS[x] || WAITS.other}</Note>)}
        {job.state === "ready" && (job.firstSheet
          ? <>
            {job.firstSheet.failedBefore && <Note color="orange">{w.checkAgain}</Note>}
            <Big color="green" icon="▶️" minH="110px" fontSize="3xl" onClick={() => open("first")} data-testid="op-start">{w.start}</Big>
          </>
          : <>
            {job.flow && got}
            <Big color="green" icon="▶️" minH="110px" fontSize="3xl" isLoading={busy} onClick={() => send("start", {}, { text: w.started })} data-testid="op-start">{!job.flow ? w.start : job.flow.makeReady ? w.startReady : w.startProd}</Big>
          </>)}
        {job.state === "make_ready" && makeReady()}
        {job.state === "make_ready_done" && <>
          <Note color="green" icon="✅" data-testid="op-ready-done">{w.readyDone}
            <Text fontSize="lg" fontWeight="normal">{clock(job.flow.seconds.makeReady)} · {n(job.flow.usedTotal)} {unit(job.inUnit)}</Text></Note>
          <Text fontSize="lg" textAlign="center">{w.forProduction}</Text>
          <Cats w={w} of={job.flow.left} unit={unit(job.inUnit)} only={RUNS} />
          <Big color="green" icon="▶️" minH="110px" fontSize="3xl" isLoading={busy} onClick={() => send("production-start", {}, { text: w.started })} data-testid="op-production">{w.startProd}</Big>
          {help}
        </>}
        {job.state === "production" && <>
          <Timer label={w.prodRuns} seconds={job.flow.seconds.production} at={page.at} goes />
          <Big color="yellow" icon="⏸️" minH="96px" onClick={() => open("pause")} data-testid="op-pause">{w.pause}</Big>
          <Big color="red" icon="⏹️" minH="96px" isLoading={busy} onClick={() => send("production-stop", {}, null)} data-testid="op-production-stop">{w.stopProd}</Big>
          {help}
        </>}
        {job.state === "count_out" && <Big color="blue" icon="🔢" minH="110px" onClick={() => open("out")} data-testid="op-count">{w.cameOut}</Big>}
        {job.state === "first_sheet" && <>
          {job.firstSheet?.failedBefore && <Note color="orange">{w.checkAgain}</Note>}
          <Big color="green" icon="🔍" minH="110px" onClick={() => open("first")} data-testid="op-first">{w.firstTitle}</Big>
          {help}
        </>}
        {job.state === "rejected" && <Note color="red" icon="✋" data-testid="op-rejected">{w.rejectedWait}</Note>}
        {job.state === "wait_qc" && <><Note color="blue" icon="⏳" data-testid="op-wait-qc">{w.waitQc}</Note>{help}</>}
        {job.state === "running" && <>
          <Note color="green" py={2}>● {w.running}</Note>
          <Big color="yellow" icon="⏸️" minH="96px" onClick={() => open("pause")} data-testid="op-pause">{w.pause}</Big>
          <Big color="green" icon="✅" minH="96px" onClick={() => open("finish")} data-testid="op-finish">{w.finish}</Big>
          {help}
        </>}
        {job.state === "count" && <Big color="blue" icon="🔢" minH="110px" onClick={() => open("count", { at: "good" })} data-testid="op-count">{w.countNow}</Big>}
        {job.state === "paused" && (job.blocked
          ? <Note color="orange" icon={job.blocked === "machine" ? "🔧" : "🛠️"} data-testid="op-blocked">{job.blocked === "machine" ? w.machineDown : w.toolWait}</Note>
          : <>
            {/* What stopped it is put right: said so, not why it stopped */}
            {["NO_TOOL", "BREAKDOWN"].includes(job.pause?.code) ? <Note color="green" py={2}>{w.ready}</Note> : <Note color="yellow" py={2}>⏸ {w.paused}{job.pause ? `: ${reasonWord(job.pause).text}` : ""}</Note>}
            <Big color="green" icon="▶️" minH="110px" isLoading={busy} onClick={() => send("resume", {}, { text: w.started })} data-testid="op-again">{w.again}</Big>
            {help}
          </>)}
        {picked && jobs.length > 1 && !busyJob && <Button variant="ghost" size="lg" fontSize="xl" onClick={() => setPicked(null)}>← {w.back}</Button>}
      </Flex>
    </Box>,
  );
}
