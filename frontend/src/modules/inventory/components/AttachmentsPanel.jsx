import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Button, HStack, IconButton, Skeleton, Text, Tooltip, VStack } from "@chakra-ui/react";
import { FiDownload, FiPaperclip, FiPlus, FiX } from "react-icons/fi";
import { attachmentService } from "../../../api/services/inventoryModule.service";
import { getErrorMessage } from "../../../api/query";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { useConfirm } from "../../../shared/doc/useConfirm";
import { useErpLook } from "../../../shared/doc/docLook";
import { ERP } from "../../../shared/erp/erpTokens";
import { formatDate } from "../../../shared/doc";

const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.tif,.tiff,.doc,.docx,.xls,.xlsx,.csv,.txt,.cdr,.ai,.eps,.psd,.zip";

/**
 * Side panel "Attachments" of an MR / RFQ / PO page (user decision 2026-10-24): the files of the document (drawings,
 * specs, the supplier's papers), downloaded through the ERP; Attach / remove for who may change the document, not on
 * a cancelled one. Up to 10 MB a file.
 * @param {'mr'|'rfq'|'po'} docType
 */
export default function AttachmentsPanel({ docType, docId, canEdit = false, isCancelled = false }) {
  const erp = useErpLook();
  const queryClient = useQueryClient();
  const { showSuccess, showError } = useCustomToast();
  const input = useRef(null);
  const [busy, setBusy] = useState(null);
  const [confirm, confirmDialog] = useConfirm();
  const key = ["inventory", "attachments", docType, docId];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => attachmentService.list(docType, docId, { signal }), enabled: !!docId });
  const files = query.data?.data || [];
  const editable = canEdit && !isCancelled;

  const upload = async (event) => {
    const chosen = [...(event.target.files || [])];
    event.target.value = "";
    for (const file of chosen) {
      setBusy("upload");
      try {
        // eslint-disable-next-line no-await-in-loop
        await attachmentService.upload(docType, docId, file);
        showSuccess("Attached", file.name);
      } catch (error) {
        showError("Not attached", getErrorMessage(error, `${file.name} could not be attached`));
      }
    }
    setBusy(null);
    queryClient.invalidateQueries({ queryKey: key });
  };
  const remove = async (file) => {
    if (!(await confirm({ title: `Remove ${file.fileName}?`, text: "The file is taken off this document.", action: "Remove", danger: true }))) return;
    setBusy(file._id);
    try {
      await attachmentService.remove(docType, docId, file._id);
      queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      showError("Not removed", getErrorMessage(error, "Could not remove the file"));
    } finally {
      setBusy(null);
    }
  };
  const download = async (file) => {
    setBusy(`dl-${file._id}`);
    try {
      await attachmentService.download(docType, docId, file);
    } catch (error) {
      showError("Download failed", error.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box as="section" aria-label="Attachments" mt={erp ? 0 : 4}>
      {confirmDialog}
      {erp ? (
        // ERPNext's sidebar row: the paperclip, "Attachments", a + on the right; the files under it
        <HStack justify="space-between" h="28px" mb={files.length ? "6px" : 0}>
          <HStack spacing="10px" color={ERP.label}><Box as={FiPaperclip} boxSize="14px" /><Text fontSize="13px" color={ERP.label}>Attachments</Text></HStack>
          {editable && (
            <>
              <IconButton size="xs" variant="ghost" icon={<FiPlus />} aria-label="Attach file" color={ERP.label} onClick={() => input.current?.click()} isLoading={busy === "upload"} />
              <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={upload} aria-label="Choose files to attach" data-testid="attach-input" />
            </>
          )}
        </HStack>
      ) : (
        <HStack justify="space-between" mb={2}>
          <Text fontSize="xs" fontWeight="semibold" color="fg.muted" textTransform="uppercase" letterSpacing="wider">Attachments</Text>
          {editable && (
            <>
              <Button size="xs" variant="ghost" leftIcon={<FiPaperclip />} onClick={() => input.current?.click()} isLoading={busy === "upload"}>Attach file</Button>
              <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={upload} aria-label="Choose files to attach" data-testid="attach-input" />
            </>
          )}
        </HStack>
      )}
      {query.isLoading ? <Skeleton h="24px" /> : files.length === 0 ? (
        erp ? null : <Text fontSize="xs" color="fg.subtle">{editable ? "No files yet (up to 10 MB each)." : "No files."}</Text>
      ) : (
        <VStack align="stretch" spacing={1}>
          {files.map((f) => (
            <HStack key={f._id} border="1px solid" borderColor="border.default" borderRadius="md" px={2} py={1} spacing={1} role="group" aria-label={f.fileName}>
              <Box flex="1" minW={0}>
                <Text fontSize="xs" fontWeight="medium" noOfLines={1} title={f.fileName}>{f.fileName}</Text>
                <Text fontSize="10px" color="fg.subtle">{sizeText(f.size)} · {f.uploadedBy?.name || "someone"} · {formatDate(f.uploadedAt)}</Text>
              </Box>
              <Tooltip label="Download"><IconButton size="xs" variant="ghost" icon={<FiDownload />} aria-label={`Download ${f.fileName}`} onClick={() => download(f)} isLoading={busy === `dl-${f._id}`} /></Tooltip>
              {editable && <Tooltip label="Remove"><IconButton size="xs" variant="ghost" colorScheme="red" icon={<FiX />} aria-label={`Remove ${f.fileName}`} onClick={() => remove(f)} isLoading={busy === f._id} /></Tooltip>}
            </HStack>
          ))}
        </VStack>
      )}
    </Box>
  );
}
