import { useEffect, useState } from "react";
import { Box, Flex, Text, Tooltip } from "@chakra-ui/react";
import DocHeader from "../doc/DocHeader";
import DocTabs from "../doc/DocTabs";
import NoticeLine from "../doc/NoticeLine";
import { DocLookContext } from "../doc/docLook";
import { formatDateTime, timeAgo } from "../doc/format.js";
import { ERP } from "./erpTokens";

/**
 * A document page in ERPNext 16's desk look, copied from a live ERPNext form (owner 2026-11-16: "exact copy … same to
 * same", one page at a time):
 *   the page head (48px): Home / Module / List / title, its status pill; the buttons on the right, the primary black
 *   the tab strip under it (ERPNext's Details / More Info / Connections): here the document's steps, each opening that
 *     step's view (an earlier step read-only), the ones not reached greyed out
 *   the form: sections 36px in, a line between them; the notice as ERPNext's dashboard headline on top
 *   Comments and Activity under the form (ERPNext's form footer)
 *   the right sidebar (278px, a line on its left): the title and number, attachments and the connected documents,
 *     then "Last Edited By … / x ago", "Created By … / x ago"
 * The parts inside (fields, sections, items grid, status pill) take ERPNext's look from DocLookContext.
 */
export default function ErpFormPage({
  title, subtitle, docName, breadcrumbs = [], indicator, primaryAction, secondaryAction, extraActions, actionsMenu, groups, menu, onPrint, busy,
  notice, steps, tabs, meta = [], sideBelow = null, activity, children,
  // No right sidebar (owner 2026-11-16, the Review page): what it would hold (attachments) goes above the footer
  sidebar = true,
  // ERPNext's form dashboard on top of the form: the connected documents
  dashboard = null,
}) {
  const shown = (tabs || []).filter(Boolean);
  // ERPNext's form tabs (Details / More Info / Connections) when there are several; one tab: just its content
  const body = shown.length === 1 ? shown[0].content : shown.length > 1 ? <DocTabs tabs={shown} /> : null;
  return (
    <DocLookContext.Provider value="erp">
      <Box bg="white" minH="100%" fontFamily={ERP.font} fontSize={ERP.size} color={ERP.label} letterSpacing="0.28px" data-look="erp">
        <DocHeader title={title} subtitle={subtitle} indicator={indicator} breadcrumbs={breadcrumbs} primaryAction={primaryAction} secondaryAction={secondaryAction}
          extraActions={extraActions} actionsMenu={actionsMenu} groups={groups} menu={menu} onPrint={onPrint} busy={busy} />
        <Flex align="stretch">
          <Box flex="1" minW={0}>
            {steps}
            {notice && (
              <Box px={{ base: 2, md: "36px" }} pt="15px">
                <NoticeLine notice={notice} />
              </Box>
            )}
            {dashboard && <Box px={{ base: 2, md: "36px" }} pt="20px" pb="10px" borderBottom="1px solid" borderColor={ERP.border}>{dashboard}</Box>}
            {children}
            {body}
            {!sidebar && sideBelow && <Box px={{ base: 2, md: "36px" }} py="15px" borderTop="1px solid" borderColor={ERP.border}>{sideBelow}</Box>}
            {/* The right panel is hidden below the lg width: what it holds (connections, attachments) comes under the page */}
            {sidebar && sideBelow && <Box display={{ base: "block", lg: "none" }} px={{ base: 2, md: "36px" }} py="15px" borderTop="1px solid" borderColor={ERP.border}>{sideBelow}</Box>}
            {activity && <Box borderTop="1px solid" borderColor={ERP.border}>{activity}</Box>}
          </Box>
          {sidebar && <ErpFormSidebar title={docName || title} number={title} meta={meta} below={sideBelow} />}
        </Flex>
      </Box>
    </DocLookContext.Provider>
  );
}

/**
 * ERPNext's tab strip (42px, a line under it; the active tab #171717 with a 1px underline, the others #7c7c7c, 15px
 * apart), carrying the document's steps: a reached step opens its view, one not reached is greyed out
 */
export function ErpStepTabs({ steps = [], current, viewed, onPick, canPick = () => true, testId = "step-tabs" }) {
  const active = viewed ?? current;
  return (
    <Flex as="nav" aria-label="Steps" h="42px" align="stretch" px="0" borderBottom="1px solid" borderColor={ERP.border} overflowX="auto" data-testid={testId}>
      {steps.map((s) => {
        const on = s.n === active;
        const reached = s.n <= current;
        const pickable = reached && !on && canPick(s.n);
        return (
          <Box key={s.n} as="button" type="button" aria-label={`View ${s.label}`} aria-pressed={on} aria-current={s.n === current ? "step" : undefined} disabled={!pickable && !on}
            mx="15px" px={0} pt="10px" pb={on ? "9px" : "10px"} fontSize="14px" lineHeight="21px" whiteSpace="nowrap"
            color={on ? ERP.heading : reached ? ERP.light : ERP.border2} borderBottom={on ? "1px solid" : "none"} borderColor={ERP.text}
            cursor={pickable ? "pointer" : "default"} _hover={pickable ? { color: ERP.text } : undefined}
            onClick={pickable ? () => onPick?.(s.n) : undefined} data-testid={`${testId}-${s.n}`}>
            {s.label}
            {s.n === current && !on && <Text as="span" ml="6px" fontSize="11px" color={ERP.faint}>current</Text>}
          </Box>
        );
      })}
    </Flex>
  );
}

/** ERPNext's form sidebar: the document's title and number, what is attached and connected, who edited and made it */
function ErpFormSidebar({ title, number, meta = [], below }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(t);
  }, []);
  const lines = meta.filter((l) => l && l.text);
  return (
    <Box as="aside" display={{ base: "none", lg: "block" }} w={ERP.sidebarW} flexShrink={0} borderLeft="1px solid" borderColor={ERP.border} fontSize={ERP.sizeSm} color={ERP.label} data-testid="erp-sidebar">
      <Box px="15px" pt="20px" pb="15px" borderBottom="1px solid" borderColor={ERP.border}>
        <Text fontSize="14px" fontWeight={600} color={ERP.text} noOfLines={1} title={title}>{title}</Text>
        {number && number !== title && <Text mt="6px" fontSize="14px" color={ERP.label} noOfLines={1}>{number}</Text>}
      </Box>
      {below && <Box px="15px" py="15px" borderBottom="1px solid" borderColor={ERP.border}>{below}</Box>}
      {lines.length > 0 && (
        <Box px="15px" py="15px">
          {lines.map((l) => (
            <Box key={l.key || l.text} mb="12px" lineHeight="19.5px">
              <Text color={ERP.label}>{l.text}</Text>
              {l.at && (
                <Tooltip label={formatDateTime(l.at)} openDelay={300}>
                  <Text color={ERP.light}>{timeAgo(l.at, { now })}</Text>
                </Tooltip>
              )}
              {l.comment && <Text mt={1} px={2} py={1} bg={ERP.subtle} borderRadius={ERP.radius} color={ERP.label} whiteSpace="pre-wrap" wordBreak="break-word">{l.comment}</Text>}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
