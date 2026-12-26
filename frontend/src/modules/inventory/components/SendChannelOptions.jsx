import { Badge, Box, HStack, Radio, RadioGroup, Stack, Text, Tooltip } from "@chakra-ui/react";
import { emailOf, whatsappReadiness } from "./sendChannels";

/**
 * "How should it go out?" for RFQs, added suppliers and POs: Email + WhatsApp / Email / WhatsApp / myself.
 * Shows, per recipient, which channels will work before anything is sent.
 */

const Option = ({ value, current, disabled, title, text, tag, problem }) => (
  <Box borderWidth="1px" borderRadius="md" px={3} py={2.5} borderColor={current === value ? "blue.300" : "gray.200"} bg={current === value ? "blue.50" : "transparent"} opacity={disabled ? 0.6 : 1}>
    <Radio value={value} isDisabled={disabled}>
      <Text fontSize="sm" fontWeight="600">
        {title}
        {tag && <Badge ml={2} colorScheme="green" fontSize="9px" textTransform="none" verticalAlign="1px">{tag}</Badge>}
      </Text>
    </Radio>
    <Text fontSize="xs" color="gray.600" ml={6} mt={0.5}>{text}</Text>
    {disabled && problem && <Text fontSize="xs" color="orange.600" ml={6} mt={0.5}>{problem}</Text>}
  </Box>
);

/**
 * @param {string} value - "both" | "email" | "whatsapp" | "manual"
 * @param {Object} status - result of /rfq/email-status ({ canEmail, canWhatsApp, whatsapp, fromEmail })
 * @param {Array} recipients - suppliers ({ _id, supplierName, email, concernPersonEmail, whatsappNumber, whatsappConsent })
 * @param {string} what - "RFQ" or "PO" (wording)
 * @param {boolean} showManual - offer "I will send it myself"
 */
export default function SendChannelOptions({ value, onChange, status, recipients = [], what = "RFQ", showManual = true }) {
  const canEmail = !!status?.canEmail;
  const canWhatsApp = !!status?.canWhatsApp;
  const emailProblem = !status ? "Could not check the email settings: reload the page." : !status.emailConfigured ? "Email is not set up on the server yet." : !status.publicUrlConfigured ? "The public address for supplier links (PUBLIC_APP_URL) is not set." : "";
  const waProblem = !status ? "" : status.whatsapp?.enabled === false ? "WhatsApp is temporarily unavailable." : status.whatsapp?.limitReached ? `This month's WhatsApp limit (${status.whatsapp.monthlyLimit}) is reached.` : status.whatsapp?.blocker || "WhatsApp is not set up on the server yet.";
  const link = what === "PO" ? "the PDF and a link to the order" : "a private link to submit the quotation";
  const usesEmail = value === "email" || value === "both";
  const usesWhatsApp = value === "whatsapp" || value === "both";

  return (
    <Box>
      <RadioGroup value={value} onChange={onChange}>
        <Stack spacing={2}>
          <Option value="both" current={value} disabled={!canEmail || !canWhatsApp} title="Email + WhatsApp" tag="Recommended"
            text={`Both channels, with ${link}. Suppliers without WhatsApp get the email.`} problem={!canEmail ? emailProblem : waProblem} />
          <Option value="email" current={value} disabled={!canEmail} title="Email only"
            text={`Email with ${link}.${status?.fromEmail ? ` From ${status.fromEmail}.` : ""}`} problem={emailProblem} />
          <Option value="whatsapp" current={value} disabled={!canWhatsApp} title="WhatsApp only"
            text={`WhatsApp message with ${link}. Anyone not reachable on WhatsApp gets the email instead.`} problem={waProblem} />
          {showManual && (
            <Option value="manual" current={value} title="I will send it myself"
              text={what === "PO" ? "Mark the PO as sent. Share the PDF or the supplier link yourself." : "Mark the RFQ as sent. Share each supplier's link yourself (copy / my WhatsApp), or type their quotes in."} />
          )}
        </Stack>
      </RadioGroup>

      {value !== "manual" && recipients.length > 0 && (
        <Box mt={3} border="1px solid" borderColor="gray.100" borderRadius="md">
          {recipients.map((s, i) => {
            const email = emailOf(s);
            const wa = whatsappReadiness(s, status);
            const fallbackToEmail = usesWhatsApp && !wa.ok && !usesEmail;
            return (
              <HStack key={s._id || i} justify="space-between" px={3} py={2} borderTop={i ? "1px solid" : "none"} borderColor="gray.100" spacing={2} flexWrap="wrap">
                <Text fontSize="xs" fontWeight="500" noOfLines={1} minW={0} flex={1}>{s.supplierName}</Text>
                <HStack spacing={1}>
                  {(usesEmail || fallbackToEmail) && (
                    <Tooltip hasArrow label={email || "No email address in the supplier master"}>
                      <Badge fontSize="10px" textTransform="none" colorScheme={email ? "green" : "red"}>
                        {email ? (fallbackToEmail ? "Email instead" : "Email") : "No email"}
                      </Badge>
                    </Tooltip>
                  )}
                  {usesWhatsApp && (
                    <Tooltip hasArrow label={wa.ok ? (s.whatsappGroupId ? "WhatsApp group" : `+${String(s.whatsappNumber).replace(/\D/g, "")}`) : wa.reason}>
                      <Badge fontSize="10px" textTransform="none" colorScheme={wa.ok ? "green" : "orange"}>{wa.ok ? "WhatsApp" : wa.reason}</Badge>
                    </Tooltip>
                  )}
                </HStack>
              </HStack>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
