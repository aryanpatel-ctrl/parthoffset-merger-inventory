import { useRef } from "react";
import { Box, Flex, Image, Text } from "@chakra-ui/react";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { shrinkPhoto } from "../qcPoints";

const MAX = 4;

/** The photos taken at a QC check (its evidence, 0368): up to 4, each made small here; one is taken off by its × */
export default function QcPhotos({ photos, onChange, onFail }) {
  const input = useRef(null);
  const add = async (files) => {
    const next = [...photos];
    for (const f of files) {
      if (next.length >= MAX) break;
      try { next.push(await shrinkPhoto(f)); } catch (e) { onFail?.(e.message); }
    }
    onChange(next);
  };
  return (
    <Box mb={2} data-testid="qc-photos">
      <Flex gap={2} align="center" wrap="wrap">
        {photos.map((p, i) => (
          <Box key={i} position="relative">
            <Image src={p} alt={`Photo ${i + 1}`} h="56px" borderRadius="md" border="1px solid" borderColor="gray.300" />
            <Box as="button" type="button" position="absolute" top="-6px" right="-6px" bg="white" border="1px solid" borderColor="gray.400" borderRadius="full" w="18px" h="18px" fontSize="11px" lineHeight="14px"
              aria-label={`Take off photo ${i + 1}`} onClick={() => onChange(photos.filter((_, n) => n !== i))}>×</Box>
          </Box>
        ))}
        <input ref={input} type="file" accept="image/*" multiple hidden data-testid="qc-photo-input" onChange={(e) => { const files = [...(e.target.files || [])]; e.target.value = ""; if (files.length) add(files); }} />
        {photos.length < MAX && <CustomButton designType={3} style={{ height: "1.5rem", fontSize: "0.75rem" }} onClick={() => input.current?.click()} data-testid="qc-photo-add">{photos.length ? "Add another photo" : "Add a photo"}</CustomButton>}
        <Text fontSize="0.7rem" color="gray.500">{`${photos.length} of ${MAX}`}</Text>
      </Flex>
    </Box>
  );
}
