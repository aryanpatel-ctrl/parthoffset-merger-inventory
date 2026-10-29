import React from "react";
import { FormControl, GridItem, SimpleGrid } from "@chakra-ui/react";
import CustomFormLabel from "./CustomFormLabel";
import CustomInput from "./CustomInput";
import { formatDateTimeForDisplay } from "../../../utils/dateHelpers";

export default function CreatedInfoFields({
  createdAt,
  createdBy,
  isReadOnly = true,
  style = {},
  colSpan,
}) {
  const isObjectIdStr = typeof createdBy === "string" && /^[0-9a-fA-F]{24}$/.test(createdBy);
  const createdByName =
    typeof createdBy === "object" && createdBy !== null
      ? createdBy?.name || createdBy?.userName || createdBy?.firstName || createdBy?.username || "-"
      : isObjectIdStr
      ? "-"
      : createdBy || "-";

  const formattedDate = formatDateTimeForDisplay(createdAt);

  const inputStyle = {
    height: "1.5rem",
    fontSize: "0.75rem",
    fontWeight: "600",
    borderRadius: "md",
    ...style,
  };

  const content = (
    <SimpleGrid columns={{ base: 1, sm: 2 }} spacing={2} w="100%" maxW={{ base: "100%", sm: "440px" }}>
      <FormControl maxW={{ base: "100%", sm: "210px" }}>
        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Created Date & Time</CustomFormLabel>
        <CustomInput
          value={formattedDate}
          isReadOnly={isReadOnly}
          style={inputStyle}
        />
      </FormControl>
      <FormControl maxW={{ base: "100%", sm: "210px" }}>
        <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">Created By</CustomFormLabel>
        <CustomInput
          value={createdByName}
          isReadOnly={isReadOnly}
          style={inputStyle}
        />
      </FormControl>
    </SimpleGrid>
  );

  if (colSpan) {
    return <GridItem colSpan={colSpan}>{content}</GridItem>;
  }

  return content;
}
