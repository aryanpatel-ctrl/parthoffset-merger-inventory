import React, { useEffect, useRef, useState, useMemo } from "react";
import { createPortal } from "react-dom";
import { useParams, useLocation } from "react-router-dom";
import _ from "lodash";
import { useFormState } from "../../../hooks/useFormState.jsx";
import { useFormData } from "../../../hooks/useFormData";
import { useFormSubmit } from "../../../hooks/useFormSubmit";
import { jobCardService, laminationService, inkAndChemicalService, materialRequisitionService, inventoryStockService } from "../../../api/services";
import { statusActionAfterSave } from "../utils/jobCardStatusAction";
import apiClient from "../../../api/client";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { Helmet } from "react-helmet";
import {
  FormControl,
  FormLabel,
  Checkbox,
  SimpleGrid,
  Grid,
  GridItem,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Divider,
  Box,
  Flex,
  Text,
  Heading,
  HStack,
  VStack,
  Input,
  InputGroup,
  InputRightElement,
  Image,
  Badge,
  Icon,
  IconButton,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  RadioGroup,
  Radio,
  Select,
  Switch,
  Tooltip,
} from "@chakra-ui/react";
import { FiChevronDown, FiFileText, FiDroplet, FiPlus, FiTrash2, FiCheckCircle, FiRefreshCw } from "react-icons/fi";

import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import JobCardInk from "./JobCardInk";
import JobCardRelease from "./JobCardRelease";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomInkAndChemical from "../../../shared/components/modals/CustomInkAndChemical";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { CreatedInfoFields } from "../../../shared/components/forms";
import CustomMultiSelect from "../../../shared/components/forms/CustomMultiSelect";
import CustomDateTimePicker from "../../../shared/components/forms/CustomDateTimePicker";
import CustomModal from "../../../shared/components/modals/CustomModel";
import StatusSelect from "../../../Admin/components/StatusSelect";
import { useUser } from "../../../Admin/context/UserContext";
import defaultLogo from "../../../assets/defualtLogo.png";
import { toDisplayDate, toStateDate } from "../../../utils/dateUtils";
import { normalizeId } from "../../../utils/dataUtils";
import JobCardPrintView from "../components/JobCardPrintView";

const PaperCutSelector = ({ value, patternId, onChange, isReadOnly, error }) => {
  const patterns = [
    {
      id: "1x1", cutValue: 0, label: "1/1 (No cut)",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} /></Flex>
    },
    {
      id: "1/2", cutValue: 2, label: "1/2 (1 cut)",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "1x3", cutValue: 3, label: "1/3 (2 cuts)", subLabel: "Vertical",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "2x2", cutValue: 4, label: "1/4 (3 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
    {
      id: "lshape", cutValue: 3, label: "1/3 (3 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box gridRow="span 2" /><Box borderRight="1px solid" borderColor="inherit" /></Grid>
    },
    {
      id: "3rows", cutValue: 3, label: "1/3 (3 cuts)", subLabel: "Horizontal",
      render: () => <Flex direction="column" h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderBottom="1px solid" borderColor="inherit" /><Box flex={1} borderBottom="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "2x3", cutValue: 6, label: "1/6 (5 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
    {
      id: "2x4", cutValue: 8, label: "1/8 (7 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="repeat(4, 1fr)" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
  ];

  return (
    <FormControl isInvalid={!!error} mb={4}>
      <Box w="100%" border="1px solid" borderColor={error ? "red.500" : "#E2E8F0"} borderRadius="md" bg="white" overflow="hidden">
        <Box px={4} py={3} bg="gray.50" borderBottom="1px solid #E2E8F0">
          <Text fontSize="sm" fontWeight="bold" color="gray.500" textTransform="uppercase">
            Paper Cut <Box as="span" color="red.500" ml={1}>*</Box>
          </Text>
        </Box>
        <Flex p={4} gap={8} align="center" wrap={{ base: "wrap", md: "nowrap" }}>
          <VStack align="flex-start" spacing={0} w="100px" flexShrink={0}>
            <Text fontSize="xs" fontWeight="bold" color="gray.400" textTransform="uppercase">Cut Value</Text>
            <Input
              type="number"
              value={value !== undefined && value !== null && value !== "" ? String(value) : ""}
              onChange={(e) => {
                const val = e.target.value.replace(/[^0-9]/g, "");
                if (!isReadOnly) onChange(val, null);
              }}
              isReadOnly={true}
              variant="unstyled"
              fontSize="4xl"
              fontWeight="bold"
              color="black"
              w="100%"
              h="auto"
              p={0}
              _focus={{ boxShadow: "none" }}
            />
            <Text fontSize="xs" color="gray.400">pieces / sheet</Text>
          </VStack>

          <Box flex={1} overflowX="auto" pb={2}>
            <Text fontSize="sm" color="gray.500" mb={3}>Select cut pattern to choose</Text>
            <Flex gap={4} wrap="nowrap">
              {patterns.map((p) => {
                const isSelected = patternId
                  ? patternId === p.id
                  : (String(value) === String(p.cutValue) && patterns.findIndex(x => String(x.cutValue) === String(value)) === patterns.indexOf(p));

                return (
                  <VStack key={p.id} spacing={2} align="center" cursor={isReadOnly ? "default" : "pointer"} onClick={() => { if (!isReadOnly) onChange(p.cutValue, p.id); }} minW="60px">
                    <Text fontSize="xs" fontWeight="bold" color="gray.600">{p.top}</Text>
                    <Box w="50px" h="50px" p={2} bg="white" border="2px solid" borderColor={isSelected ? "blue.400" : "gray.200"} borderRadius="md" position="relative" boxShadow={isSelected ? "0 0 0 1px #4299E1" : "sm"} color={isSelected ? "blue.400" : "gray.300"} transition="all 0.2s" _hover={!isReadOnly && !isSelected ? { borderColor: "gray.300", color: "gray.400" } : {}}>
                      {isSelected && <Box position="absolute" top="-4px" left="-4px" w="10px" h="10px" bg="red.500" borderRadius="full" border="2px solid white" />}
                      {p.render()}
                    </Box>
                    <Text fontSize="10px" color={isSelected ? "blue.500" : "gray.400"} textAlign="center" fontWeight="bold">{p.label}</Text>
                    {p.subLabel && <Text fontSize="9px" color={isSelected ? "blue.400" : "gray.500"} textAlign="center" mt={-1}>{p.subLabel}</Text>}
                  </VStack>
                );
              })}
            </Flex>
          </Box>
        </Flex>
      </Box>
      {error && <Text color="red.500" fontSize="xs" mt={1}>{error}</Text>}
    </FormControl>
  );
};
// Shortfall item type options for multi-select dropdown
const SHORTFALL_TYPE_OPTIONS = [
  { key: "paper", label: "Paper" },
  { key: "ink", label: "Ink & Chemicals" },
];

// Shortfall item type tabs configuration
const SHORTFALL_TYPE_TABS = [
  { key: "paper", label: "Paper", Icon: FiFileText },
  { key: "ink", label: "Ink & Chemicals", Icon: FiDroplet },
];

// Empty shortfall item templates per type
// itemModel is required for backend populate to work (refPath: 'shortfallItems.itemModel')
const emptyShortfallTemplates = {
  paper: {
    itemType: "paper",
    itemModel: "Paper",
    item: "",
    itemName: "",
    required: 0,
    available: 0,
    shortfall: 0,
    unit: "Sheets",
  },
  ink: {
    itemType: "ink",
    itemModel: "InkAndChemical",
    item: "",
    itemName: "",
    required: 0,
    available: 0,
    shortfall: 0,
    unit: "Kgs",
  },
};

function JobCardGenerateHeaderSection({
  jobCard,
  setJobCard,
  errors,
  setErrors,
  isReadOnly,
  id,
  dateInputRef,
  sheetSizeDimensions,
  setSheetSizeDimensions,
  jobSizeDimensions,
  setJobSizeDimensions,
  toggleError,
  setToggleError,
}) {

  const resolvedPaperTypeDisplay = (() => {
    const isMongoId = (val) => typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim());
    const getCleanName = (p) => {
      if (!p) return null;
      if (typeof p === "object") {
        const name = p?.name || p?.paperTypeName || p?.label;
        return name && !isMongoId(name) ? String(name).trim() : null;
      }
      if (typeof p === "string") {
        const trimmed = p.trim();
        return trimmed && trimmed !== "-" && !isMongoId(trimmed) ? trimmed : null;
      }
      return null;
    };

    const masterJobPaperTypes = (
      (Array.isArray(jobCard.jobCardNo?.paperTypes) && jobCard.jobCardNo.paperTypes.length > 0)
        ? jobCard.jobCardNo.paperTypes
        : (Array.isArray(jobCard.paperTypes) && jobCard.paperTypes.length > 0)
        ? jobCard.paperTypes
        : []
    ).map(getCleanName).filter(Boolean);

    const masterSinglePaper =
      getCleanName(jobCard.jobCardNo?.paperType) ||
      getCleanName(jobCard.paperType) ||
      getCleanName(jobCard.paperTypeLabel);

    const items =
      jobCard.artworkDetails ||
      jobCard.artWorkDetails ||
      jobCard.products ||
      jobCard.productInformation ||
      [];
    const populatedArtWorks = Array.isArray(jobCard.jobCardNo?.artWork)
      ? jobCard.jobCardNo.artWork
      : (Array.isArray(jobCard.artWork) ? jobCard.artWork : []);

    let papers = (Array.isArray(items) ? items : []).map((detail, index) => {
      const populatedArt =
        populatedArtWorks[index] ||
        (typeof populatedArtWorks[0] === "object"
          ? populatedArtWorks.find((a) => String(a?._id || "") === String(detail?.artWorkId?._id || detail?.artWorkId || detail?._id || ""))
          : null);
      const sob = (populatedArt?.salesOrderBookingId && typeof populatedArt.salesOrderBookingId === "object") ? populatedArt.salesOrderBookingId : null;
      const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;

      const livePaper =
        getCleanName(orderReceived?.paperType) ||
        getCleanName(sob?.paperType) ||
        getCleanName(populatedArt?.paperType) ||
        getCleanName(detail?.paperType) ||
        (masterJobPaperTypes[index] || null) ||
        masterSinglePaper ||
        getCleanName(detail?.paper) ||
        getCleanName(populatedArt?.paper);

      if (livePaper && livePaper !== "-" && livePaper !== "null" && livePaper !== "undefined") {
        return String(livePaper).trim();
      }
      return null;
    }).filter(Boolean);

    if (papers.length === 0 && populatedArtWorks.length > 0) {
      papers = populatedArtWorks.map((aw, idx) => {
        if (typeof aw !== "object" || !aw) return null;
        const sob = (aw?.salesOrderBookingId && typeof aw.salesOrderBookingId === "object") ? aw.salesOrderBookingId : null;
        const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;
        const livePaper =
          getCleanName(orderReceived?.paperType) ||
          getCleanName(sob?.paperType) ||
          getCleanName(aw?.paperType) ||
          (masterJobPaperTypes[idx] || null) ||
          masterSinglePaper ||
          getCleanName(aw?.paper);
        if (livePaper && livePaper !== "-" && livePaper !== "null" && livePaper !== "undefined") {
          return String(livePaper).trim();
        }
        return null;
      }).filter(Boolean);
    }

    const uniquePapers = [...new Set(papers)];
    if (uniquePapers.length > 0) {
      return uniquePapers.join(", ");
    }

    if (masterJobPaperTypes.length > 0) {
      return [...new Set(masterJobPaperTypes)].join(", ");
    }

    return masterSinglePaper || "";
  })();

  return (
    <SectionLayout>
      <Box borderWidth="1px" borderColor="gray.200" borderRadius="md" p={{ base: 3, md: 4 }}>
        <SimpleGrid columns={{ base: 1, md: 3 }} spacing={{ base: 3, md: 8 }} alignItems="center">
          <FormControl w="auto">
            <Flex align="center" gap={2}>
              <FormLabel minW="fit-content" mb={0}>
                Date :
              </FormLabel>
              <InputGroup maxW="200px">
                <Input
                  as={InputMask}
                  mask="99/99/9999"
                  placeholder="DD/MM/YYYY"
                  value={toDisplayDate(jobCard.date)}
                  onChange={(e) => {
                    const stateDate = toStateDate(e.target.value);
                    setJobCard({ ...jobCard, date: stateDate });
                  }}
                  isReadOnly={isReadOnly || !!id}
                  style={{
                    height: "1.6rem",
                    fontSize: "0.8rem",
                    backgroundColor: isReadOnly || !!id ? "#F7FAFC" : "#E2E8F0",
                  }}
                />
                {!(isReadOnly || !!id) && (
                  <InputRightElement h="1.6rem">
                    <CalendarIcon cursor="pointer" color="gray.500" fontSize="0.85rem" onClick={() => dateInputRef.current?.showPicker()} />
                  </InputRightElement>
                )}
              </InputGroup>
              <Input
                type="date"
                ref={dateInputRef}
                value={jobCard.date ? jobCard.date.split("T")[0] : ""}
                onChange={(e) => setJobCard({ ...jobCard, date: e.target.value })}
                style={{ position: "absolute", visibility: "hidden", width: 0, height: 0 }}
              />
            </Flex>
          </FormControl>

          <FormControl w="auto">
            <Flex align="center" gap={2}>
              <FormLabel minW="fit-content" mb={0}>
                Job Card No :
              </FormLabel>
              <CustomInput
                maxW="260px"
                value={jobCard.jobCardNo?.jobCardNo || jobCard.jobCardNo || ""}
                onChange={(e) => setJobCard({ ...jobCard, jobCardNo: e.target.value })}
                isReadOnly={isReadOnly || !!id}
                style={{
                  height: "1.6rem",
                  fontSize: "0.8rem",
                  backgroundColor: isReadOnly || !!id ? "#F7FAFC" : "#E2E8F0",
                }}
              />
            </Flex>
          </FormControl>

          <FormControl w="auto">
            <Flex align="center" gap={2}>
              <FormLabel minW="fit-content" mb={0}>
                Category :
              </FormLabel>
              <CustomInput
                maxW="240px"
                value={jobCard.categoryName || ""}
                isReadOnly={true}
                style={{ height: "1.6rem", fontSize: "0.8rem", backgroundColor: "#F7FAFC" }}
              />
            </Flex>
          </FormControl>
        </SimpleGrid>

        <Divider borderColor="gray.200" my={4} />

        <Grid
          templateColumns={{ base: "1fr", lg: "1.1fr 1.3fr 1px 0.7fr" }}
          columnGap={{ base: 6, lg: 10 }}
          rowGap={{ base: 6, lg: 0 }}
          alignItems="start"
        >
          <GridItem>
            <VStack align="stretch" spacing={5}>
              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={5}>
                <FormControl isInvalid={errors.sheetSize}>
                  <CustomFormLabel>Paper Size (Inch)</CustomFormLabel>
                  <HStack align="center" spacing={2}>
                    <CustomInput
                      placeholder="L"
                      value={sheetSizeDimensions.length}
                      onChange={(e) => {
                        const newVal = e.target.value;
                        if (!/^\d*\.?\d*$/.test(newVal)) return;
                        setSheetSizeDimensions((prev) => {
                          const newDims = { ...prev, length: newVal };
                          const sizeStr = `${newDims.length}x${newDims.width}`;
                          setJobCard((s) => ({ ...s, sheetSize: sizeStr }));
                          return newDims;
                        });
                      }}
                      isReadOnly={isReadOnly}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: isReadOnly ? "#F7FAFC" : "transparent", maxWidth: "90px" }}
                    />
                    <Box color="gray.400" fontSize="sm">
                      x
                    </Box>
                    <CustomInput
                      placeholder="W"
                      value={sheetSizeDimensions.width}
                      onChange={(e) => {
                        const newVal = e.target.value;
                        if (!/^\d*\.?\d*$/.test(newVal)) return;
                        setSheetSizeDimensions((prev) => {
                          const newDims = { ...prev, width: newVal };
                          const sizeStr = `${newDims.length}x${newDims.width}`;
                          setJobCard((s) => ({ ...s, sheetSize: sizeStr }));
                          return newDims;
                        });
                      }}
                      isReadOnly={isReadOnly}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: isReadOnly ? "#F7FAFC" : "transparent", maxWidth: "90px" }}
                    />
                  </HStack>
                </FormControl>

                <FormControl>
                  <CustomFormLabel>Paper Size (CM)</CustomFormLabel>
                  <HStack align="center" spacing={2}>
                    <CustomInput
                      placeholder="L"
                      value={sheetSizeDimensions.length ? (Number(sheetSizeDimensions.length) * 2.54).toFixed(2) : ""}
                      isReadOnly={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "100px" }}
                    />
                    <Box color="gray.400" fontSize="sm">
                      x
                    </Box>
                    <CustomInput
                      placeholder="W"
                      value={sheetSizeDimensions.width ? (Number(sheetSizeDimensions.width) * 2.54).toFixed(2) : ""}
                      isReadOnly={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "100px" }}
                    />
                  </HStack>
                </FormControl>
              </SimpleGrid>

              <SimpleGrid columns={{ base: 1, md: 2 }} spacing={5}>
                <FormControl isInvalid={errors.jobSize}>
                  <CustomFormLabel>
                    Sheet Size{" "}
                    <Text as="span" fontSize="xs" fontWeight="semibold" color="gray.600">
                      (inch)
                    </Text>
                  </CustomFormLabel>
                  <HStack align="center" spacing={2}>
                    <CustomInput
                      placeholder="L"
                      value={jobSizeDimensions.length}
                      isDisabled={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#EDF2F7", maxWidth: "90px" }}
                    />
                    <Box color="gray.400" fontSize="sm">
                      x
                    </Box>
                    <CustomInput
                      placeholder="B"
                      value={jobSizeDimensions.width}
                      isDisabled={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#EDF2F7", maxWidth: "90px" }}
                    />
                  </HStack>
                </FormControl>

                <FormControl>
                  <CustomFormLabel>
                    Sheet Size{" "}
                    <Text as="span" fontSize="xs" fontWeight="semibold" color="gray.600">
                      (cm)
                    </Text>
                  </CustomFormLabel>
                  <HStack align="center" spacing={2}>
                    <CustomInput
                      placeholder="L"
                      value={jobSizeDimensions.length ? (Number(jobSizeDimensions.length) * 2.54).toFixed(2) : ""}
                      isReadOnly={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "100px" }}
                    />
                    <Box color="gray.400" fontSize="sm">
                      x
                    </Box>
                    <CustomInput
                      placeholder="B"
                      value={jobSizeDimensions.width ? (Number(jobSizeDimensions.width) * 2.54).toFixed(2) : ""}
                      isReadOnly={true}
                      style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "100px" }}
                    />
                  </HStack>
                </FormControl>
              </SimpleGrid>
            </VStack>
          </GridItem>

          <GridItem>
            <Grid templateColumns={{ base: "repeat(2, 1fr)", md: "1.1fr 1.4fr 1.1fr" }} columnGap={5} rowGap={5}>
              <FormControl isRequired isInvalid={errors.paperSheetQty}>
                <CustomFormLabel noOfLines={undefined} whiteSpace="nowrap">Paper Sheet Qty</CustomFormLabel>
                <CustomInput
                  type="number"
                  value={jobCard.totalSheet || ""}
                  isReadOnly={true}
                  placeholder="Order Qty / UPS"
                  style={{
                    height: "2.1rem",
                    fontSize: "1.35rem",
                    fontWeight: 700,
                    backgroundColor: "#F7FAFC",
                    maxWidth: "170px",
                  }}
                />
                {errors.paperSheetQty && (
                  <Text color="red.500" fontSize="xs" mt={1}>
                    {errors.paperSheetQty}
                  </Text>
                )}
              </FormControl>

              <FormControl isInvalid={errors.trimWaste}>
                <CustomFormLabel noOfLines={undefined} whiteSpace="nowrap">Trim Waste</CustomFormLabel>
                <CustomInput
                  type="text"
                  value={jobCard.trimWaste}
                  maxLength={20}
                  onChange={(e) => setJobCard({ ...jobCard, trimWaste: e.target.value })}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: isReadOnly ? "#F7FAFC" : "transparent", maxWidth: "140px" }}
                />
              </FormControl>

              <Box display={{ base: "none", md: "block" }} />

              <FormControl isInvalid={errors.jobSheetQuantity}>
                <CustomFormLabel noOfLines={undefined} whiteSpace="nowrap">Job Sheet Qty</CustomFormLabel>
                <CustomInput
                  type="number"
                  value={jobCard.jobSheetQuantity || ""}
                  isReadOnly={true}
                  placeholder="Calculated"
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "140px" }}
                />
              </FormControl>

              <FormControl isInvalid={jobCard.hasExtraSheet === "Yes" && errors.wastage}>
                <HStack spacing={2} align="center" mb="2px">
                  <CustomFormLabel m={0} noOfLines={undefined} whiteSpace="nowrap">
                    Extra Sheet
                    <Box as="span" color="red.500" ml={1} visibility={jobCard.hasExtraSheet === "Yes" ? "visible" : "hidden"}>
                      *
                    </Box>
                  </CustomFormLabel>
                  <Switch
                    size="sm"
                    isChecked={jobCard.hasExtraSheet === "Yes"}
                    isDisabled={isReadOnly}
                    colorScheme="teal"
                    onChange={(e) => {
                      const checked = e.target.checked;
                      if (checked) {
                        setJobCard({ ...jobCard, hasExtraSheet: "Yes", paperCut: "", paperCutPattern: "" });
                      } else {
                        setJobCard({ ...jobCard, hasExtraSheet: "No", wastage: "" });
                        setToggleError("");
                      }
                    }}
                  />
                  <Text w="26px" textAlign="left" fontSize="xs" fontWeight="semibold" color={jobCard.hasExtraSheet === "Yes" ? "green.500" : "gray.500"}>
                    {jobCard.hasExtraSheet === "Yes" ? "Yes" : "No"}
                  </Text>
                </HStack>
                <CustomInput
                  type="number"
                  value={jobCard.wastage || ""}
                  maxLength={20}
                  onChange={(e) => {
                    const val = e.target.value.replace(/[^0-9]/g, "");
                    setJobCard({ ...jobCard, wastage: val });
                    if (val) {
                      setToggleError("");
                    }
                  }}
                  isReadOnly={jobCard.hasExtraSheet !== "Yes" || isReadOnly}
                  style={{
                    height: "1.85rem",
                    fontSize: "0.85rem",
                    backgroundColor: (jobCard.hasExtraSheet !== "Yes" || isReadOnly) ? "#F7FAFC" : "transparent",
                    maxWidth: "140px",
                    opacity: jobCard.hasExtraSheet === "Yes" ? 1 : 0,
                    pointerEvents: jobCard.hasExtraSheet === "Yes" ? "auto" : "none"
                  }}
                />
                {toggleError && (
                  <Text color="red.500" fontSize="xs" mt={1}>
                    {toggleError}
                  </Text>
                )}
                {jobCard.hasExtraSheet === "Yes" && errors.wastage && (
                  <Text color="red.500" fontSize="xs" mt={1} position="absolute">
                    {errors.wastage}
                  </Text>
                )}
              </FormControl>

              <FormControl isInvalid={errors.totalJobSheetQty}>
                <CustomFormLabel noOfLines={undefined} whiteSpace="nowrap">Total Job Sheet Qty</CustomFormLabel>
                <CustomInput
                  type="number"
                  value={jobCard.totalJobSheetQty || ""}
                  isReadOnly={true}
                  placeholder="Calculated"
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC", maxWidth: "140px" }}
                />
              </FormControl>


            </Grid>
          </GridItem>

          <GridItem display={{ base: "none", lg: "block" }}>
            <Divider orientation="vertical" h="100%" borderColor="gray.200" />
          </GridItem>

          <GridItem>
            <SimpleGrid columns={{ base: 2, md: 2 }} spacing={5}>
              <FormControl>
                <CustomFormLabel>Paper Type</CustomFormLabel>
                <Tooltip label={resolvedPaperTypeDisplay} isDisabled={!resolvedPaperTypeDisplay} placement="top" hasArrow>
                  <Box>
                    <CustomInput
                      maxW="260px"
                      title={resolvedPaperTypeDisplay}
                      value={resolvedPaperTypeDisplay}
                      onChange={(e) => setJobCard({ ...jobCard, paperType: e.target.value })}
                      isReadOnly={isReadOnly || !!id}
                      style={{
                        height: "1.85rem",
                        fontSize: "0.85rem",
                        backgroundColor: isReadOnly || !!id ? "#F7FAFC" : "transparent",
                        textOverflow: "ellipsis",
                        overflow: "hidden",
                        whiteSpace: "nowrap",
                      }}
                    />
                  </Box>
                </Tooltip>
              </FormControl>

              <FormControl>
                <CustomFormLabel>GSM</CustomFormLabel>
                <CustomInput
                  maxW="140px"
                  value={jobCard.gsm}
                  isReadOnly
                  placeholder="Auto-filled from Artwork"
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: "#F7FAFC" }}
                />
              </FormControl>

              <FormControl isInvalid={errors.quality}>
                <CustomFormLabel>Quality</CustomFormLabel>
                <CustomInput
                  maxW="220px"
                  value={jobCard.quality}
                  onChange={(e) => setJobCard((prev) => ({ ...prev, quality: e.target.value }))}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: isReadOnly ? "#F7FAFC" : "transparent" }}
                />
              </FormControl>

              <FormControl isInvalid={errors.mill}>
                <CustomFormLabel>Mill</CustomFormLabel>
                <CustomInput
                  maxW="140px"
                  value={jobCard.mill}
                  onChange={(e) => setJobCard({ ...jobCard, mill: e.target.value })}
                  isReadOnly={isReadOnly}
                  style={{ height: "1.85rem", fontSize: "0.85rem", backgroundColor: isReadOnly ? "#F7FAFC" : "transparent" }}
                />
              </FormControl>
            </SimpleGrid>
          </GridItem>
        </Grid>

        <Box mt={8}>
          <PaperCutSelector
            value={jobCard.paperCut}
            patternId={jobCard.paperCutPattern}
            onChange={(val, patternId) => {
              if (jobCard.hasExtraSheet === "Yes" && (!jobCard.wastage || !String(jobCard.wastage).trim())) {
                setToggleError("Please enter the Extra Sheet value before selecting Paper Cut.");
                return;
              }
              setToggleError("");
              setJobCard({ ...jobCard, paperCut: val, paperCutPattern: patternId });
            }}
            isReadOnly={isReadOnly}
            error={errors.paperCut}
          />
        </Box>
      </Box>
    </SectionLayout>
  );
}

const CompactReadOnlyField = ({ value, minW, color, bg, border, textAlign, whiteSpace = "normal" }) => {
  const displayValue = Array.isArray(value) ? value.filter(Boolean).join(", ") : value;
  const computedTextAlign = textAlign || (!value || value === "-" ? "center" : "left");
  return (
    <Box minW={minW} px="4px" py="4px" bg={bg} border={border} whiteSpace={whiteSpace} overflowWrap={whiteSpace === "normal" ? "break-word" : "normal"} borderRadius="md">
      <Text fontSize="0.75rem" color={color} whiteSpace={whiteSpace} wordBreak={whiteSpace === "normal" ? "break-word" : "normal"} lineHeight="1.2" textAlign={computedTextAlign}>
        {displayValue}
      </Text>
    </Box>
  );
};

export default function JobCardForm({ id: propId, isReadOnly = false, onClose, salesOrderId, jobCardId: propJobCardId, triggerPrint = false, onPrintComplete }) {
  const { permission, isSuperAdmin } = useUser();
  const { id: paramId } = useParams();

  // Check if user has stock verification permission (uses jobcardgenerate_stock module)
  const canVerifyStock = permission?.includes('jobcardgenerate_stock_update');
  const id = propId || propJobCardId || paramId;
  const {
    navigate,
    errors, setErrors,
  } = useFormState({ propId, isReadOnly });
  const location = useLocation();
  const { showSuccess, showError } = useCustomToast();
  const printRef = useRef(null);
  const dateInputRef = useRef(null);
  const poDateInputRef = useRef(null);
  const [toggleError, setToggleError] = useState("");

  const jobCardPrintPageStyle = `
      @media print {
        @page { size: A4 portrait; margin: 0; }
      }
    `;

  const resolveInkIds = (ids = []) => {
    if (!Array.isArray(ids)) return [];
    const isMongoId = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val.trim());
    return ids
      .map((id) => {
        if (!id) return null;
        // Already a populated object with a name
        if (typeof id === "object" && id !== null && (id.materialName || id.PANTONENAME || id.name)) return id;
        const targetId = normalizeId(id);
        const cleanTarget = String(targetId || "").replace(/\s+/g, "").toLowerCase();

        const item = (inkAndChemicals || []).find((ink) => {
          const inkId = normalizeId(ink);
          const inkName = String(ink?.materialName || ink?.PANTONENAME || ink?.name || "").replace(/\s+/g, "").toLowerCase();
          return (inkId && inkId === targetId) || (cleanTarget && inkName === cleanTarget);
        });

        if (item) return item;
        // Fallback to string name only if it's NOT a raw MongoDB ObjectId
        const idStr = String(id).trim();
        if (idStr !== "" && !isMongoId(idStr)) return { materialName: idStr };
        return null;
      })
      .filter(Boolean);
  };

  const resolveCoatingIds = (ids = []) => {
    if (!Array.isArray(ids)) return [];
    return ids
      .map((id) => {
        if (!id) return null;
        if (typeof id === "object" && id !== null && (id.materialName || id.name)) return id;
        const targetId = normalizeId(id);
        const item = (coatings || []).find((c) => normalizeId(c) === targetId);
        if (item) return item;
        if (typeof id === "string" && id.trim() !== "" && !/^[a-f\d]{24}$/i.test(id.trim())) return { materialName: id };
        return null;
      })
      .filter(Boolean);
  };

  const [jobCard, setJobCard] = useState({
    date: "",
    jobCardNo: "",
    paperType: "",
    gsm: "",
    quality: "",
    mill: "",
    sheetSize: "",
    jobSheetQuantity: "",
    totalSheet: "",
    hasExtraSheet: "No",
    wastage: "",
    paperCut: "",
    jobSize: "",
    trimWaste: "",
    sheetQuantity: "",
    paperSheetQty: "",
    totalJobSheetQty: "",
    printingFrontSide: {
      colors: {},
      pantoneInkCodes: [],
      frontCoating: [],
      frontLamination: "",
      foilsFrontSide: "",
      foilsFrontSideDetails: "",
      spotUvFrontSide: "",
    },
    printingBackSide: {
      colors: {},
      pantoneInkCodes: [],
      backCoating: [],
      backLamination: "",
      foilsBackSide: "",
      foilsBackSideDetails: "",
      spotUvBackSide: "",
    },
    frontColours: 0,
    backColours: 0,
    frontPlates: 0,
    backPlates: 0,
    coatingFront: "",
    coatingBack: "",
    nvz: "No",
    nvzBack: "No",
    pesting: "No",
    pestingBack: "No",
    window: "No",
    windowBack: "No",
    backToBackPesting: "No",
    backToBackPestingBack: "No",
    salesOrderId: "",
    correctionRequired: "No",
    approval: "No",
    productInformation: [],
    artworkDetails: [],
    jobCardStatus: "pending",
    poDate: "",
    status: "1",
    // Stock verification fields
    stockVerifiedBy: null,
    stockVerifiedAt: null,
    stockRemarks: "",
    shortfallItems: [],
    // Material Requisition linkage (Phase 1)
    mrCreated: false,
    materialRequisitionId: null,
  });
  const [coatings, setCoatings] = useState([]);
  const [laminations, setLaminations] = useState([]);
  const [inkAndChemicals, setInkAndChemicals] = useState([]);
  const [paperItems, setPaperItems] = useState([]);
  const [allUsers, setAllUsers] = useState([]);
  // Shortfall items tab states
  const [selectedShortfallTypes, setSelectedShortfallTypes] = useState([]);
  const [activeShortfallTabIndex, setActiveShortfallTabIndex] = useState(0);
  const [formUpdated, setFormUpdated] = useState(false);
  const [initialJobCard, setInitialJobCard] = useState(null);
  const [jobSizeDimensions, setJobSizeDimensions] = useState({ length: "", width: "" });
  const [sheetSizeDimensions, setSheetSizeDimensions] = useState({ length: "", width: "" });

  const [isLaminationOpen, setIsLaminationOpen] = useState(false);
  const [isInkAndChemicalOpen, setIsInkAndChemicalOpen] = useState(false);
  const [isVerifyingStock, setIsVerifyingStock] = useState(false);
  const isDirty = initialJobCard ? !_.isEqual(jobCard, initialJobCard) : false;

  const updateProductField = (productIndex, side, field, value) => {
    setJobCard((prev) => {
      if (!prev.products) return prev;

      const updatedProducts = [...prev.products];
      updatedProducts[productIndex] = {
        ...updatedProducts[productIndex],
        [side]: {
          ...updatedProducts[productIndex][side],
          [field]: value,
        },
      };

      // Derive productInformation from updated products
      const updatedProductInfo = updatedProducts.map((p) => ({
        product: p.product || "",
        ups: p.ups || "",
        orderQty: p.orderQty || 0,
        artwork: p.artwork || "",
        soNumber: p.soNumber || "",
      }));

      return {
        ...prev,
        products: updatedProducts,
        productInformation: updatedProductInfo,
      };
    });
  };

  useEffect(() => {
    if (jobCard.sheetSize) {
      const parts = jobCard.sheetSize.toLowerCase().split("x");
      setSheetSizeDimensions({
        length: parts[0] || "",
        width: parts[1] || "",
      });
    }
  }, [jobCard.sheetSize]);

  // const handlePrint = () => {
  //   const screenArtwork = document.getElementById('screen-artwork-table');
  //   const printPage2 = document.querySelector('.print-page2');

  //   if (!printPage2) { window.print(); return; }

  //   // Remember where print-page2 lives so we can restore it
  //   const originalParent = printPage2.parentNode;
  //   const originalNextSibling = printPage2.nextSibling;

  //   // Inject a print-only <style> — only hide screen artwork & force page break on page 2
  //   // The existing Helmet @media print CSS already hides sidebar/topbar etc.
  //   const printStyle = document.createElement('style');
  //   printStyle.id = 'job-card-print-style';
  //   printStyle.media = 'print';
  //   printStyle.textContent = `
  //     #screen-artwork-table { display: none !important; }
  //     .print-page2 {
  //       display: block !important;
  //       page-break-before: always !important;
  //       break-before: page !important;
  //       box-sizing: border-box !important;
  //       width: 100% !important;
  //       max-width: 190mm !important;
  //       padding: 8mm !important;
  //       margin: 0 !important;
  //     }
  //     .print-page2 table {
  //       width: 100% !important;
  //       table-layout: fixed !important;
  //     }
  //     .print-page2 th,
  //     .print-page2 td {
  //       word-wrap: break-word !important;
  //       overflow-wrap: break-word !important;
  //     }
  //   `;
  //   document.head.appendChild(printStyle);

  //   // Move print-page2 to body level so page-break-before works reliably
  //   printPage2.style.setProperty('display', 'block', 'important');
  //   document.body.appendChild(printPage2);

  //   // Hide the screen-only artwork section
  //   if (screenArtwork) screenArtwork.style.setProperty('display', 'none', 'important');

  //   // Print
  //   window.print();

  //   // --- RESTORE ---
  //   // Move print-page2 back to its original position
  //   originalParent.insertBefore(printPage2, originalNextSibling);
  //   printPage2.style.removeProperty('display');

  //   // Restore screen artwork
  //   if (screenArtwork) screenArtwork.style.removeProperty('display');

  //   // Remove the temporary style tag
  //   const tmp = document.getElementById('job-card-print-style');
  //   if (tmp) tmp.remove();
  // };



  const handlePrint = () => {
    window.print();
  };

  const handleDownloadProductProcess = async () => {
    try {
      const getCoatingName = (id) => {
        if (!id || id === "-") return null;
        if (typeof id === "object" && id.name) return id.name;
        const found = (coatings || []).find((c) => c._id === id || c.id === id);
        return found ? (found.name || found.materialName) : String(id);
      };

      const getLaminationName = (val) => {
        if (!val || val === "-") return null;
        if (typeof val === "object" && val.name) return val.name;
        const found = (laminations || []).find((l) => l._id === val || l.id === val);
        return found ? (found.name || found.materialName) : String(val);
      };

      const normalizeNvzList = (value) => {
        if (Array.isArray(value)) return value.map(v => String(v || "").trim()).filter(Boolean);
        if (typeof value === "string") return value.split(",").map(v => v.trim()).filter(Boolean);
        return [];
      };

      const resolveNvzList = (value, otherValue) => {
        const customOther = String(otherValue || "").trim();
        const values = normalizeNvzList(value);
        return values.map(option => {
          const normalized = String(option || "").trim().toLowerCase();
          if (normalized === "other") return customOther ? `Other (${customOther})` : option;
          return option;
        }).filter(Boolean);
      };

      const isRelevantNvzOption = (option) => {
        const normalized = String(option || "").toLowerCase().replace(/\s+/g, " ").trim();
        if (!normalized || normalized === "-" || normalized === "not selected" || normalized === "no") return false;
        return normalized !== "other";
      };

      const getRelevantNvzList = (value, otherValue) =>
        resolveNvzList(value, otherValue).filter(isRelevantNvzOption);

      const getFoilDisplay = (val, details, fallbackVal, fallbackDetails) => {
        const finalVal = val || fallbackVal;
        const finalDetails = (details && details.length > 0) ? details : fallbackDetails;
        if (!finalVal || finalVal === "-" || String(finalVal).toLowerCase() === "no") return "";
        if (String(finalVal).toLowerCase() === "yes") {
          if (Array.isArray(finalDetails)) return finalDetails.join(", ");
          if (typeof finalDetails === "string" && finalDetails.trim()) return finalDetails;
          return "Yes";
        }
        if (typeof finalVal === "string") return finalVal;
        return "";
      };

      const formatFinishingHTML = (frontVal, backVal, resolver, label) => {
        const renderSide = (sideLabel, val) => {
          if (!val || val === "-" || (Array.isArray(val) && val.length === 0)) return "";
          const list = Array.isArray(val) ? val : [val];
          const names = list.map(resolver).filter(Boolean);
          if (names.length === 0) return "";
          return `
            <div style="margin-bottom: 5px; display: flex; align-items: center; gap: 6px;">
              <span class="side-badge">${sideLabel}</span>
              <span style="font-size: 11px; font-weight: 800; color: #000000;">${names.join(", ")}</span>
            </div>
          `;
        };
        const frontHtml = renderSide("F", frontVal);
        const backHtml = renderSide("B", backVal);
        if (!frontHtml && !backHtml) return `<div class="no-data">No ${label} Specified</div>`;
        return `<div style="display: flex; flex-direction: column; gap: 2px;">${frontHtml}${backHtml}</div>`;
      };

      const formatFoilsHTML = (frontText, backText) => {
        const renderSide = (sideLabel, foilText) => {
          if (!foilText || foilText === "-") return "";
          const items = foilText.split(",").map(i => i.trim()).filter(Boolean);
          if (items.length === 0) return "";
          return `
            <div style="margin-bottom: 5px; display: flex; align-items: center; gap: 6px;">
              <span class="side-badge">${sideLabel}</span>
              <span style="font-size: 11px; font-weight: 800; color: #000000;">${items.join(", ")}</span>
            </div>
          `;
        };
        const frontHtml = renderSide("F", frontText);
        const backHtml = renderSide("B", backText);
        if (!frontHtml && !backHtml) return `<div class="no-data">No Foils Specified</div>`;
        return `<div style="display: flex; flex-direction: column; gap: 2px;">${frontHtml}${backHtml}</div>`;
      };

      const formatPrintingHTML = (frontColors, frontPantones, backColors, backPantones) => {
        const renderSide = (sideLabel, colors, pantones) => {
          const processColors = [];
          if (colors?.c) processColors.push("<span class='cmyk-circle' style='background:#00aeef;'>C</span>");
          if (colors?.m) processColors.push("<span class='cmyk-circle' style='background:#ec008c;'>M</span>");
          if (colors?.y) processColors.push("<span class='cmyk-circle' style='background:#fff200; color:#000;'>Y</span>");
          if (colors?.k) processColors.push("<span class='cmyk-circle' style='background:#231f20;'>K</span>");

          const pArr = Array.isArray(pantones) ? pantones : (pantones ? [pantones] : []);
          const resolvedInks = resolveInkIds(pArr);
          const pantoneNames = resolvedInks.map(ink => ink?.materialName || ink?.PANTONENAME || ink?.name || String(ink)).filter(Boolean);

          if (processColors.length === 0 && pantoneNames.length === 0) return "";

          return `
            <div class="print-side-block">
              <div class="side-tag">${sideLabel}</div>
              <div style="display:flex; align-items:center; gap:4px; margin-bottom: 4px;">
                ${processColors.length > 0 ? `<div style="display:flex; gap:3px;">${processColors.join("")}</div>` : `<span style="font-size:10px; color:#718096; font-style:italic;">No Process Colors</span>`}
              </div>
              ${pantoneNames.length > 0 ? `
                <div style="margin-top:4px;">
                  <div style="font-size:8px; font-weight:900; color:#4a5568; text-transform:uppercase; letter-spacing:0.3px; margin-bottom: 2px;">Pantones</div>
                  <div style="display:flex; flex-wrap:wrap; gap:3px;">
                    ${pantoneNames.map(p => `<span class="pantone-pill">${p}</span>`).join("")}
                  </div>
                </div>
              ` : ""}
            </div>
          `;
        };

        const frontHtml = renderSide("FRONT SIDE", frontColors, frontPantones);
        const backHtml = renderSide("BACK SIDE", backColors, backPantones);

        if (!frontHtml && !backHtml) return `<div class="no-data">No Printing Colors Specified</div>`;

        return `
          <div style="display: flex; gap: 12px;">
            ${frontHtml ? `<div style="flex: 1; min-width: 0;">${frontHtml}</div>` : ""}
            ${backHtml ? `<div style="flex: 1; min-width: 0;">${backHtml}</div>` : ""}
          </div>
        `;
      };

      const formatPostPressHTML = (row, salesOrder, artDoc) => {
        const getPostPressVal = (rowVal, fallbackVal) => {
          const finalVal = rowVal || fallbackVal;
          if (!finalVal || String(finalVal).toLowerCase() === "no" || finalVal === "-") return "";
          return finalVal;
        };

        const postPress = [];
        const dieCutVal = getPostPressVal(row.dieCut, salesOrder?.dieCut || artDoc?.dieCut);
        if (dieCutVal) postPress.push(`<span class="post-press-tag">Die Cut: ${dieCutVal}</span>`);

        const embossVal = getPostPressVal(row.emboss, salesOrder?.emboss || artDoc?.emboss);
        if (embossVal) postPress.push(`<span class="post-press-tag">Emboss: ${embossVal}</span>`);

        const gluingVal = getPostPressVal(row.pesting, salesOrder?.pesting || salesOrder?.pasting || artDoc?.pesting);
        if (gluingVal) postPress.push(`<span class="post-press-tag">Gluing: ${gluingVal}</span>`);

        const b2bPestVal = getPostPressVal(row.backToBackPesting, salesOrder?.backToBackPesting || artDoc?.backToBackPesting);
        if (b2bPestVal) postPress.push(`<span class="post-press-tag">B2B Pest: ${b2bPestVal}</span>`);

        const windowPestVal = getPostPressVal(row.windowPesting, salesOrder?.windowPesting || salesOrder?.windowPasting || artDoc?.windowPesting);
        if (windowPestVal) postPress.push(`<span class="post-press-tag">Window Pest: ${windowPestVal}</span>`);

        const bindingVal = getPostPressVal(row.binding, salesOrder?.binding || artDoc?.binding);
        if (bindingVal) postPress.push(`<span class="post-press-tag">Binding: ${bindingVal}</span>`);

        const cuttingVal = getPostPressVal(row.cutting, salesOrder?.cutting || artDoc?.cutting);
        if (cuttingVal) postPress.push(`<span class="post-press-tag">Cutting: ${cuttingVal}</span>`);

        const foldingVal = getPostPressVal(row.folding, salesOrder?.folding || artDoc?.folding);
        if (foldingVal) postPress.push(`<span class="post-press-tag">Folding: ${foldingVal}</span>`);

        if (postPress.length === 0) return `<div class="no-data">No Post-Press Operations Specified</div>`;
        return `<div class="post-press-container">${postPress.join("")}</div>`;
      };

      // ── Fetch Full Job Sheet Data ──
      const jobSheetId = typeof jobCard?.jobCardNo === "object" ? jobCard.jobCardNo._id : jobCard?.jobCardNo;
      if (!jobSheetId) {
        showError("Print Failed", "No Job Sheet linked to this Job Card.");
        return;
      }
      const serverUrl = import.meta.env.VITE_SERVER_URL;
      const response = await fetch(`${serverUrl}/job-sheet-preparation/${jobSheetId}?populate=paperType,category&status=all`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("admin_accessToken")}` }
      });
      if (!response.ok) throw new Error("Failed to fetch job sheet data");
      const jobSheetResp = await response.json();
      const sheetData = jobSheetResp.data;

      // Determine if at least one row has box style or NVZ values to display the STYLE & NVZ column
      const hasAnyStyleOrNvz = (sheetData?.artWorkDetails || []).some(row => {
        const artDoc = (sheetData?.artWork || []).find(a =>
          a._id?.toString() === row.artWorkId?.toString() ||
          a._id?.toString() === row.artWorkId?._id?.toString() ||
          a.artWorkNumber === row.artWorkNo ||
          a.artWorkNo === row.artWorkNo
        );
        const salesOrder = artDoc?.salesOrderBookingId;
        const boxStyle = row.boxStyle || salesOrder?.boxStyle || artDoc?.boxStyle || "";
        const rawNvz = row.nvz;
        const rawOtherNvz = row.otherNvz;
        const nvzValues = getRelevantNvzList(rawNvz, rawOtherNvz);
        return (boxStyle && boxStyle !== "-") || nvzValues.length > 0;
      });

      // Helper to clean up value displays
      const cleanVal = (v) => {
        if (!v || v === "-" || String(v).toLowerCase() === "no") return "-";
        return v;
      };

      let showDieCutColumn = false;
      let showB2bPestingColumn = false;
      let showBindingColumn = false;

      (sheetData?.artWorkDetails || []).forEach(row => {
        const artDoc = (sheetData?.artWork || []).find(a =>
          a._id?.toString() === row.artWorkId?.toString() ||
          a._id?.toString() === row.artWorkId?._id?.toString() ||
          a.artWorkNumber === row.artWorkNo ||
          a.artWorkNo === row.artWorkNo
        );
        const salesOrder = artDoc?.salesOrderBookingId;
        const dieCut = cleanVal(row.dieCut || salesOrder?.dieCut || artDoc?.dieCut);
        const b2bPest = cleanVal(row.backToBackPesting || salesOrder?.backToBackPesting || salesOrder?.backToBackPasting || artDoc?.backToBackPesting || artDoc?.backToBackPasting);
        const binding = cleanVal(row.binding || salesOrder?.binding || artDoc?.binding);
        if (dieCut !== "-") showDieCutColumn = true;
        if (b2bPest !== "-") showB2bPestingColumn = true;
        if (binding !== "-") showBindingColumn = true;
      });

      // Construct table rows HTML from the Job Sheet's artwork details
      let tableRowsHtml = "";

      (sheetData?.artWorkDetails || []).forEach(row => {
        // Resolve references dynamically from sheetData.artWork
        const artDoc = (sheetData?.artWork || []).find(a =>
          a._id?.toString() === row.artWorkId?.toString() ||
          a._id?.toString() === row.artWorkId?._id?.toString() ||
          a.artWorkNumber === row.artWorkNo ||
          a.artWorkNo === row.artWorkNo
        );
        const salesOrder = artDoc?.salesOrderBookingId;

        const sobNo = row.sobNo || salesOrder?.sobNo || artDoc?.sobNo || "-";
        const poNo = row.poNo || salesOrder?.poNo || artDoc?.poNo || "-";
        const productName = row.productName || artDoc?.productName || "-";

        // Resolve colors and pantone inks
        const frontPrintColors = row.colors?.front || row.printingFrontSide?.colors || salesOrder?.printingFrontSide?.colors || artDoc?.printingFrontSide?.colors;
        const frontPantoneCodes = row.frontPantoneInkCode || row.printingFrontSide?.pantoneInkCodes || salesOrder?.printingFrontSide?.pantoneInkCodes || artDoc?.printingFrontSide?.pantoneInkCodes;

        const backPrintColors = row.colors?.back || row.printingBackSide?.colors || salesOrder?.printingBackSide?.colors || artDoc?.printingBackSide?.colors;
        const backPantoneCodes = row.backPantoneInkCode || row.printingBackSide?.pantoneInkCodes || salesOrder?.printingBackSide?.pantoneInkCodes || artDoc?.printingBackSide?.pantoneInkCodes;

        // Determine active CMYK process colors string
        const getActiveCmykStr = (colors) => {
          if (!colors) return "";
          const activeParts = [];
          if (colors.c) activeParts.push("C");
          if (colors.m) activeParts.push("M");
          if (colors.y) activeParts.push("Y");
          if (colors.k) activeParts.push("K");
          if (activeParts.length === 4) return "CMYK";
          return activeParts.join("");
        };

        const frontCmykStr = getActiveCmykStr(frontPrintColors);
        const backCmykStr = getActiveCmykStr(backPrintColors);

        // Resolve Pantone names
        let frontPantoneNames = [];
        if (frontPantoneCodes) {
          const pArr = Array.isArray(frontPantoneCodes) ? frontPantoneCodes : [frontPantoneCodes];
          const resolved = resolveInkIds(pArr);
          frontPantoneNames = resolved.map(ink => ink?.materialName || ink?.PANTONENAME || ink?.name || String(ink)).filter(Boolean);
        }

        let backPantoneNames = [];
        if (backPantoneCodes) {
          const pArr = Array.isArray(backPantoneCodes) ? backPantoneCodes : [backPantoneCodes];
          const resolved = resolveInkIds(pArr);
          backPantoneNames = resolved.map(ink => ink?.materialName || ink?.PANTONENAME || ink?.name || String(ink)).filter(Boolean);
        }

        const frontPrintStr = [frontCmykStr, ...frontPantoneNames].filter(Boolean).join(" + ");
        const backPrintStr = [backCmykStr, ...backPantoneNames].filter(Boolean).join(" + ");

        // Resolve coatings
        const frontCoatingVal = row.frontCoating || row.front?.frontCoating || row.printingFrontSide?.frontCoating || salesOrder?.frontCoating || salesOrder?.printingFrontSide?.coatingIds || salesOrder?.printingFrontSide?.coating || artDoc?.printingFrontSide?.coatingIds;
        const backCoatingVal = row.backCoating || row.back?.backCoating || row.printingBackSide?.backCoating || salesOrder?.backCoating || salesOrder?.printingBackSide?.coatingIds || salesOrder?.printingBackSide?.coating || artDoc?.printingBackSide?.coatingIds;

        const hasProcessValue = (val) => {
          if (!val) return false;
          if (Array.isArray(val)) {
            return val.length > 0 && val.some((v) => {
              if (!v) return false;
              const s = String(v).trim().toLowerCase();
              return s !== "" && s !== "-" && s !== "no" && s !== "notselected" && s !== "not selected";
            });
          }
          const s = String(val).trim().toLowerCase();
          return s !== "" && s !== "-" && s !== "no" && s !== "notselected" && s !== "not selected";
        };

        // Resolve laminations
        const frontLaminationVal = hasProcessValue(row.frontLamination)
          ? row.frontLamination
          : hasProcessValue(row.printingFrontSide?.frontLamination)
            ? row.printingFrontSide.frontLamination
            : hasProcessValue(row.printingFrontSide?.lamination)
              ? row.printingFrontSide.lamination
              : hasProcessValue(salesOrder?.frontLamination)
                ? salesOrder.frontLamination
                : hasProcessValue(artDoc?.frontLamination)
                  ? artDoc.frontLamination
                  : (sheetData?.frontLamination || "-");

        const backLaminationVal = hasProcessValue(row.backLamination)
          ? row.backLamination
          : hasProcessValue(row.printingBackSide?.backLamination)
            ? row.printingBackSide.backLamination
            : hasProcessValue(row.printingBackSide?.lamination)
              ? row.printingBackSide.lamination
              : hasProcessValue(salesOrder?.backLamination)
                ? salesOrder.backLamination
                : hasProcessValue(artDoc?.backLamination)
                  ? artDoc.backLamination
                  : (sheetData?.backLamination || "-");

        // Resolve spot UV
        const fUv = row.frontUv || row.front?.frontUv || row.printingFrontSide?.frontUv || salesOrder?.spotUvFrontSide || salesOrder?.frontUv;
        const bUv = row.backUv || row.back?.backUv || row.printingBackSide?.backUv || salesOrder?.spotUvBackSide || salesOrder?.backUv;

        // Resolve Foils details
        const frontFoilText = getFoilDisplay(
          row.frontFoils,
          row.frontFoilsDetails,
          salesOrder?.foilsFrontSide || salesOrder?.frontFoils,
          salesOrder?.foilsFrontSideDetails || salesOrder?.frontFoilsDetails
        );
        const backFoilText = getFoilDisplay(
          row.backFoils,
          row.backFoilsDetails,
          salesOrder?.foilsBackSide || salesOrder?.backFoils,
          salesOrder?.foilsBackSideDetails || salesOrder?.backFoilsDetails
        );

        // Build finishing lists
        const getFinishingList = (coatingVal, laminationVal, uvVal, foilVal) => {
          const list = [];
          if (coatingVal && coatingVal !== "-") {
            const coatingsArr = Array.isArray(coatingVal) ? coatingVal : [coatingVal];
            const coatingNames = coatingsArr.map(getCoatingName).filter(Boolean);
            list.push(...coatingNames);
          }
          if (laminationVal && laminationVal !== "-") {
            const lamArr = Array.isArray(laminationVal) ? laminationVal : [laminationVal];
            const lamNames = lamArr.map(getLaminationName).filter(Boolean);
            list.push(...lamNames);
          }
          if (foilVal && foilVal !== "-" && String(foilVal).toLowerCase() !== "no") {
            list.push(foilVal);
          }
          if (uvVal && uvVal !== "-" && String(uvVal).toLowerCase() !== "no") {
            list.push(String(uvVal).toLowerCase() === "yes" ? "Spot UV" : uvVal);
          }
          return list.filter(Boolean);
        };

        const frontFinishingList = getFinishingList(frontCoatingVal, frontLaminationVal, fUv, frontFoilText);
        const backFinishingList = getFinishingList(backCoatingVal, backLaminationVal, bUv, backFoilText);

        const frontFinishingHtml = frontFinishingList.length > 0
          ? `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:4px;">
              ${frontFinishingList.map(item => `<span class="finish-box">${item}</span>`).join("")}
             </div>`
          : `<div style="font-size:10px; color:#666; font-style:italic;">-</div>`;

        const backFinishingHtml = backFinishingList.length > 0
          ? `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:4px;">
              ${backFinishingList.map(item => `<span class="finish-box">${item}</span>`).join("")}
             </div>`
          : `<div style="font-size:10px; color:#666; font-style:italic;">-</div>`;

        // Resolve post press fields
        const dieCut = cleanVal(row.dieCut || salesOrder?.dieCut || artDoc?.dieCut);
        const b2bPest = cleanVal(row.backToBackPesting || salesOrder?.backToBackPesting || salesOrder?.backToBackPasting || artDoc?.backToBackPesting || artDoc?.backToBackPasting);
        const emboss = cleanVal(row.emboss || salesOrder?.emboss || artDoc?.emboss);
        const pesting = cleanVal(row.pesting || salesOrder?.pesting || salesOrder?.pasting || artDoc?.pesting);
        const windowPesting = cleanVal(row.windowPesting || salesOrder?.windowPesting || salesOrder?.windowPasting || artDoc?.windowPesting);
        const binding = cleanVal(row.binding || salesOrder?.binding || artDoc?.binding);

        // Resolve NVZ
        const nvzValues = getRelevantNvzList(row.nvz, row.otherNvz);
        const nvz = nvzValues.length > 0 ? nvzValues.join(" + ") : "-";

        // Batches mapping
        const batches = row.artWorkBatches?.length > 0 ? row.artWorkBatches : [{
          ups: row.ups, batchName: "-", orderQty: row.orderQuantity || 0, productionQty: row.productionQty || 0
        }];

        const N = batches.length;
        batches.forEach((b, batchIndex) => {
          const ord = Number(b.orderQty || b.orderQuantity || 0);
          const prod = Number(b.productionQty || 0);

          if (batchIndex === 0) {
            tableRowsHtml += `
              <tr>
                <td rowspan="${N}" style="font-weight:700; white-space:nowrap; text-align:center;">${sobNo}</td>
                <td rowspan="${N}" style="font-weight:800; min-width:140px;">
                  <div style="font-size:12px; line-height:1.3; color:#000;">${productName}</div>
                  <div style="font-size:10px; font-weight:600; color:#555555; margin-top:4px;">[PO NO. : ${poNo}]</div>
                </td>
                <td style="text-align:center; font-weight:700;">${b.ups || "-"}</td>
                <td style="text-align:center; font-weight:700; white-space:nowrap;">${b.batchName || "-"}</td>
                <td style="text-align:right; font-weight:700; white-space:nowrap;">${ord.toLocaleString('en-IN')}</td>
                <td style="text-align:right; font-weight:700; white-space:nowrap;">${prod.toLocaleString('en-IN')}</td>
                <td rowspan="${N}" class="process-cell">
                  <div style="font-weight:800; color:#000; font-size:12px; margin-bottom:3px;">${frontPrintStr || "-"}</div>
                  <div>${frontFinishingHtml}</div>
                </td>
                <td rowspan="${N}" class="process-cell">
                  <div style="font-weight:800; color:#000; font-size:12px; margin-bottom:3px;">${backPrintStr || "-"}</div>
                  <div>${backFinishingHtml}</div>
                </td>
                ${showDieCutColumn ? `<td rowspan="${N}" style="text-align:center; font-weight:600;">${dieCut}</td>` : ""}
                ${showB2bPestingColumn ? `<td rowspan="${N}" style="text-align:center; font-weight:600;">${b2bPest}</td>` : ""}
                <td rowspan="${N}" style="text-align:center; font-weight:600;">${emboss}</td>
                <td rowspan="${N}" style="text-align:center; font-weight:600;">${pesting}</td>
                <td rowspan="${N}" style="text-align:center; font-weight:600;">${nvz}</td>
                <td rowspan="${N}" style="text-align:center; font-weight:600;">${windowPesting}</td>
                ${showBindingColumn ? `<td rowspan="${N}" style="text-align:center; font-weight:600;">${binding}</td>` : ""}
              </tr>
            `;
          } else {
            tableRowsHtml += `
              <tr>
                <td style="text-align:center; font-weight:700;">${b.ups || "-"}</td>
                <td style="text-align:center; font-weight:700; white-space:nowrap;">${b.batchName || "-"}</td>
                <td style="text-align:right; font-weight:700; white-space:nowrap;">${ord.toLocaleString('en-IN')}</td>
                <td style="text-align:right; font-weight:700; white-space:nowrap;">${prod.toLocaleString('en-IN')}</td>
              </tr>
            `;
          }
        });
      });

      // Logo handling
      let base64Logo = `${window.location.origin}${defaultLogo}`;
      if (defaultLogo.endsWith('.svg')) {
        try {
          const res = await fetch(base64Logo);
          const svgText = await res.text();
          base64Logo = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
        } catch (e) {
          console.error("Failed to load SVG logo for print", e);
        }
      }

      const resolvedDate = (() => {
        const now = new Date();
        const dd = String(now.getDate()).padStart(2, "0");
        const mm = String(now.getMonth() + 1).padStart(2, "0");
        const yyyy = now.getFullYear();
        return `${dd}/${mm}/${yyyy}`;
      })();

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <title>ProductWiseProcessReport</title>
          <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
          <style>
            * { box-sizing: border-box; letter-spacing: 0.1px; }
            body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 10px; color: #000000; background: white; -webkit-print-color-adjust: exact; }
            .header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #000000; padding-bottom: 5px; margin-bottom: 10px; }
            .logo { max-height: 32px; }
            .title { font-size: 18px; font-weight: 800; margin: 0; color: #000000; text-transform: uppercase; letter-spacing: 0.5px; }
            
            .metadata-bar { display: flex; justify-content: space-between; gap: 15px; margin-bottom: 10px; }
            .meta-item { display: flex; align-items: center; gap: 6px; }
            .meta-label { font-size: 11px; font-weight: 700; color: #444444; text-transform: uppercase; }
            .meta-value { font-size: 12px; font-weight: 800; color: #000000; border: 1.5px solid #000000; padding: 2px 8px; border-radius: 3px; background: #ffffff; }

            /* Process Table */
            .process-table {
              width: 100%;
              border-collapse: collapse;
              margin-top: 5px;
            }
            .process-table th {
              border: 1.5px solid #000000;
              padding: 6px 4px;
              font-size: 11px;
              font-weight: 900;
              text-transform: uppercase;
              text-align: center;
              background-color: #f3f4f6;
              color: #000000;
            }
            .process-table td {
              border: 1.5px solid #000000;
              padding: 6px 5px;
              font-size: 11.5px;
              color: #000000;
              vertical-align: middle;
            }
            .process-cell {
              vertical-align: top;
              text-align: left;
            }
            
            .finish-box {
              display: inline-block;
              border: 1.5px solid #000000;
              padding: 2px 6px;
              border-radius: 3px;
              background: #ffffff;
              font-size: 10px;
              font-weight: 800;
              color: #000000;
              white-space: nowrap;
              margin-right: 3px;
              margin-bottom: 3px;
              text-transform: capitalize;
            }
            
            @media print {
              @page { size: A4 landscape; margin: 5mm; }
              body { padding: 0; }
              .process-table th { background-color: #f3f4f6 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            }
          </style>
        </head>
        <body>
          <div class="header">
            <img src="${base64Logo}" alt="Logo" class="logo" />
            <h1 class="title">Job Card Product-wise Process</h1>
          </div>
          
          <div class="metadata-bar">
            <div class="meta-item">
              <span class="meta-label">Job Card No:</span>
              <span class="meta-value">${sheetData?.jobCardNo || "-"}</span>
            </div>
            <div class="meta-item">
              <span class="meta-label">Date:</span>
              <span class="meta-value">${resolvedDate}</span>
            </div>
          </div>

          <table class="process-table">
            <thead>
              <tr>
                <th>SOB</th>
                <th style="min-width: 140px;">Product Name</th>
                <th>UPS</th>
                <th>B. No.</th>
                <th>Order Quantity</th>
                <th>Production Quantity</th>
                <th>Front Process</th>
                <th>Back Process</th>
                ${showDieCutColumn ? `<th>Die Cut</th>` : ""}
                ${showB2bPestingColumn ? `<th>B2B Pesting</th>` : ""}
                <th>Emboss</th>
                <th>Pesting</th>
                <th>NVZ</th>
                <th>Window Pesting</th>
                ${showBindingColumn ? `<th>Binding</th>` : ""}
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
        </body>
        </html>
      `;

      // Create an invisible iframe
      const iframe = document.createElement("iframe");
      iframe.style.position = "absolute";
      iframe.style.top = "-9999px";
      iframe.style.left = "-9999px";
      iframe.style.width = "1024px";
      iframe.style.height = "768px";
      iframe.style.border = "none";

      // Register onload trigger before appending or writing to document
      let printTriggered = false;
      iframe.onload = () => {
        if (printTriggered) return;
        printTriggered = true;

        const iframeWin = iframe.contentWindow;
        const iframeDoc = iframeWin.document;

        // Use fonts.ready promise if available, otherwise just use timeout
        const fontsPromise = iframeDoc.fonts ? iframeDoc.fonts.ready : Promise.resolve();

        const triggerPrint = () => {
          const originalTitle = document.title;
          document.title = "ProductWiseProcessReport";

          // Give browser 150ms to sync the new title to the native print dialog
          setTimeout(() => {
            iframeWin.focus();
            iframeWin.print();

            // print() blocks the thread. Restore title immediately once dialog closes.
            document.title = originalTitle;

            // Cleanup iframe
            setTimeout(() => {
              if (document.body.contains(iframe)) {
                document.body.removeChild(iframe);
              }
            }, 500);
          }, 150);
        };

        fontsPromise.then(() => {
          // Wait 500ms for fonts to actually render in the iframe
          setTimeout(triggerPrint, 500);
        }).catch((err) => {
          console.error("Font loading failed inside print iframe:", err);
          setTimeout(triggerPrint, 500);
        });
      };

      document.body.appendChild(iframe);

      const doc = iframe.contentWindow.document;
      doc.open();
      doc.write(htmlContent);
      doc.close();

    } catch (error) {
      console.error("Print generation failed:", error);
      showError("Print Failed", "Unable to generate the product-wise process document.");
    }
  };

  // useEffect(() => {
  //   const fetchSalesOrderData = async () => {
  //     try {
  //       const response = await GETBYIDSALESORDERBOOKING(salesOrderId);
  //       if (response.status) {
  //         const soData = response.data.data;

  //         // Map the sales order booking data into the Job Card product structure
  //         const products =
  //           soData.products?.map((soProduct) => ({
  //             front: {
  //               frontCoating: soProduct.frontCoating || [],
  //               frontLamination: soProduct.frontLamination || "",
  //               foilsFrontSide: soProduct.foilsFrontSide || "No",
  //               spotUvFrontSide: soProduct.spotUvFrontSide || "No",
  //               corrugation: soProduct.corrugation || "No",
  //               pasting: soProduct.pesting || "",
  //               b2bPasting: soProduct.backToBackPesting || "No",
  //               emboss: soProduct.emboss || "No",
  //             },
  //             back: {
  //               backCoating: soProduct.backCoating || [],
  //               backLamination: soProduct.backLamination || "",
  //               foilsBackSide: soProduct.foilsBackSide || "No",
  //               spotUvBackSide: soProduct.spotUvBackSide || "No",
  //               corrugation: soProduct.corrugation || "No",
  //               pasting: soProduct.pasting || "",
  //               b2bPasting: soProduct.backToBackPasting || "No",
  //               emboss: soProduct.emboss || "No",
  //             },
  //           })) || [];

  //         // Map product information
  //         const productInfo =
  //           soData.batches?.map((batch, index) => ({
  //             product: soData.product?.name || "",
  //             ups: batch.ups || "",
  //             orderQty: batch.quantity || 0,
  //             artwork: soData.artWork || "",
  //             soNumber: soData.sobNo || "",
  //           })) || [];

  //         setJobCard((prev) => ({
  //           ...prev,
  //           // Prefill GSM
  //           gsm: soData.gsm || "",

  //           // Prefill Job Sheet Quality
  //           quality: soData.quality || "",

  //           // Prefill Total Sheet (you might calculate this based on jobSheetQuantity + wastage)
  //           totalSheet: soData.totalSheet || "",

  //           // Prefill Printing Front Side
  //           printingFrontSide: {
  //             colors: {
  //               c: soData.printingFrontSide?.colors?.c || false,
  //               m: soData.printingFrontSide?.colors?.m || false,
  //               y: soData.printingFrontSide?.colors?.y || false,
  //               k: soData.printingFrontSide?.colors?.k || false,
  //               pantone: soData.printingFrontSide?.colors?.pantone || false,
  //             },
  //             pantoneInkCodes: soData.printingFrontSide?.pantoneInkCodes || [],
  //             frontCoating: soData.frontCoating || [],
  //             frontLamination: soData.frontLamination || "",
  //             foilsFrontSide: soData.foilsFrontSide || "No",
  //             foilsFrontSideDetails: soData.foilsFrontSideDetails || "",
  //             spotUvFrontSide: soData.spotUvFrontSide || "No",
  //           },

  //           // Prefill Printing Back Side
  //           printingBackSide: {
  //             colors: {
  //               c: soData.printingBackSide?.colors?.c || false,
  //               m: soData.printingBackSide?.colors?.m || false,
  //               y: soData.printingBackSide?.colors?.y || false,
  //               k: soData.printingBackSide?.colors?.k || false,
  //               pantone: soData.printingBackSide?.colors?.pantone || false,
  //             },
  //             pantoneInkCodes: soData.printingBackSide?.pantoneInkCodes || [],
  //             backCoating: soData.backCoating || [],
  //             backLamination: soData.backLamination || "",
  //             foilsBackSide: soData.foilsBackSide || "No",
  //             foilsBackSideDetails: soData.foilsBackSideDetails || "",
  //             spotUvBackSide: soData.spotUvBackSide || "No",
  //           },

  //           // Prefill Product Information
  //           productInformation: productInfo,

  //           // Include products array
  //           products: products,

  //           // Other fields from sales order
  //           paperType: soData.paperType || "",
  //           salesOrderId: salesOrderId,
  //         }));
  //       }
  //     } catch (error) {
  //       console.error("Error fetching sales order data:", error);
  //     }
  //   };

  //   if (salesOrderId) {
  //     fetchSalesOrderData();
  //   }
  // }, [salesOrderId]);

  useEffect(() => {
    const fetchJobCardDetails = async () => {
      if (!id) return;

      try {
        const fullPopulate = encodeURIComponent(JSON.stringify([
          { path: 'jobCardNo', status: 'all' },
          { path: 'paperType', status: 'all' },
          { path: 'category', status: 'all' },
          { path: 'jobCardNo.category', status: 'all' },
          { path: 'jobCardNo.paperType', status: 'all' },
          { path: 'jobCardNo.artWork', status: 'all' },
          { path: 'jobCardNo.artWork.paperType', status: 'all' },
          { path: 'jobCardNo.artWork.salesOrderBookingId', status: 'all' },
          { path: 'jobCardNo.artWork.salesOrderBookingId.paperType', status: 'all' },
          { path: 'jobCardNo.artWork.salesOrderBookingId.orderReceivedId', status: 'all' },
          { path: 'jobCardNo.artWork.salesOrderBookingId.orderReceivedId.paperType', status: 'all' },
          { path: 'artWorkDetails.frontPantoneInkCode', status: 'all' },
          { path: 'artWorkDetails.backPantoneInkCode', status: 'all' },
          { path: 'artWorkDetails.frontCoating', status: 'all' },
          { path: 'artWorkDetails.backCoating', status: 'all' },
          { path: 'jobCardNo.artWorkDetails', status: 'all' },
          { path: 'jobCardNo.artWorkDetails.frontPantoneInkCode', status: 'all' },
          { path: 'jobCardNo.artWorkDetails.backPantoneInkCode', status: 'all' },
          { path: 'jobCardNo.artWorkDetails.frontCoating', status: 'all' },
          { path: 'jobCardNo.artWorkDetails.backCoating', status: 'all' },
          { path: 'printingFrontSide.pantoneInkCodes', status: 'all' },
          { path: 'printingBackSide.pantoneInkCodes', status: 'all' },
          { path: 'stockVerifiedBy', select: 'name userName email', status: 'all' },
          { path: 'createdBy', select: 'name userName email', status: 'all' }
        ]));

        const response = await apiClient.get(`/job-card-generate/${id}?populate=${fullPopulate}&status=all`);
        if (!response.status) return;

        const jobCardData = response.data || {};
        const jobSheetData = jobCardData.jobCardNo || {};

        const artworkDetails = (jobCardData.artWorkDetails && jobCardData.artWorkDetails.length > 0)
          ? jobCardData.artWorkDetails
          : (jobSheetData.artWorkDetails || []);

        // frontLamination & backLamination live on the SOB, not on artWorkDetails.
        // Fetch each SOB by sobNo so we can pull lamination from it.
        const serverUrl = import.meta.env.VITE_SERVER_URL;
        const uniqueSobNos = [...new Set(artworkDetails.map(aw => aw.sobNo).filter(Boolean))];

        // Build a Map of sobNo → SOB data by fetching each unique SOB
        const sobMap = {};
        await Promise.all(
          uniqueSobNos.map(async (rawSobNo) => {
            const sobNo = (rawSobNo || "").trim();
            if (!sobNo) return;
            try {
              const sobResp = await apiClient.get(
                `/sales-order-booking?filter=${encodeURIComponent(JSON.stringify({ sobNo }))}&populate=category&status=all`
              );
              const sobList = sobResp?.data?.data?.data || sobResp?.data?.data || [];
              const sob = Array.isArray(sobList) ? sobList[0] : sobList;
              if (sob) sobMap[sobNo] = sob;
            } catch (e) {
              // silently skip if SOB fetch fails
            }
          })
        );

        // Fast micro-lookup for any unpopulated Pantone ink IDs (finishes in ~15ms)
        const unpopulatedInkIds = new Set();
        const checkUnpopulatedInk = (ink) => {
          if (!ink) return;
          if (Array.isArray(ink)) {
            ink.forEach(checkUnpopulatedInk);
            return;
          }
          if (typeof ink === "string" && /^[a-f\d]{24}$/i.test(ink.trim())) {
            unpopulatedInkIds.add(ink.trim());
          } else if (typeof ink === "object" && ink._id && !ink.materialName && !ink.PANTONENAME && !ink.name) {
            const idStr = String(ink._id).trim();
            if (/^[a-f\d]{24}$/i.test(idStr)) unpopulatedInkIds.add(idStr);
          }
        };

        checkUnpopulatedInk(jobCardData.printingFrontSide?.pantoneInkCodes);
        checkUnpopulatedInk(jobCardData.printingBackSide?.pantoneInkCodes);
        (jobCardData.artWorkDetails || []).forEach((aw) => {
          checkUnpopulatedInk(aw.frontPantoneInkCode);
          checkUnpopulatedInk(aw.backPantoneInkCode);
          checkUnpopulatedInk(aw.printingFrontSide?.pantoneInkCodes);
          checkUnpopulatedInk(aw.printingBackSide?.pantoneInkCodes);
        });
        (jobSheetData.artWorkDetails || []).forEach((aw) => {
          checkUnpopulatedInk(aw.frontPantoneInkCode);
          checkUnpopulatedInk(aw.backPantoneInkCode);
          checkUnpopulatedInk(aw.printingFrontSide?.pantoneInkCodes);
          checkUnpopulatedInk(aw.printingBackSide?.pantoneInkCodes);
        });
        (jobSheetData.artWork || []).forEach((aw) => {
          checkUnpopulatedInk(aw.frontPantoneInkCode);
          checkUnpopulatedInk(aw.backPantoneInkCode);
          checkUnpopulatedInk(aw.printingFrontSide?.pantoneInkCodes);
          checkUnpopulatedInk(aw.printingBackSide?.pantoneInkCodes);
        });
        Object.values(sobMap).forEach((sob) => {
          checkUnpopulatedInk(sob.printingFrontSide?.pantoneInkCodes);
          checkUnpopulatedInk(sob.printingBackSide?.pantoneInkCodes);
        });

        if (unpopulatedInkIds.size > 0) {
          try {
            const missingIds = [...unpopulatedInkIds];
            const inkFilter = encodeURIComponent(JSON.stringify({ _id: { $in: missingIds } }));
            const inkResp = await apiClient.get(`/ink-and-chemical?filter=${inkFilter}&limit=${missingIds.length}&status=all&populate=[]&select=materialName,PANTONENAME,name,unitSymbol,itemCode`);
            const fetchedInks = inkResp?.data?.data?.data || inkResp?.data?.data || inkResp?.data || [];
            if (Array.isArray(fetchedInks) && fetchedInks.length > 0) {
              setInkAndChemicals((prev) => {
                const existing = new Set((prev || []).map((i) => (i?._id || i)?.toString()));
                const toAdd = fetchedInks.filter((i) => !existing.has((i?._id || i)?.toString()));
                return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
              });

              const inkMap = new Map(fetchedInks.map((i) => [(i?._id || i)?.toString(), i]));
              const hydrateInk = (item) => {
                if (!item) return item;
                if (Array.isArray(item)) return item.map(hydrateInk);
                const k = (item?._id || item)?.toString();
                return k && inkMap.has(k) ? inkMap.get(k) : item;
              };

              if (jobCardData.printingFrontSide?.pantoneInkCodes) {
                jobCardData.printingFrontSide.pantoneInkCodes = hydrateInk(jobCardData.printingFrontSide.pantoneInkCodes);
              }
              if (jobCardData.printingBackSide?.pantoneInkCodes) {
                jobCardData.printingBackSide.pantoneInkCodes = hydrateInk(jobCardData.printingBackSide.pantoneInkCodes);
              }
              (jobCardData.artWorkDetails || []).forEach((aw) => {
                if (aw.frontPantoneInkCode) aw.frontPantoneInkCode = hydrateInk(aw.frontPantoneInkCode);
                if (aw.backPantoneInkCode) aw.backPantoneInkCode = hydrateInk(aw.backPantoneInkCode);
                if (aw.printingFrontSide?.pantoneInkCodes) aw.printingFrontSide.pantoneInkCodes = hydrateInk(aw.printingFrontSide.pantoneInkCodes);
                if (aw.printingBackSide?.pantoneInkCodes) aw.printingBackSide.pantoneInkCodes = hydrateInk(aw.printingBackSide.pantoneInkCodes);
              });
              (jobSheetData.artWorkDetails || []).forEach((aw) => {
                if (aw.frontPantoneInkCode) aw.frontPantoneInkCode = hydrateInk(aw.frontPantoneInkCode);
                if (aw.backPantoneInkCode) aw.backPantoneInkCode = hydrateInk(aw.backPantoneInkCode);
                if (aw.printingFrontSide?.pantoneInkCodes) aw.printingFrontSide.pantoneInkCodes = hydrateInk(aw.printingFrontSide.pantoneInkCodes);
                if (aw.printingBackSide?.pantoneInkCodes) aw.printingBackSide.pantoneInkCodes = hydrateInk(aw.printingBackSide.pantoneInkCodes);
              });
              (jobSheetData.artWork || []).forEach((aw) => {
                if (aw.frontPantoneInkCode) aw.frontPantoneInkCode = hydrateInk(aw.frontPantoneInkCode);
                if (aw.backPantoneInkCode) aw.backPantoneInkCode = hydrateInk(aw.backPantoneInkCode);
              });
              Object.values(sobMap).forEach((sob) => {
                if (sob.printingFrontSide?.pantoneInkCodes) sob.printingFrontSide.pantoneInkCodes = hydrateInk(sob.printingFrontSide.pantoneInkCodes);
                if (sob.printingBackSide?.pantoneInkCodes) sob.printingBackSide.pantoneInkCodes = hydrateInk(sob.printingBackSide.pantoneInkCodes);
              });
            }
          } catch (e) {
            console.error("Fast ink resolution error:", e);
          }
        }

        const hasProcessValue = (val) => {
          if (!val) return false;
          if (Array.isArray(val)) {
            return val.length > 0 && val.some((v) => {
              if (!v) return false;
              const s = String(v).trim().toLowerCase();
              return s !== "" && s !== "-" && s !== "no" && s !== "notselected" && s !== "not selected";
            });
          }
          const s = String(val).trim().toLowerCase();
          return s !== "" && s !== "-" && s !== "no" && s !== "notselected" && s !== "not selected";
        };

        // Sheet-level lamination as last fallback (stored in jobSheetPreparation)
        const sheetFrontLamination = jobSheetData.frontLamination || "";
        const sheetBackLamination = jobSheetData.backLamination || "";

        const productListing = artworkDetails.map((aw) => {
          const soData = aw.salesOrderBookingId || aw;
          const sob = sobMap[aw.sobNo] || {};

          // Resolve lamination: SOB is the authoritative source
          const frontLam = hasProcessValue(sob.frontLamination)
            ? sob.frontLamination
            : hasProcessValue(sheetFrontLamination)
              ? sheetFrontLamination
              : "-";
          const backLam = hasProcessValue(sob.backLamination)
            ? sob.backLamination
            : hasProcessValue(sheetBackLamination)
              ? sheetBackLamination
              : "-";

          let totalUps = 0;
          if (aw.artWorkBatches && aw.artWorkBatches.length > 0) {
            totalUps = aw.artWorkBatches.reduce((sum, b) => sum + (Number(b.ups) || 0), 0);
          } else {
            totalUps = Number(aw.ups) || 0;
          }

          return {
            product: aw.productName || "",
            ups: totalUps || "",
            orderQty: aw.orderQuantity || 0,
            artwork: aw.artWorkNo || aw.artWorkNumber || "",
            soNumber: aw.sobNo || "",

            front: {
              frontCoating: aw.frontCoating || [],
              frontLamination: frontLam,
              foilsFrontSide: (aw.frontFoils && aw.frontFoils.toLowerCase() === "yes") ?
                (Array.isArray(aw.frontFoilsDetails) ? aw.frontFoilsDetails.join(", ") : (aw.frontFoilsDetails || "Yes")) : "-",
              spotUvFrontSide: aw.frontUv || "-",
            },
            back: {
              backCoating: aw.backCoating || [],
              backLamination: backLam,
              foilsBackSide: (aw.backFoils && aw.backFoils.toLowerCase() === "yes") ?
                (Array.isArray(aw.backFoilsDetails) ? aw.backFoilsDetails.join(", ") : (aw.backFoilsDetails || "Yes")) : "-",
              spotUvBackSide: aw.backUv || "-",
            },
            dieCut: sob.dieCut || soData.dieCut || aw.dieCut || "-",
            emboss: sob.emboss || soData.emboss || aw.emboss || "-",
            pesting: sob.pesting || soData.pesting || aw.pesting || sob.pasting || soData.pasting || aw.pasting || "-",
            backToBackPesting: sob.backToBackPesting || soData.backToBackPesting || aw.backToBackPesting || sob.backToBackPasting || soData.backToBackPasting || aw.backToBackPasting || "-",
            windowPesting: sob.windowPesting || soData.windowPesting || aw.windowPesting || sob.windowPasting || soData.windowPasting || aw.windowPasting || "-",
            cutting: sob.cutting || soData.cutting || aw.cutting || "-",
            folding: sob.folding || soData.folding || aw.folding || "-",
            binding: sob.binding || soData.binding || aw.binding || "-",

            markAsFinalRevision: aw.markAsFinalRevision || false,
          };
        });

        // Helper to normalize IDs



        // ── Resolve categoryName from SOB category (populated) or jobSheet category ──
        let resolvedCategoryName = "";

        // Primary: jobSheetData.category populated from the main API populate query
        if (typeof jobSheetData.category === "object" && jobSheetData.category?.name) {
          resolvedCategoryName = jobSheetData.category.name;
        }
        // Secondary: first SOB in sobMap whose category is now populated (we added &populate=category)
        if (!resolvedCategoryName) {
          const firstSobNo = uniqueSobNos[0];
          if (firstSobNo && sobMap[firstSobNo]) {
            const firstSob = sobMap[firstSobNo];
            if (typeof firstSob.category === "object" && firstSob.category?.name) {
              resolvedCategoryName = firstSob.category.name;
            }
          }
        }
        // Tertiary: check artworkDetail's embedded salesOrderBookingId (if populated)
        if (!resolvedCategoryName) {
          const firstAw = artworkDetails[0];
          const embeddedSob = firstAw?.salesOrderBookingId;
          if (embeddedSob && typeof embeddedSob.category === "object" && embeddedSob.category?.name) {
            resolvedCategoryName = embeddedSob.category.name;
          }
        }

        setJobCard((prev) => {
          const isPopulatedInk = (ink) =>
            typeof ink === "object" && ink !== null && Boolean(ink.materialName || ink.PANTONENAME || ink.name);

          const mergePantones = (...arrays) => {
            const merged = [];
            arrays.forEach(arr => {
              if (Array.isArray(arr)) {
                arr.forEach(ink => {
                  if (!ink) return;
                  const key = (ink?._id || ink)?.toString();
                  if (!key) return;
                  const existingIdx = merged.findIndex(i => ((i?._id || i)?.toString()) === key);
                  if (existingIdx === -1) {
                    merged.push(ink);
                  } else if (isPopulatedInk(ink) && !isPopulatedInk(merged[existingIdx])) {
                    merged[existingIdx] = ink;
                  }
                });
              }
            });
            return merged;
          };

          const combinedFrontColors = { c: false, m: false, y: false, k: false, pantone: false };
          let combinedFrontPantone = mergePantones(jobCardData.printingFrontSide?.pantoneInkCodes || []);
          const combinedBackColors = { c: false, m: false, y: false, k: false, pantone: false };
          let combinedBackPantone = mergePantones(jobCardData.printingBackSide?.pantoneInkCodes || []);

          artworkDetails.forEach((aw) => {
            const jsRows = [
              ...(jobSheetData.artWorkDetails || []),
              ...(jobSheetData.artWork || [])
            ];
            const jsAw = jsRows.find((js) => {
              const normalJsNo = String(js.artWorkNo || js.artWorkNumber || "").trim().toLowerCase();
              const normalAwNo = String(aw.artWorkNo || aw.artWorkNumber || "").trim().toLowerCase();
              const jsId = String(js.artWorkId?._id || js.artWorkId || js._id || "");
              const awId = String(aw.artWorkId?._id || aw.artWorkId || aw._id || "");
              const jsProdId = String(js.productId?._id || js.productId || "");
              const awProdId = String(aw.productId?._id || aw.productId || "");
              const jsSobNo = String(js.sobNo || "").trim().toLowerCase();
              const awSobNo = String(aw.sobNo || "").trim().toLowerCase();
              const jsProductName = String(js.productName || "").trim().toLowerCase();
              const awProductName = String(aw.productName || "").trim().toLowerCase();

              if (jsId !== "" && jsId === awId) return true;
              if (normalJsNo !== "" && normalJsNo !== "-" && normalJsNo === normalAwNo) return true;
              if (jsProdId !== "" && jsProdId === awProdId && jsSobNo !== "" && jsSobNo === awSobNo) return true;
              if (jsProductName !== "" && jsProductName === awProductName && jsSobNo !== "" && jsSobNo === awSobNo) return true;
              return false;
            }) || aw;

            const sob = sobMap[aw.sobNo] || aw.salesOrderBookingId || jsAw.salesOrderBookingId || {};

            const frontColors = (jsAw?.printingFrontSide?.colors && Object.values(jsAw.printingFrontSide.colors).some(v => v)) ? jsAw.printingFrontSide.colors :
              (jsAw?.colors?.front && Object.values(jsAw.colors.front).some(v => v)) ? jsAw.colors.front :
                (aw.colors?.front && Object.values(aw.colors.front).some(v => v)) ? aw.colors.front :
                  (sob.printingFrontSide?.colors && Object.values(sob.printingFrontSide.colors).some(v => v)) ? sob.printingFrontSide.colors : {};
            if (frontColors.c) combinedFrontColors.c = true;
            if (frontColors.m) combinedFrontColors.m = true;
            if (frontColors.y) combinedFrontColors.y = true;
            if (frontColors.k) combinedFrontColors.k = true;
            if (frontColors.pantone || frontColors.Pantone) combinedFrontColors.pantone = true;

            const frontPantones = mergePantones(
              jobCardData.printingFrontSide?.pantoneInkCodes,
              aw.frontPantoneInkCode,
              aw.printingFrontSide?.pantoneInkCodes,
              jsAw?.frontPantoneInkCode,
              jsAw?.printingFrontSide?.pantoneInkCodes,
              sob.printingFrontSide?.pantoneInkCodes
            );
            if (frontPantones.length > 0) combinedFrontColors.pantone = true;
            frontPantones.forEach(ink => {
              const key = (ink?._id || ink)?.toString();
              if (!key) return;
              const existingIdx = combinedFrontPantone.findIndex(i => ((i?._id || i)?.toString()) === key);
              if (existingIdx === -1) {
                combinedFrontPantone.push(ink);
              } else if (isPopulatedInk(ink) && !isPopulatedInk(combinedFrontPantone[existingIdx])) {
                combinedFrontPantone[existingIdx] = ink;
              }
            });

            const backColors = (jsAw?.printingBackSide?.colors && Object.values(jsAw.printingBackSide.colors).some(v => v)) ? jsAw.printingBackSide.colors :
              (jsAw?.colors?.back && Object.values(jsAw.colors.back).some(v => v)) ? jsAw.colors.back :
                (aw.colors?.back && Object.values(aw.colors.back).some(v => v)) ? aw.colors.back :
                  (sob.printingBackSide?.colors && Object.values(sob.printingBackSide.colors).some(v => v)) ? sob.printingBackSide.colors : {};
            if (backColors.c) combinedBackColors.c = true;
            if (backColors.m) combinedBackColors.m = true;
            if (backColors.y) combinedBackColors.y = true;
            if (backColors.k) combinedBackColors.k = true;
            if (backColors.pantone || backColors.Pantone) combinedBackColors.pantone = true;

            const backPantones = mergePantones(
              jobCardData.printingBackSide?.pantoneInkCodes,
              aw.backPantoneInkCode,
              aw.printingBackSide?.pantoneInkCodes,
              jsAw?.backPantoneInkCode,
              jsAw?.printingBackSide?.pantoneInkCodes,
              sob.printingBackSide?.pantoneInkCodes
            );
            if (backPantones.length > 0) combinedBackColors.pantone = true;
            backPantones.forEach(ink => {
              const key = (ink?._id || ink)?.toString();
              if (!key) return;
              const existingIdx = combinedBackPantone.findIndex(i => ((i?._id || i)?.toString()) === key);
              if (existingIdx === -1) {
                combinedBackPantone.push(ink);
              } else if (isPopulatedInk(ink) && !isPopulatedInk(combinedBackPantone[existingIdx])) {
                combinedBackPantone[existingIdx] = ink;
              }
            });
          });

          // Calculate counts based on combined colors
          const calcCounts = (colors, pantones) => {
            let count = 0;
            if (colors.c) count++;
            if (colors.m) count++;
            if (colors.y) count++;
            if (colors.k) count++;
            count += (pantones?.length || 0);
            return count;
          };

          const frontCount = calcCounts(combinedFrontColors, combinedFrontPantone);
          const backCount = calcCounts(combinedBackColors, combinedBackPantone);

          const syncedArtworkDetails = (artworkDetails || []).map((aw) => {
            const jsRows = [
              ...(jobSheetData.artWorkDetails || []),
              ...(jobSheetData.artWork || [])
            ];
            const jsAw = jsRows.find((js) => {
              const normalJsNo = String(js.artWorkNo || js.artWorkNumber || "").trim().toLowerCase();
              const normalAwNo = String(aw.artWorkNo || aw.artWorkNumber || "").trim().toLowerCase();
              const jsId = String(js.artWorkId?._id || js.artWorkId || js._id || "");
              const awId = String(aw.artWorkId?._id || aw.artWorkId || aw._id || "");
              const jsProdId = String(js.productId?._id || js.productId || "");
              const awProdId = String(aw.productId?._id || aw.productId || "");
              const jsSobNo = String(js.sobNo || "").trim().toLowerCase();
              const awSobNo = String(aw.sobNo || "").trim().toLowerCase();
              const jsProductName = String(js.productName || "").trim().toLowerCase();
              const awProductName = String(aw.productName || "").trim().toLowerCase();

              if (jsId !== "" && jsId === awId) return true;
              if (normalJsNo !== "" && normalJsNo !== "-" && normalJsNo === normalAwNo) return true;
              if (jsProdId !== "" && jsProdId === awProdId && jsSobNo !== "" && jsSobNo === awSobNo) return true;
              if (jsProductName !== "" && jsProductName === awProductName && jsSobNo !== "" && jsSobNo === awSobNo) return true;
              return false;
            });

            const source = jsAw || aw;
            const sob = sobMap[aw.sobNo] || aw.salesOrderBookingId || source.salesOrderBookingId || {};

            // Calculate total for entire artwork to handle fallback snapshots
            const calculatedTotal = Number(aw.orderQuantity || source.orderQuantity || sob.totalQuantity || 0);

            // Per-batch snapshot hydration
            const artWorkBatches = (jsAw?.artWorkBatches?.length > 0 ? jsAw.artWorkBatches : (aw.artWorkBatches || [])).map((b) => {
              const bOrder = Number(b.masterQty || b.orderQty || b.qty || b.orderQuantity || 0);
              const bProductionQty = Math.max(Number(b.productionQty || 0), Number(b.completedProductionQty || 0));



              const bPending = Number(b.pendingQty || 0);
              const bOrderQty = bOrder;

              return {
                ...b,
                orderQty: bOrderQty,
                productionQty: bProductionQty,
                pendingQty: Math.max(0, bOrderQty - bProductionQty),
                masterQty: Number(b.masterQty || bOrder || 0),
              };
            });

            return {
              sobNo: aw.sobNo || source.sobNo || "-",
              artWorkNo: aw.artWorkNo || aw.artWorkNumber || source.artWorkNo || source.artWorkNumber || "-",
              productName: aw.productName || source.productName || "-",
              paper: source.paper || aw.paper || "-",
              gsm: source.gsm || aw.gsm || "-",
              boxStyle: (() => {
                const getStyle = (val) => {
                  if (!val) return null;
                  const s = String(val).trim();
                  return (s && s !== "-" && s.toLowerCase() !== "no" && s.toLowerCase() !== "not selected" && s.toLowerCase() !== "notselected") ? s : null;
                };
                const sourceStyle = getStyle(source.boxStyle);
                if (sourceStyle) return sourceStyle;
                if (source.boxStyle !== undefined && source.boxStyle !== null) return "-";
                const awStyle = getStyle(aw.boxStyle);
                if (awStyle) return awStyle;
                if (aw.boxStyle !== undefined && aw.boxStyle !== null) return "-";
                return getStyle(sob.boxStyle) || "-";
              })(),
              nvz: (() => {
                const getList = (val) => {
                  if (!val) return null;
                  const list = Array.isArray(val) ? val : (typeof val === 'string' ? val.split(',') : []);
                  const cleaned = list.map(v => String(v || '').trim()).filter(Boolean);
                  return cleaned.length > 0 ? cleaned : null;
                };
                const sourceList = getList(source.nvz);
                if (sourceList) return sourceList;
                if (source.nvz !== undefined && source.nvz !== null) {
                  const sStr = String(source.nvz).trim().toLowerCase();
                  if (sStr === '' || sStr === '-' || sStr === 'no' || sStr === 'not selected') {
                    return [];
                  }
                }
                const awList = getList(aw.nvz);
                if (awList) return awList;
                if (aw.nvz !== undefined && aw.nvz !== null) {
                  const aStr = String(aw.nvz).trim().toLowerCase();
                  if (aStr === '' || aStr === '-' || aStr === 'no' || aStr === 'not selected') {
                    return [];
                  }
                }
                return getList(sob.nvz) || [];
              })(),
              otherNvz: (() => {
                if (source.otherNvz !== undefined && source.otherNvz !== null) {
                  return String(source.otherNvz).trim();
                }
                if (aw.otherNvz !== undefined && aw.otherNvz !== null) {
                  return String(aw.otherNvz).trim();
                }
                return String(sob.otherNvz || "").trim();
              })(),
              colors: {
                front: (jsAw ? (jsAw.printingFrontSide?.colors || jsAw.colors?.front || {}) : (aw.colors?.front || aw.printingFrontSide?.colors || sob.printingFrontSide?.colors || {})),
                back: (jsAw ? (jsAw.printingBackSide?.colors || jsAw.colors?.back || {}) : (aw.colors?.back || aw.printingBackSide?.colors || sob.printingBackSide?.colors || {}))
              },
              frontPantoneInkCode: mergePantones(
                aw.frontPantoneInkCode,
                aw.printingFrontSide?.pantoneInkCodes,
                jsAw?.frontPantoneInkCode,
                jsAw?.printingFrontSide?.pantoneInkCodes,
                sob.printingFrontSide?.pantoneInkCodes
              ),
              backPantoneInkCode: mergePantones(
                aw.backPantoneInkCode,
                aw.printingBackSide?.pantoneInkCodes,
                jsAw?.backPantoneInkCode,
                jsAw?.printingBackSide?.pantoneInkCodes,
                sob.printingBackSide?.pantoneInkCodes
              ),
              frontCoating: (aw.frontCoating?.length > 0 ? aw.frontCoating : source.frontCoating?.length > 0 ? source.frontCoating : sob.frontCoating?.length > 0 ? sob.frontCoating : sob.printingFrontSide?.coatingIds || sob.printingFrontSide?.coating || []),
              backCoating: (aw.backCoating?.length > 0 ? aw.backCoating : source.backCoating?.length > 0 ? source.backCoating : sob.backCoating?.length > 0 ? sob.backCoating : sob.printingBackSide?.coatingIds || sob.printingBackSide?.coating || []),
              frontLamination: hasProcessValue(sob.frontLamination)
                ? sob.frontLamination
                : hasProcessValue(source.frontLamination)
                  ? source.frontLamination
                  : hasProcessValue(aw.frontLamination)
                    ? aw.frontLamination
                    : "-",
              backLamination: hasProcessValue(sob.backLamination)
                ? sob.backLamination
                : hasProcessValue(source.backLamination)
                  ? source.backLamination
                  : hasProcessValue(aw.backLamination)
                    ? aw.backLamination
                    : "-",
              frontUv: aw.frontUv || source.frontUv || sob.frontUv || sob.spotUvFrontSide || "-",
              backUv: aw.backUv || source.backUv || sob.backUv || sob.spotUvBackSide || "-",
              frontFoils: (jsAw?.frontFoils && jsAw.frontFoils !== "-") ? jsAw.frontFoils : (sob.foilsFrontSide && sob.foilsFrontSide !== "-") ? sob.foilsFrontSide : (aw.frontFoils || "-"),
              frontFoilsDetails: (jsAw?.frontFoilsDetails && jsAw.frontFoilsDetails !== "-") ? jsAw.frontFoilsDetails :
                (Array.isArray(sob.foilsFrontSideDetails) ? sob.foilsFrontSideDetails.join(", ") :
                  (sob.foilsFrontSideDetails && sob.foilsFrontSideDetails !== "-") ? sob.foilsFrontSideDetails : (aw.frontFoilsDetails || "-")),
              backFoils: (jsAw?.backFoils && jsAw.backFoils !== "-") ? jsAw.backFoils : (sob.foilsBackSide && sob.foilsBackSide !== "-") ? sob.foilsBackSide : (aw.backFoils || "-"),
              backFoilsDetails: (jsAw?.backFoilsDetails && jsAw.backFoilsDetails !== "-") ? jsAw.backFoilsDetails :
                (Array.isArray(sob.foilsBackSideDetails) ? sob.foilsBackSideDetails.join(", ") :
                  (sob.foilsBackSideDetails && sob.foilsBackSideDetails !== "-") ? sob.foilsBackSideDetails : (aw.backFoilsDetails || "-")),
              foilsFrontSide: (() => {
                const f = (jsAw?.frontFoils && jsAw.frontFoils !== "-") ? jsAw.frontFoils : (sob.foilsFrontSide && sob.foilsFrontSide !== "-") ? sob.foilsFrontSide : (aw.frontFoils || "-");
                if (!f || f === "-" || f.toLowerCase() === "no") return "-";
                if (f.toLowerCase() === "yes") {
                  return (jsAw?.frontFoilsDetails && jsAw.frontFoilsDetails !== "-") ? jsAw.frontFoilsDetails :
                    (sob.foilsFrontSideDetails && sob.foilsFrontSideDetails !== "-") ? sob.foilsFrontSideDetails :
                      (aw.frontFoilsDetails || "Yes");
                }
                return f;
              })(),
              foilsBackSide: (() => {
                const b = (jsAw?.backFoils && jsAw.backFoils !== "-") ? jsAw.backFoils : (sob.foilsBackSide && sob.foilsBackSide !== "-") ? sob.foilsBackSide : (aw.backFoils || "-");
                if (!b || b === "-" || b.toLowerCase() === "no") return "-";
                if (b.toLowerCase() === "yes") {
                  return (jsAw?.backFoilsDetails && jsAw.backFoilsDetails !== "-") ? jsAw.backFoilsDetails :
                    (sob.foilsBackSideDetails && sob.foilsBackSideDetails !== "-") ? sob.foilsBackSideDetails :
                      (aw.backFoilsDetails || "Yes");
                }
                return b;
              })(),
              spotUvFrontSide: (() => {
                const s = jsAw?.frontUv || aw.frontUv || sob.spotUvFrontSide || sob.frontUv || "-";
                if (!s || s === "-" || s.toLowerCase() === "no") return "-";
                return s;
              })(),
              spotUvBackSide: (() => {
                const s = jsAw?.backUv || aw.backUv || sob.spotUvBackSide || sob.backUv || "-";
                if (!s || s === "-" || s.toLowerCase() === "no") return "-";
                return s;
              })(),
              dieCut: sob.dieCut || aw.dieCut || source.dieCut || "-",
              emboss: sob.emboss || aw.emboss || source.emboss || "-",
              pesting: sob.pesting || aw.pesting || source.pesting || sob.pasting || aw.pasting || source.pasting || "-",
              backToBackPesting: sob.backToBackPesting || aw.backToBackPesting || source.backToBackPesting || sob.backToBackPasting || aw.backToBackPasting || source.backToBackPasting || "-",
              windowPesting: sob.windowPesting || aw.windowPesting || source.windowPesting || sob.windowPasting || aw.windowPasting || source.windowPasting || "-",
              cutting: source.cutting || sob.cutting || aw.cutting || "-",
              folding: source.folding || sob.folding || aw.folding || "-",
              binding: source.binding || sob.binding || aw.binding || "-",
              ups: (source.ups !== undefined && source.ups !== null && source.ups !== "-") ? source.ups : (aw.ups || "-"),
              artWorkBatches,
              orderQuantity: artWorkBatches.length > 0
                ? artWorkBatches.reduce((sum, b) => sum + (Number(b.orderQty) || 0), 0)
                : Number(source.orderQuantity || aw.orderQuantity || 0),
              masterQuantity: (source.totalQuantity !== undefined && source.totalQuantity !== null && Number(source.totalQuantity) !== 0) ? Number(source.totalQuantity) : Number(aw.masterQuantity || calculatedTotal || 0),
              productionQty: artWorkBatches.length > 0
                ? artWorkBatches.reduce((sum, b) => sum + (Number(b.productionQty) || 0), 0)
                : Math.max(Number(source.productionQty || 0), Number(source.completedProductionQty || 0)),
              pendingQty: Math.max(0, (artWorkBatches.length > 0
                ? artWorkBatches.reduce((sum, b) => sum + (Number(b.orderQty) || 0), 0)
                : Number(source.orderQuantity || aw.orderQuantity || 0)) - (artWorkBatches.length > 0
                  ? artWorkBatches.reduce((sum, b) => sum + (Number(b.productionQty) || 0), 0)
                  : Math.max(Number(source.productionQty || 0), Number(source.completedProductionQty || 0)))),
            };
          });

          // job card generate form
          const updated = _.cloneDeep({
            ...prev,
            ...jobCardData,
            gsm: jobCardData.gsm || artworkDetails[0]?.gsm || prev.gsm,
            printingFrontSide: {
              ...(jobCardData.printingFrontSide || {}),
              colors: (Object.values(combinedFrontColors).some(v => v) ? combinedFrontColors : (jobCardData.printingFrontSide?.colors || {})),
              pantoneInkCodes: combinedFrontPantone.length > 0 ? combinedFrontPantone : (jobCardData.printingFrontSide?.pantoneInkCodes || []),
            },
            printingBackSide: {
              ...(jobCardData.printingBackSide || {}),
              colors: (Object.values(combinedBackColors).some(v => v) ? combinedBackColors : (jobCardData.printingBackSide?.colors || {})),
              pantoneInkCodes: combinedBackPantone.length > 0 ? combinedBackPantone : (jobCardData.printingBackSide?.pantoneInkCodes || []),
            },
            frontColours: (artworkDetails.length > 1 ? frontCount : (jobCardData.frontColours || frontCount || 0)),
            backColours: (artworkDetails.length > 1 ? backCount : (jobCardData.backColours || backCount || 0)),
            frontPlates: (artworkDetails.length > 1 ? frontCount : (jobCardData.frontPlates || frontCount || 0)),
            backPlates: (artworkDetails.length > 1 ? backCount : (jobCardData.backPlates || backCount || 0)),
            artworkDetails: syncedArtworkDetails,
            productInformation: syncedArtworkDetails.map((aw) => {
              let totalUps = 0;
              let totalOrderQty = 0;
              if (aw.artWorkBatches && aw.artWorkBatches.length > 0) {
                totalUps = aw.artWorkBatches.reduce((sum, b) => sum + (Number(b.ups) || 0), 0);
                totalOrderQty = aw.artWorkBatches.reduce((sum, b) => sum + (Number(b.orderQty) || 0), 0);
              } else {
                totalUps = (aw.ups !== "-" && aw.ups !== "") ? Number(aw.ups) : 0;
                totalOrderQty = Number(aw.orderQuantity) || 0;
              }
              return {
                product: aw.productName || "",
                ups: totalUps || "",
                orderQty: totalOrderQty || 0,
                artwork: aw.artWorkNo || aw.artWorkNumber || "",
                soNumber: aw.sobNo || "",
                front: {
                  frontCoating: aw.frontCoating || [],
                  frontLamination: aw.frontLamination || "-",
                  foilsFrontSide: aw.frontFoils || "-",
                  spotUvFrontSide: aw.frontUv || "-",
                },
                back: {
                  backCoating: aw.backCoating || [],
                  backLamination: aw.backLamination || "-",
                  foilsBackSide: aw.backFoils || "-",
                  spotUvBackSide: aw.backUv || "-",
                },
                dieCut: aw.dieCut || "-",
                emboss: aw.emboss || "-",
                pesting: aw.pesting || "-",
                backToBackPesting: aw.backToBackPesting || "-",
                windowPesting: aw.windowPesting || "-",
                cutting: aw.cutting || "-",
                folding: aw.folding || "-",
                binding: aw.binding || "-",
                markAsFinalRevision: aw.markAsFinalRevision || false,
              };
            }),
            products: syncedArtworkDetails.map((aw) => ({ ...aw })),
            jobCardStatus: jobCardData.jobCardStatus || "pending",
            // Stock verification fields
            stockVerifiedBy: jobCardData.stockVerifiedBy || null,
            stockVerifiedAt: jobCardData.stockVerifiedAt || null,
            stockRemarks: jobCardData.stockRemarks || "",
            shortfallItems: jobCardData.shortfallItems || [],
            // Material Requisition linkage (Phase 1)
            mrCreated: jobCardData.mrCreated || false,
            materialRequisitionId: jobCardData.materialRequisitionId || null,
            extraNotes: jobCardData.extraNotes || jobSheetData.extraNotes || "",
            hasExtraSheet: (jobCardData.wastage || jobSheetData.wastage) ? "Yes" : "No",
            wastage: jobCardData.wastage ?? jobSheetData.wastage ?? "",
            paperCut: jobCardData.paperCut ?? jobSheetData.paperCut ?? "",
            totalSheet: jobCardData.totalSheet ?? jobSheetData.totalSheet ?? jobSheetData.jobSheetQuantity ?? "",
            jobSheetQuantity: jobCardData.jobSheetQuantity ?? jobSheetData.jobSheetQuantity ?? "",
            sheetSize: jobCardData.sheetSize || jobSheetData.jobPaperSize || "",
            jobSize: jobCardData.jobSize || jobSheetData.jobPaperSize || "",
            categoryName: resolvedCategoryName,
            poDate: jobCardData.poDate || sobMap[uniqueSobNos[0]]?.orderReceivedDate || prev.poDate || "",
          });
          setInitialJobCard(_.cloneDeep(updated));

          // Auto-select shortfall types based on existing items
          if (jobCardData.shortfallItems && Array.isArray(jobCardData.shortfallItems)) {
            const types = [...new Set(jobCardData.shortfallItems.map(item => item.itemType).filter(Boolean))];
            if (types.length > 0) {
              setSelectedShortfallTypes(types);
            }
          }

          return updated;
        });

        // Initialize dimensions from Job Card data if available, otherwise fallback to Job Sheet data
        if (jobCardData.jobSize) {
          const parts = jobCardData.jobSize.toLowerCase().split("x");
          setJobSizeDimensions({
            length: parts[0] || "",
            width: parts[1] || "",
          });
        } else if (jobSheetData.jobPaperSize) {
          const parts = jobSheetData.jobPaperSize.toLowerCase().split("x");
          setJobSizeDimensions({
            length: parts[0] || "",
            width: parts[1] || "",
          });
        }

        if (jobCardData.sheetSize) {
          const parts = jobCardData.sheetSize.toLowerCase().split("x");
          setSheetSizeDimensions({
            length: parts[0] || "",
            width: parts[1] || "",
          });
        } else if (jobSheetData.jobPaperSize) {
          const parts = jobSheetData.jobPaperSize.toLowerCase().split("x");
          setSheetSizeDimensions({
            length: parts[0] || "",
            width: parts[1] || "",
          });
        }
      } catch (err) {
        console.error("Error loading JobCard:", err);
      }
    };

    fetchJobCardDetails();
  }, [id]);

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const shouldPrint = searchParams.get("print") === "true" || triggerPrint;

    if (shouldPrint) {
      if (
        jobCard?.jobCardStatus?.toLowerCase() === "complete" &&
        Number(jobCard?.status) === 1 &&
        initialJobCard // Data is loaded
      ) {
        // Small delay to ensure rendering is stable and fonts/images are ready
        const timer = setTimeout(() => {
          window.print();
          if (onPrintComplete) onPrintComplete();
        }, 800);
        return () => clearTimeout(timer);
      }
    }
  }, [location.search, jobCard?.jobCardStatus, jobCard?.status, initialJobCard, triggerPrint, onPrintComplete]);

  // ====================== FINAL QUANTITY CALCULATION LOGIC ======================
  useEffect(() => {
    // Base Job Sheet Qty is initialised from the Job Sheet Preparation
    const baseJobSheetQty = Number(jobCard.jobSheetQuantity) || 0;

    const cut = Number(jobCard.paperCut) || 1;
    const waste = Number(jobCard.wastage) || 0;

    // Total Sheet = Math.ceil((Job Sheet Qty + waste) / cut)
    const calculatedTotalSheet = baseJobSheetQty > 0
      ? Math.ceil((baseJobSheetQty + waste) / (cut || 1))
      : "";

    // Sync state only if values differ significantly to avoid infinite loops
    const currentTotal = String(jobCard.totalSheet || "");
    const newTotal = String(calculatedTotalSheet);

    if (currentTotal !== newTotal) {
      setJobCard((prev) => ({
        ...prev,
        totalSheet: newTotal,
      }));
    }
  }, [
    jobCard.jobSheetQuantity,
    jobCard.paperCut,
    jobCard.wastage,
  ]);

  // Sync totalSheet to paperSheetQty automatically
  useEffect(() => {
    const currentPaperSheetQty = String(jobCard.paperSheetQty || "");
    const currentTotalSheet = String(jobCard.totalSheet || "");
    if (currentPaperSheetQty !== currentTotalSheet) {
      setJobCard((prev) => ({
        ...prev,
        paperSheetQty: currentTotalSheet,
      }));
    }
  }, [jobCard.totalSheet, jobCard.paperSheetQty]);

  // Calculate Total Job Sheet Qty = Job Sheet Qty + Extra Sheet
  useEffect(() => {
    const jobSheetQty = Number(jobCard.jobSheetQuantity) || 0;
    const extraSheet = Number(jobCard.wastage) || 0;
    const calculatedTotalJobSheet = jobSheetQty + extraSheet;
    const newTotalJobSheetVal = calculatedTotalJobSheet > 0 ? String(calculatedTotalJobSheet) : "";

    if (String(jobCard.totalJobSheetQty || "") !== newTotalJobSheetVal) {
      setJobCard((prev) => ({
        ...prev,
        totalJobSheetQty: newTotalJobSheetVal,
      }));
    }
  }, [jobCard.jobSheetQuantity, jobCard.wastage, jobCard.totalJobSheetQty]);

  useEffect(() => {
    async function loadMasterData() {
      try {
        const c = await apiClient.get("/coating?status=all&limit=1000");
        const l = await apiClient.get("/lamination?status=all&limit=1000");
        const i = await apiClient.get("/ink-and-chemical?status=all&limit=50000&populate=[]&select=materialName,PANTONENAME,name,unitSymbol,itemCode,status");
        const p = await apiClient.get("/paper?status=1&limit=500");
        const u = await apiClient.get("/user?status=1&limit=500");
        if (c.status) {
          const cData = c?.data?.data?.data || c?.data?.data || c?.data || [];
          setCoatings(Array.isArray(cData) ? cData : []);
        }
        if (l.status) {
          const lData = l.data.data.data || l.data.data || l.data || [];
          setLaminations(Array.isArray(lData) ? lData : []);
        }
        if (i.status) {
          const iData = i.data.data.data || i.data.data || i.data || [];
          setInkAndChemicals((prev) => {
            const freshList = Array.isArray(iData) ? iData : [];
            if (!prev || prev.length === 0) return freshList;
            const freshMap = new Map(freshList.map((item) => [(item?._id || item)?.toString(), item]));
            const preserved = (prev || []).filter((item) => !freshMap.has((item?._id || item)?.toString()));
            return [...preserved, ...freshList];
          });
        }
        if (p.status) {
          const pData = p?.data?.data?.data || p?.data?.data || p?.data || [];
          setPaperItems(Array.isArray(pData) ? pData : []);
        }
        if (u.status) {
          const uData = u?.data?.data?.data || u?.data?.data || u?.data || [];
          setAllUsers(Array.isArray(uData) ? uData : []);
        }
      } catch (error) {
        console.error("Error loading master data in JobCardGenerateForm:", error);
      }
    }
    loadMasterData();
  }, []);

  // ========== SHORTFALL ITEMS HELPER FUNCTIONS ==========

  // Get visible tabs based on selected shortfall types
  const visibleShortfallTabs = useMemo(() => {
    if (selectedShortfallTypes.length === 0) return [];
    return SHORTFALL_TYPE_TABS.filter((tab) => selectedShortfallTypes.includes(tab.key));
  }, [selectedShortfallTypes]);

  // Get display text for selected shortfall types
  const getSelectedShortfallTypesText = () => {
    if (selectedShortfallTypes.length === 0) return "Select Item Types";
    if (selectedShortfallTypes.length === 1) {
      return SHORTFALL_TYPE_OPTIONS.find((o) => o.key === selectedShortfallTypes[0])?.label || "";
    }
    return `${selectedShortfallTypes.length} types selected`;
  };

  // Handle shortfall type toggle (for multi-select dropdown)
  const handleShortfallTypeToggle = (typeKey) => {
    setSelectedShortfallTypes((prev) => {
      if (prev.includes(typeKey)) {
        // Remove type
        const newTypes = prev.filter((t) => t !== typeKey);
        // Reset active tab if current tab is being removed
        const visibleTabs = SHORTFALL_TYPE_TABS.filter((tab) => newTypes.includes(tab.key));
        if (activeShortfallTabIndex >= visibleTabs.length) {
          setActiveShortfallTabIndex(Math.max(0, visibleTabs.length - 1));
        }
        return newTypes;
      } else {
        // Add type and add one default row for this type if none exist
        const existingItems = (jobCard.shortfallItems || []).filter((item) => item.itemType === typeKey);
        if (existingItems.length === 0) {
          const newItem = { ...emptyShortfallTemplates[typeKey] };
          setJobCard((prevData) => ({
            ...prevData,
            shortfallItems: [...(prevData.shortfallItems || []), newItem],
          }));
        }
        return [...prev, typeKey];
      }
    });
  };

  // Get shortfall items by type (for rendering in tabs)
  const getShortfallItemsByType = (itemType) => {
    return (jobCard.shortfallItems || []).filter((item) => item.itemType === itemType);
  };

  // Add new shortfall item row for a specific type
  const addShortfallRow = (itemType) => {
    const newItem = { ...emptyShortfallTemplates[itemType] };
    setJobCard((prev) => ({
      ...prev,
      shortfallItems: [...(prev.shortfallItems || []), newItem],
    }));
  };

  // Check if can remove shortfall item (must have at least 1 in category)
  const canRemoveShortfallItem = (itemType) => {
    return getShortfallItemsByType(itemType).length > 1;
  };

  // Remove shortfall item row
  const removeShortfallRow = (itemType, indexInType) => {
    if (!canRemoveShortfallItem(itemType)) return;

    // Find the actual index in the flat array
    let count = 0;
    let actualIndex = -1;
    for (let i = 0; i < (jobCard.shortfallItems || []).length; i++) {
      if (jobCard.shortfallItems[i].itemType === itemType) {
        if (count === indexInType) {
          actualIndex = i;
          break;
        }
        count++;
      }
    }

    if (actualIndex !== -1) {
      const newItems = [...(jobCard.shortfallItems || [])];
      newItems.splice(actualIndex, 1);
      setJobCard((prev) => ({ ...prev, shortfallItems: newItems }));
    }
  };

  // Handle shortfall item field change
  const handleShortfallItemChange = (itemType, indexInType, field, value) => {
    // Find the actual index in the flat array
    let count = 0;
    let actualIndex = -1;
    for (let i = 0; i < (jobCard.shortfallItems || []).length; i++) {
      if (jobCard.shortfallItems[i].itemType === itemType) {
        if (count === indexInType) {
          actualIndex = i;
          break;
        }
        count++;
      }
    }

    if (actualIndex === -1) return;

    const newItems = [...(jobCard.shortfallItems || [])];
    newItems[actualIndex] = { ...newItems[actualIndex], [field]: value };

    // When item is selected from dropdown, populate related fields and fetch available stock
    if (field === "item" && value) {
      if (itemType === "paper") {
        // Set itemModel for backend populate (refPath: 'shortfallItems.itemModel')
        newItems[actualIndex].itemModel = "Paper";
        const selectedPaper = paperItems.find(p => p._id === value);
        if (selectedPaper) {
          // Build short item name: Quality - GSM - Mill (no size dimensions - size is stored separately)
          const parts = [selectedPaper.paperType?.name || selectedPaper.paperTypeName || selectedPaper.quality];
          if (selectedPaper.gsm) parts.push(`${selectedPaper.gsm} GSM`);
          if (selectedPaper.mill) parts.push(selectedPaper.mill);
          newItems[actualIndex].itemName = parts.filter(Boolean).join(" - ");
          newItems[actualIndex].unit = selectedPaper.unitSymbol || "Sheets";

          // Fetch available stock from InventoryStock API (async)
          // First set state without stock, then fetch and update
          setJobCard((prev) => ({ ...prev, shortfallItems: [...newItems] }));
          fetchAvailableStock("paper", value).then((availableStock) => {
            setJobCard((prev) => {
              const updatedItems = [...(prev.shortfallItems || [])];
              if (updatedItems[actualIndex]) {
                updatedItems[actualIndex].available = availableStock;
                updatedItems[actualIndex].shortfall = (updatedItems[actualIndex].required || 0) - availableStock;
              }
              return { ...prev, shortfallItems: updatedItems };
            });
          });
          return; // Early return since we already set state
        }
      } else if (itemType === "ink") {
        // Set itemModel for backend populate (refPath: 'shortfallItems.itemModel')
        newItems[actualIndex].itemModel = "InkAndChemical";
        const selectedInk = inkAndChemicals.find(i => i._id === value);
        if (selectedInk) {
          newItems[actualIndex].itemName = selectedInk.materialName || selectedInk.PANTONENAME || selectedInk.name || "";
          newItems[actualIndex].unit = selectedInk.unitSymbol || "Kgs";

          // Fetch available stock from InventoryStock API (async)
          // First set state without stock, then fetch and update
          setJobCard((prev) => ({ ...prev, shortfallItems: [...newItems] }));
          fetchAvailableStock("ink", value).then((availableStock) => {
            setJobCard((prev) => {
              const updatedItems = [...(prev.shortfallItems || [])];
              if (updatedItems[actualIndex]) {
                updatedItems[actualIndex].available = availableStock;
                updatedItems[actualIndex].shortfall = (updatedItems[actualIndex].required || 0) - availableStock;
              }
              return { ...prev, shortfallItems: updatedItems };
            });
          });
          return; // Early return since we already set state
        }
      }
    }

    // Auto-calculate shortfall when required changes (available is now auto-fetched but can be overridden)
    if (field === "required") {
      const req = Number(value) || 0;
      const avail = Number(newItems[actualIndex].available) || 0;
      newItems[actualIndex].shortfall = req - avail;
    }

    // If available is manually changed, recalculate shortfall
    if (field === "available") {
      const req = Number(newItems[actualIndex].required) || 0;
      const avail = Number(value) || 0;
      newItems[actualIndex].shortfall = req - avail;
    }

    setJobCard((prev) => ({ ...prev, shortfallItems: newItems }));
  };

  // Get item count for each type (for tab badges)
  const getShortfallItemCount = (itemType) => getShortfallItemsByType(itemType).length;

  // Fetch available stock from InventoryStock collection
  // Uses the real inventory stock API to get current stock levels
  const fetchAvailableStock = async (itemType, itemId) => {
    try {
      // Map frontend itemType to backend itemType
      const backendItemType = itemType === "ink" ? "ink" : itemType;
      const response = await inventoryStockService.getByItem(backendItemType, itemId);

      // Response contains array of stock records (for different locations/batches)
      // Sum up all available quantities
      const stockRecords = response?.data || [];
      const totalAvailable = stockRecords.reduce((sum, record) => {
        return sum + (record.availableQty || record.quantity || 0);
      }, 0);

      return totalAvailable;
    } catch (error) {
      console.error("Error fetching available stock:", error);
      return 0;
    }
  };

  // ========== END SHORTFALL ITEMS HELPER FUNCTIONS ==========

  const calculatePlates = (side) => {
    if (!side || !side.colors) return 0;
    const { colors, pantoneInkCodes } = side;
    const cmykCount = ["c", "m", "y", "k"].filter((key) => colors?.[key]).length;
    const pantoneCount = colors?.pantone ? (pantoneInkCodes?.length || 0) : 0;
    return cmykCount + pantoneCount;
  };

  const calculateCoatingPlates = (side) => {
    const items = jobCard.artworkDetails || jobCard.products || jobCard.productInformation || [];
    if (!Array.isArray(items)) return 0;

    const uniqueNames = new Set();
    items.forEach((item) => {
      const coatingArray = side === "front"
        ? (item.frontCoating || item.front?.frontCoating || [])
        : (item.backCoating || item.back?.backCoating || []);

      if (Array.isArray(coatingArray)) {
        coatingArray.forEach((c) => {
          if (!c) return;
          let name = "";
          if (typeof c === "object") {
            name = c.materialName || c.name || "";
          } else if (typeof c === "string") {
            const found = (coatings || []).find((x) => x._id === c || x.id === c);
            if (found) {
              name = found.materialName || found.name || "";
            } else {
              name = c;
            }
          }
          if (name.trim()) {
            uniqueNames.add(name.trim().toLowerCase());
          }
        });
      }
    });

    let count = 0;
    uniqueNames.forEach((name) => {
      const normalized = name.replace(/[^a-z0-9]/g, "");
      if (normalized === "dripoff" || normalized === "uvmatte" || normalized === "uvgloss") {
        count++;
      }
    });
    return count;
  };

  useEffect(() => {
    setJobCard((prev) => ({
      ...prev,
      frontColours: calculatePlates(prev.printingFrontSide),
      backColours: calculatePlates(prev.printingBackSide),
      frontPlates: calculatePlates(prev.printingFrontSide),
      backPlates: calculatePlates(prev.printingBackSide),
    }));
  }, [
    jobCard.printingFrontSide?.colors,
    jobCard.printingFrontSide?.pantoneInkCodes,
    jobCard.printingBackSide?.colors,
    jobCard.printingBackSide?.pantoneInkCodes,
  ]);

  // Material requirement rows as the API expects them (item id, not the populated item)
  const materialRowsForApi = (rows = []) =>
    (rows || [])
      .filter((row) => row && (row.item || row.required))
      .map((row) => ({
        itemType: row.itemType || null,
        item: (row.item && typeof row.item === "object" ? row.item._id : row.item) || null,
        itemName: row.itemName || (row.item && typeof row.item === "object" ? row.item.name || row.item.paperName || "" : ""),
        required: Number(row.required) || 0,
        available: Number(row.available) || 0,
        shortfall: Number(row.shortfall) || 0,
        unit: row.unit || null,
      }));

  // Status changes are actions, not part of the edit: after saving, verify stock / complete, unless the save already
  // applied the change (statusActionAfterSave: run twice, Complete answered "This Job Card is already complete")
  const applyStatusAction = async (savedId, savedStatus) => {
    const after = jobCard.jobCardStatus || "pending";
    const action = statusActionAfterSave({
      before: initialJobCard?.jobCardStatus || "pending",
      after,
      savedStatus,
      stockDetailsChanged:
        !_.isEqual(jobCard.shortfallItems || [], initialJobCard?.shortfallItems || []) ||
        (jobCard.stockRemarks || "") !== (initialJobCard?.stockRemarks || ""),
      canVerifyStock,
    });
    if (action === "verify") {
      await jobCardService.verifyStock(savedId, {
        jobCardStatus: after,
        stockRemarks: jobCard.stockRemarks || "",
        shortfallItems: after === "stock_shortfall" ? materialRowsForApi(jobCard.shortfallItems) : [],
      });
    } else if (action === "complete") {
      await jobCardService.complete(savedId);
    }
  };

  // Auto-verify stock from InventoryStock collection
  const handleAutoVerifyStock = async () => {
    if (!id) {
      showError("Please save the job card first before verifying stock.");
      return;
    }

    setIsVerifyingStock(true);
    try {
      // Check the material rows as they are on screen (saved rows are used when none are entered)
      const rows = materialRowsForApi(jobCard.shortfallItems);
      const response = await jobCardService.autoVerifyStock(id, rows.length ? { shortfallItems: rows } : {});
      // Response format: { status: true, message: "...", data: { jobCardStatus, shortfallItems, ... } }
      const result = response?.data || response;

      if (result) {
        // Update local state with verification results
        setJobCard((prev) => ({
          ...prev,
          jobCardStatus: result.jobCardStatus || prev.jobCardStatus,
          stockVerificationResult: result.stockVerificationResult || prev.stockVerificationResult,
          shortfallItems: result.shortfallItems || prev.shortfallItems,
          stockVerifiedBy: result.stockVerifiedBy || prev.stockVerifiedBy,
          stockVerifiedAt: result.stockVerifiedAt || prev.stockVerifiedAt,
        }));

        // Update selected shortfall types based on returned items
        if (result.shortfallItems && result.shortfallItems.length > 0) {
          const types = [...new Set(result.shortfallItems.map((item) => item.itemType))];
          setSelectedShortfallTypes(types);
        }

        showSuccess(response?.message || result.message || "Stock verification completed successfully.");
      }
    } catch (error) {
      console.error("Auto verify stock error:", error);
      showError(error.data?.message || error.message || "Failed to verify stock. Please try again.");
    } finally {
      setIsVerifyingStock(false);
    }
  };

  const handleSaveJobCard = async () => {
    if (!validateJobCard()) return;

    try {
      const { _id, ...payload } = jobCard; // remove _id on create

      const numericStatus = Number(payload.status);
      if (isNaN(numericStatus)) payload.status = 1; // default active

      const res = id
        ? await jobCardService.update(id, payload) // update existing
        : await jobCardService.create(payload); // create new

      if (res.status) {
        await applyStatusAction(id || res.data?._id, res.data?.jobCardStatus);
        showSuccess("Success", "Job Card saved successfully");
        navigate(-1);
      } else {
        alert("Failed to save Job Card");
      }
    } catch (err) {
      console.error(err);
      alert("Something went wrong");
    }
  };

  {
    /* PRINT BUTTON CONDITION */
  }
  {
    jobCard.jobCardStatus?.toLowerCase() === "complete" &&
      Number(jobCard.status) === 1 && (
        <CustomButton colorScheme="blue" onClick={handlePrint}>
          Print
        </CustomButton>
      );
  }

  const calculateTotals = (batches = []) => {
    if (!Array.isArray(batches) || batches.length === 0) {
      return { orderQty: 0, productionQty: 0, pendingQty: 0, ups: 0 };
    }
    return batches.reduce(
      (totals, batch) => {
        const currentOrderQty = Number(batch.orderQty || batch.qty || batch.orderQuantity || 0);
        const currentUps = Number(batch.ups || 0);
        const currentProdQty = Number(batch.productionQty || 0);

        const orderQty = totals.orderQty + currentOrderQty;
        const productionQty = totals.productionQty + currentProdQty;
        const pendingQty = Math.max(0, orderQty - productionQty);
        const ups = totals.ups + currentUps;

        return {
          orderQty,
          productionQty,
          pendingQty,
          ups
        };
      },
      { orderQty: 0, productionQty: 0, pendingQty: 0, ups: 0 }
    );
  };

  const { totalUps, totalOrderQty, totalProductionQty } = useMemo(() => {
    return (jobCard.artworkDetails || []).reduce(
      (acc, row) => {
        let rowUps = 0;
        let rowTotals = { orderQty: 0, productionQty: 0 };

        if (Array.isArray(row?.artWorkBatches) && row.artWorkBatches.length > 0) {
          rowTotals = calculateTotals(row.artWorkBatches);
          rowUps = rowTotals.ups;
        } else {
          rowUps = parseInt(row?.ups) || 0;
          rowTotals = {
            orderQty: Number(row.orderQuantity || row.totalQuantity || 0),
            productionQty: Number(row?.productionQty || 0),
          };
        }

        acc.totalUps += rowUps;
        acc.totalOrderQty += rowTotals.orderQty;
        acc.totalProductionQty += rowTotals.productionQty;
        return acc;
      },
      { totalUps: 0, totalOrderQty: 0, totalProductionQty: 0 }
    );
  }, [jobCard.artworkDetails]);

  const renderColorCheckboxes = (sideKey) => (
    <HStack mb={2}>
      {["c", "m", "y", "k", "pantone"].map((colorKey) => (
        <Checkbox
          key={colorKey}
          colorScheme={
            colorKey === "c"
              ? "cyan"
              : colorKey === "m"
                ? "pink"
                : colorKey === "y"
                  ? "yellow"
                  : colorKey === "k"
                    ? "gray"
                    : "blue"
          }
          sx={{
            "& span.chakra-checkbox__control[data-checked]": {
              bg:
                colorKey === "c"
                  ? "cyan.500 !important"
                  : colorKey === "m"
                    ? "pink.500 !important"
                    : colorKey === "y"
                      ? "yellow.400 !important"
                      : colorKey === "k"
                        ? "black !important"
                        : "blue.500 !important",
              borderColor:
                colorKey === "c"
                  ? "cyan.500 !important"
                  : colorKey === "m"
                    ? "pink.500 !important"
                    : colorKey === "y"
                      ? "yellow.400 !important"
                      : colorKey === "k"
                        ? "black !important"
                        : "blue.500 !important",
            },
            "& span.chakra-checkbox__control[data-disabled][data-checked]": {
              bg:
                colorKey === "c"
                  ? "cyan.500 !important"
                  : colorKey === "m"
                    ? "pink.500 !important"
                    : colorKey === "y"
                      ? "yellow.400 !important"
                      : colorKey === "k"
                        ? "black !important"
                        : "blue.500 !important",
              borderColor:
                colorKey === "c"
                  ? "cyan.500 !important"
                  : colorKey === "m"
                    ? "pink.500 !important"
                    : colorKey === "y"
                      ? "yellow.400 !important"
                      : colorKey === "k"
                        ? "black !important"
                        : "blue.500 !important",
              opacity: "1 !important",
            },
          }}
          color="#4C585B"
          isChecked={jobCard[sideKey]?.colors?.[colorKey] || false}
          onChange={(e) => {
            const checked = e.target.checked;
            setJobCard((prev) => ({
              ...prev,
              [sideKey]: {
                ...prev[sideKey],
                colors: {
                  ...prev[sideKey].colors,
                  [colorKey]: checked,
                },
              },
            }));
          }}
        >
          {colorKey === "pantone" ? (
            <>
              PANTONE
              {jobCard[sideKey]?.pantoneInkCodes?.length > 0 && (
                <Text as="span" fontSize="0.85rem" fontWeight="normal">
                  {` : ${resolveInkIds(jobCard[sideKey].pantoneInkCodes)
                    .map((ink) => ink.materialName || ink.PANTONENAME || ink.name || "")
                    .join(" + ")}`}
                </Text>
              )}
            </>
          ) : (
            colorKey.toUpperCase()
          )}
        </Checkbox>
      ))}
    </HStack>
  );


  const validateJobCard = () => {
    let newErrors = {};

    // Required fields for write-only
    if (!jobCard.jobCardStatus || jobCard.jobCardStatus.trim() === "") {
      newErrors.jobCardStatus = "Job Card Status is required.";
    }

    if (
      jobCard.paperSheetQty === undefined ||
      jobCard.paperSheetQty === null ||
      jobCard.paperSheetQty === ""
    ) {
      newErrors.paperSheetQty = "Paper Sheet Qty is required";
    } else if (!/^\d+$/.test(String(jobCard.paperSheetQty))) {
      newErrors.paperSheetQty = "Only numbers allowed";
    }

    if (jobCard.jobCardStatus?.toLowerCase() === "complete") {
      if (
        jobCard.status === undefined ||
        jobCard.status === null ||
        jobCard.status === "" ||
        jobCard.status === "0" ||
        jobCard.status === "2"
      ) {
        newErrors.status = "Please select an active status.";
      }
    }

    // Stock verification validations
    if (jobCard.jobCardStatus === "stock_available" || jobCard.jobCardStatus === "stock_shortfall") {
      // Verified By is required
      if (!jobCard.stockVerifiedBy) {
        newErrors.stockVerifiedBy = "Verified By is required.";
      }
      // Verified At is required
      if (!jobCard.stockVerifiedAt) {
        newErrors.stockVerifiedAt = "Verified At is required.";
      }

      // Validate each material requirement row - only if user has started filling it
      // Note: itemType is auto-added when selecting checkbox, so we only validate
      // rows where user has actually selected an item OR entered a quantity
      const shortfallItems = jobCard.shortfallItems || [];
      const incompleteItems = shortfallItems.filter(
        // Only consider rows where user has actually started filling (item selected OR qty entered)
        item => item.item || item.required
      ).filter(
        // From those, find rows that are incomplete
        item => !item.itemType || !item.item || !item.required || item.required <= 0 || !item.unit
      );
      if (incompleteItems.length > 0) {
        newErrors.shortfallItems = "All material requirement rows must have Item Type, Item, Required Qty, and Unit filled.";
      }
    }

    // Shortfall items validation - at least one item required for stock_shortfall
    if (jobCard.jobCardStatus === "stock_shortfall") {
      const validShortfallItems = (jobCard.shortfallItems || []).filter(
        item => item.itemType && item.item && item.required > 0 && item.unit
      );
      if (validShortfallItems.length === 0) {
        newErrors.shortfallItems = "At least one material requirement with valid item selection, required quantity, and unit is required when status is Stock Shortfall.";
      }
    }

    if (jobCard.sheetSize && String(jobCard.sheetSize).length > 20) {
      newErrors.sheetSize = "Maximum 20 digits allowed";
    }
    if (jobCard.hasExtraSheet === "Yes") {
      if (jobCard.wastage === undefined || jobCard.wastage === null || String(jobCard.wastage).trim() === "") {
        newErrors.wastage = "Extra Sheet is required";
      } else if (String(jobCard.wastage).length > 20) {
        newErrors.wastage = "Maximum 20 digits allowed";
      }
    }
    if (jobCard.paperCut === undefined || jobCard.paperCut === null || String(jobCard.paperCut).trim() === "") {
      newErrors.paperCut = "Paper cut is required";
    } else if (String(jobCard.paperCut).length > 20) {
      newErrors.paperCut = "Maximum 20 digits allowed";
    }
    if (jobCard.trimWaste && String(jobCard.trimWaste).length > 20) {
      newErrors.trimWaste = "Maximum 20 characters allowed";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const scrollToFirstError = () => {
    setTimeout(() => {
      const errorElement = document.querySelector(
        '[aria-invalid="true"], [data-invalid], .chakra-form__error-message, [role="alert"]'
      );
      if (errorElement) {
        errorElement.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof errorElement.focus === 'function') {
          errorElement.focus({ preventScroll: true });
        }
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    }, 250);
  };

  const handleSubmit = async () => {
    if (!jobCard.status) {
      setErrors((prev) => ({ ...prev, status: "Status is required." }));
      scrollToFirstError();
      return;
    }

    if (!validateJobCard()) {
      scrollToFirstError();
      return;
    }

    try {
      const payload = {
        ...jobCard,
        // Backend handles ObjectId normalization automatically
        // Only keep type conversions that are NOT ObjectId related
        productInformation: (jobCard.productInformation || []).map((pi) => ({
          ...pi,
          ups: pi.ups != null ? String(pi.ups) : null, // Keep: number→string conversion
        })),
        products: jobCard.products?.map((p) => ({
          ...p,
          pesting: p.pesting !== "No" ? p.pesting : null,
          backToBackPesting:
            p.backToBackPesting !== "No" ? p.backToBackPesting : null,
        })),
        pesting: jobCard.pesting !== "No" ? jobCard.pesting : null,
        backToBackPesting:
          jobCard.backToBackPesting !== "No" ? jobCard.backToBackPesting : null,
      };

      const res = id
        ? await jobCardService.update(id, payload)
        : await jobCardService.create(payload);

      if (res.status) {
        const savedId = id || res.data?._id;
        try {
          await applyStatusAction(savedId, res.data?.jobCardStatus);
        } catch (actionErr) {
          showError("Saved, but the status was not changed", actionErr?.data?.message || actionErr?.message || "Status change failed");
          if (!id && savedId) navigate(`/admin/job-card-generate/update/${savedId}`, { replace: true });
          return;
        }
        showSuccess("Success", "Job Card saved successfully");
        navigate("/admin/job-card-generate", { replace: true });
      } else {
        showError("Error", res.message || "Failed to save Job Card");
      }
    } catch (err) {
      let errorMessage = "Something went wrong";
      if (err.data) {
        if (err.data.errors && Array.isArray(err.data.errors) && err.data.errors.length > 0) {
          errorMessage = err.data.errors.join(", ");
        } else if (err.data.message) {
          errorMessage = err.data.message;
        }
      } else if (err.message) {
        errorMessage = err.message;
      }
      showError("Error", errorMessage);
    }
  };

  // Handler for creating Material Requisition from Job Card shortfall items (Phase 1 - old method)
  const handleCreateMR = async () => {
    if (!id) {
      showError("Error", "Please save the Job Card first before creating Material Requisition");
      return;
    }

    if (jobCard.mrCreated) {
      showError("Error", "Material Requisition has already been created for this Job Card");
      return;
    }

    if (jobCard.jobCardStatus !== "stock_shortfall") {
      showError("Error", "Material Requisition can only be created for Job Cards with Stock Shortfall status");
      return;
    }

    const validShortfallItems = (jobCard.shortfallItems || []).filter(
      item => item.itemType && item.item && item.required > 0
    );

    if (validShortfallItems.length === 0) {
      showError("Error", "No valid shortfall items to create Material Requisition");
      return;
    }

    try {
      const response = await materialRequisitionService.createFromJobCard(id, {
        urgencyLevel: "high",
        remarks: `Auto-generated from Job Card stock shortfall`,
      });

      if (response.status || response.data) {
        const mrData = response.data?.data || response.data;
        showSuccess("Success", `Material Requisition ${mrData?.requisitionNo || ""} created successfully`);

        // Update local state to reflect MR created
        setJobCard(prev => ({
          ...prev,
          mrCreated: true,
          materialRequisitionId: mrData?._id || null,
        }));

        // Open the newly created MR in edit mode
        navigate(`/admin/inventory/material-requisition/edit/${mrData?._id}`);
      } else {
        showError("Error", "Failed to create Material Requisition");
      }
    } catch (err) {
      console.error("Error creating MR from Job Card:", err);
      showError("Error", err.response?.data?.message || err.message || "Failed to create Material Requisition");
    }
  };

  // Handler for creating Material Requisition from Job Card and navigating to edit
  const handleCreateSimpleMR = async () => {
    if (!id) {
      showError("Error", "Please save the Job Card first before creating Material Requisition");
      return;
    }

    if (jobCard.mrCreated) {
      showError("Error", "Material Requisition has already been created for this Job Card");
      return;
    }

    try {
      const response = await materialRequisitionService.createSimpleFromJobCard(id, {
        urgencyLevel: "normal",
        remarks: `Auto-generated from Job Card`,
      });

      if (response.status || response.data) {
        const mrData = response.data?.data || response.data;
        showSuccess("Success", `Material Requisition ${mrData?.requisitionNo || ""} created successfully`);

        // Update local state to reflect MR created
        setJobCard(prev => ({
          ...prev,
          mrCreated: true,
          materialRequisitionId: mrData?._id || null,
        }));

        // Open the newly created MR in edit mode
        navigate(`/admin/inventory/material-requisition/edit/${mrData?._id}`);
      } else {
        showError("Error", "Failed to create Material Requisition");
      }
    } catch (err) {
      console.error("Error creating MR from Job Card:", err);
      showError("Error", err.response?.data?.message || err.message || "Failed to create Material Requisition");
    }
  };

  return (
    <>
      <Helmet>
        <title>JobCard</title>
        <style>{`
          ${jobCardPrintPageStyle}

          /* Screen: hide dedicated print layout */
          .job-card-print-only {
            display: none !important;
          }

          /* Screen only: hide legacy print-only elements */
          .print-page-footer { display: none !important; }
          .print-doc-title   { display: none !important; }
          .print-logo-container { display: none !important; }
          .print-logo        { display: none !important; }
          .print-page2 { display: none !important; }

          /* ══════════════════════════════════════════
             A4 PAGE SETUP
          ══════════════════════════════════════════ */
          @media print {
            /* Hide on-screen form; show JobCardPrintView */
            #jobCardScreenForm,
            #jobCardScreenForm *,
            .print-page2,
            .print-page2 * {
              display: none !important;
              visibility: hidden !important;
            }

            .job-card-print-only,
            .job-card-print-only * {
              visibility: visible !important;
            }

            .job-card-print-only {
              display: block !important;
              position: static !important;
              width: 100% !important;
              max-width: 100% !important;
              height: auto !important;
              min-height: auto !important;
              max-height: none !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: visible !important;
              background: #ffffff !important;
              page-break-before: avoid !important;
              page-break-after: avoid !important;
              page-break-inside: avoid !important;
              break-before: avoid !important;
              break-after: avoid !important;
              break-inside: avoid !important;
            }

            .job-card-print-only .jc-wrapper {
              width: 263.75mm !important;
              max-width: none !important;
              zoom: 0.796 !important;
              padding: 7px 14px !important;
              transform-origin: top left !important;
            }

            .job-card-print-only table { display: table !important; }
            .job-card-print-only thead { display: table-header-group !important; }
            .job-card-print-only tbody { display: table-row-group !important; }
            .job-card-print-only tr { display: table-row !important; }
            .job-card-print-only th,
            .job-card-print-only td { display: table-cell !important; }
            .job-card-print-only .chakra-stack,
            .job-card-print-only .chakra-hstack { display: flex !important; flex-direction: row !important; }
            .job-card-print-only .chakra-vstack { display: flex !important; flex-direction: column !important; }
            .job-card-print-only img { display: inline-block !important; }

            /* Absolute first step: Remove everything flagged to hide */
            [data-print-hide="true"], 
            [area="sidebar"], 
            [area="topbar"],
            .chakra-grid > *:nth-child(-n+2) {
              display: none !important;
              visibility: hidden !important;
              height: 0 !important;
              width: 0 !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: hidden !important;
              position: absolute !important;
              top: -9999px !important;
            }


            /* ══════════════════════════════════════
               1. COLLAPSE THE ENTIRE SHELL EXCEPT
                  THE PRINT AREA
            ══════════════════════════════════════ */

            /*
             * MasterLayout renders a CSS Grid:
             *   templateColumns: "sidebarWidth 1fr"
             * In print we flatten the entire grid so
             * the job card is the only thing visible.
             */
            /* ── HTML/BODY/ROOT: Reset to basic block flow ── */
            html, body {
              margin: 0 !important;
              padding: 0 !important;
              height: auto !important;
              min-height: 0 !important;
              background: #fff !important;
              width: 100% !important;
              max-width: 100% !important;
              overflow: visible !important;
              display: block !important;
            }

            /* ── ANCESTORS: Flatten the shell for print ── */
            #root, 
            #root > div, 
            .chakra-grid, 
            .chakra-grid__item[area="main"], 
            .chakra-grid__item[area="main"] > .chakra-box,
            .chakra-grid__item[area="main"] > .chakra-box > .chakra-box {
              display: contents !important;
              width: 100% !important;
              max-width: 100% !important;
              height: auto !important;
              min-height: 0 !important;
              margin: 0 !important;
              padding: 0 !important;
              overflow: visible !important;
              background: transparent !important;
              border: none !important;
              box-shadow: none !important;
              position: static !important;
            }


            /* ── Hide sidebar, topbar, footer, copyright ── */
            [area="sidebar"],
            [class*="sidebar"],
            [class*="Sidebar"],
            nav,
            header,
            aside,
            footer,
            [role="navigation"],
            [role="banner"],
            [role="complementary"] {
              display: none !important;
            }

            /* ── Hide every Grid/GridItem except the main content one ──
               Avoid :has() here; some print engines still don't support it reliably. */
            .chakra-grid > * {
              display: none !important;
            }
            /* Screen form stays hidden; JobCardPrintView uses .print-content on body */

            /* Already handled by broader hide rule above */

            /* ── Hide all buttons, interactive chrome, etc ── */
            button,
            [role="button"],
            .chakra-toast,
            .chakra-modal__overlay,
            .chakra-modal__header,
            .chakra-modal__footer,
            .chakra-modal__close-btn,
            /* [class*="portal"] - REMOVED to allow modal print */
            script {
              display: none !important;
            }
 
            /* Flatten Modal containers so content is visible */
            .chakra-modal__content-container,
            .chakra-modal__content,
            .chakra-modal__body {
              display: contents !important;
              padding: 0 !important;
              margin: 0 !important;
            }

            /* ══════════════════════════════════════
               2. MAIN CONTENT AREA — FULL A4 WIDTH
            ══════════════════════════════════════ */

            /*
             * MasterLayout's main GridItem has p={2},
             * the inner white Box has p={2}, and
             * FormLayout inner Box has px=3 / pb=20.
             * We strip all of those.
             */
            .chakra-grid__item,
            .chakra-grid__item > .chakra-box,
            .chakra-grid__item > .chakra-box > .chakra-box {
              width: 100% !important;
              max-width: 100% !important;
              padding: 0 !important;
              margin: 0 !important;
              overflow: visible !important;
              background: #fff !important;
              border-radius: 0 !important;
              box-shadow: none !important;
              height: auto !important;
              display: block !important;
              position: static !important;
              min-height: 0 !important;
            }

            /*
             * FormLayout outer Box: flex column
             * FormLayout inner Box: overflowY auto / overflowX hidden
             * Both must be visible and block.
             */
            #jobCardScreenForm {
              display: none !important;
              visibility: hidden !important;
            }

            /* ══════════════════════════════════════
               3. SECTIONLAYOUT — UNDO CHAKRA CENTER
            ══════════════════════════════════════ */

            /*
             * SectionLayout uses Chakra <Center> which
             * compiles to: display:flex; align-items:center;
             * justify-content:center
             * This centres content horizontally, producing
             * large grey margins in print.
             * We override to block / full-width.
             */
            .chakra-center {
              display: block !important;
              align-items: unset !important;
              justify-content: unset !important;
              width: 100% !important;
              max-width: 100% !important;
              padding-top: 2px !important;
              padding-bottom: 2px !important;
            }

            /* ══════════════════════════════════════
               4. CHAKRA TABLE — BORDERS + ROW INTEGRITY
            ══════════════════════════════════════ */

            table {
              width: 100% !important;
              border-collapse: collapse !important;
              table-layout: auto !important;
              page-break-inside: auto !important;
            }

            /* Repeat header on every new page */
            thead {
              display: table-header-group !important;
            }

            tfoot {
              display: table-footer-group !important;
            }

            /* Never split a row across pages */
            tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }

            /*
             * rowSpan={2} cells (Front/Back rows):
             * browser MUST keep both rows on same page.
             */
            td[rowspan],
            th[rowspan] {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
              vertical-align: middle !important;
            }

            /* Force Chakra inline border styles to print */
            th, td {
              border: 1px solid #CBD5E0 !important;
              padding: 6px 8px !important;
              font-size: 11px !important;
              word-break: break-word !important;
              line-height: 1.5 !important;
            }

            thead th {
              background-color: #F7FAFC !important;
              font-weight: 700 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }

            /* ══════════════════════════════════════
               5. CHAKRA COMPONENT OVERRIDES
            ══════════════════════════════════════ */

            /* Inputs inside table cells */
            .chakra-input,
            input {
              border: 1px solid #CBD5E0 !important;
              background: transparent !important;
              height: auto !important;
              padding: 2px 4px !important;
              font-size: 11px !important;
              box-shadow: none !important;
              outline: none !important;
            }

            /* Selects */
            select, .chakra-select {
              appearance: none !important;
              -webkit-appearance: none !important;
              border: 1px solid #CBD5E0 !important;
              background: transparent !important;
              font-size: 11px !important;
              box-shadow: none !important;
              padding: 2px 4px !important;
            }

            /* Checkbox — preserve checked fill */
            .chakra-checkbox__control {
              border: 1.5px solid #4A5568 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }

            /* Dividers */
            hr, .chakra-divider {
              border-color: #4A5568 !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              margin: 4px 0 !important;
            }

            /* ══════════════════════════════════════
               7. PRINT-ONLY 2-COLUMN FORM GRID
            ══════════════════════════════════════ */

            /*
             * Deterministic approach:
             * .print-grid-2col is added as className to the
             * Basic Info, Paper Details, and Sheet Info SimpleGrids.
             * This bypasses Chakra's CSS custom property system
             * for grid-template-columns. Screen layout: unchanged.
             */
            .print-form-grid {
              display: grid !important;
              grid-template-columns: repeat(6, 1fr) !important;
              gap: 12px 20px !important;
              width: 100% !important;
            }
            .print-span-2 { grid-column: span 2 !important; }
            .print-span-3 { grid-column: span 3 !important; }
            .print-span-4 { grid-column: span 4 !important; }
            .print-span-6 { grid-column: span 6 !important; }

            /* Hide checkbox custom colors in print */
            @media print {
              .chakra-checkbox__control { 
                background-color: transparent !important; 
                border-color: #CBD5E0 !important;
              }
              .chakra-checkbox__control[data-checked] svg {
                color: #000 !important;
              }
            }

            .print-form-grid-old {
              display: grid !important;
              grid-template-columns: 1fr 1fr !important;
              gap: 12px 20px !important;
              width: 100% !important;
            }

            /* Each FormControl fills its grid cell cleanly */
            .print-form-grid > .chakra-form-control {
              width: 100% !important;
              min-width: 0 !important;
              break-inside: avoid !important;
              page-break-inside: avoid !important;
            }

            /* Label + input row inside each cell */
            .print-form-grid .chakra-flex {
              align-items: center !important;
              gap: 6px !important;
              min-width: 0 !important;
            }

            .print-form-grid .chakra-form__label {
              min-width: 90px !important;
              max-width: 90px !important;
              font-size: 10px !important;
              font-weight: 600 !important;
              margin-bottom: 0 !important;
              white-space: nowrap !important;
            }

            .print-form-grid .chakra-input,
            .print-form-grid input {
              flex: 1 !important;
              min-width: 0 !important;
              height: auto !important;
              padding: 2px 4px !important;
              font-size: 10px !important;
            }

            /*
             * Colours / Plates block:
             * .print-colours-grid is added as className to the
             * 4-column SimpleGrid containing:
             *   Front Colours | Back Colours
             *   Front Plates  | Back Plates
             * 4 items ÷ 2 columns = exact 2×2 grid automatically.
             */
            .print-colours-grid {
              display: grid !important;
              grid-template-columns: 1fr 1fr !important;
              gap: 4px 12px !important;
              width: 100% !important;
              margin: 4px 0 !important;
            }

            /* Each colour/plate cell: label bold + value inline */
            .print-colours-grid > .chakra-box {
              display: flex !important;
              align-items: center !important;
              gap: 4px !important;
              font-size: 11px !important;
              white-space: nowrap !important;
              break-inside: avoid !important;
              page-break-inside: avoid !important;
            }

            /* ── Print-only border removal for specific fields ── */
            .print-no-border .chakra-input,
            .print-no-border input {
              border: none !important;
              background: transparent !important;
              padding-left: 0 !important;
              box-shadow: none !important;
            }

            .job-card-no-field input {
              font-weight: bold !important;
              font-size: 16px !important;
            }


            /* ── Hide MasterLayout copyright from print only ── */
            .chakra-grid__item > .chakra-box > .chakra-box:last-child {
              display: none !important;
            }
            .chakra-stack,
            .chakra-flex {
              width: 100% !important;
              overflow: visible !important;
            }

            /* FormControl labels */
            .chakra-form__label {
              margin-bottom: 2px !important;
              font-size: 11px !important;
            }

            /* Headings */
            h1, h2, h3, h4, h5, h6 {
              page-break-after: avoid !important;
              break-after: avoid !important;
              font-size: inherit !important;
            }

            /* ══════════════════════════════════════
               6. ORPHAN / WIDOW CONTROL
            ══════════════════════════════════════ */
            p, li {
              orphans: 3;
              widows: 3;
            }

            /* ── Print-only document title ── */
            .print-doc-title {
              display: block !important;
              text-align: center !important;
              font-size: 16px !important;
              font-weight: 700 !important;
              margin: 0 0 5px 0 !important;
              padding: 0 !important;
              letter-spacing: 0.5px !important;
              color: #2D3748 !important;
              page-break-before: avoid !important;
            }

            .print-logo-container {
              display: flex !important;
              justify-content: center !important;
              width: 100% !important;
              margin: 0 0 2px 0 !important;
              padding: 0 !important;
            }



            .print-logo {
              display: block !important;
              height: 40px !important;
              width: auto !important;
            }
          }

          /* Screen: hide page-2 artwork table */
          .print-page2 {
            display: none !important;
          }

        `}</style>
      </Helmet>
      <div ref={printRef} id="jobCardScreenForm" className="job-card-screen-form" style={{ marginTop: 0, paddingTop: 0 }}>
        {/* Print-only Logo & Title */}
        <Flex
          className="print-header-container"
          display="none"
          _print={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 4, px: 2 }}
        >
          <Image
            src={defaultLogo}
            alt="Parth Offset"
            h="30px"
            w="auto"
            fallbackSrc={defaultLogo}
          />
          <Heading as="h1" fontSize="18px" fontWeight="700" m={0}>
            Job Card
          </Heading>
        </Flex>
        <FormLayout>
          <JobCardGenerateHeaderSection
            jobCard={jobCard}
            setJobCard={setJobCard}
            errors={errors}
            setErrors={setErrors}
            isReadOnly={isReadOnly}
            id={id}
            dateInputRef={dateInputRef}
            sheetSizeDimensions={sheetSizeDimensions}
            setSheetSizeDimensions={setSheetSizeDimensions}
            jobSizeDimensions={jobSizeDimensions}
            setJobSizeDimensions={setJobSizeDimensions}
            toggleError={toggleError}
            setToggleError={setToggleError}
          />
          <Divider borderColor="gray.700" my={6} />

          {false && (
            <>
              {/* Basic Info */}
              <SectionLayout>
                <Flex className="print-form-grid" wrap="wrap" gap={10} w={"100%"}>


                  <FormControl w="auto" className="print-span-3 print-no-border">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Date
                      </FormLabel>
                      <InputGroup maxW="180px">
                        <Input
                          as={InputMask}
                          mask="99/99/9999"
                          placeholder="DD/MM/YYYY"
                          value={toDisplayDate(jobCard.date)}
                          onChange={(e) => {
                            const stateDate = toStateDate(e.target.value);
                            setJobCard({ ...jobCard, date: stateDate });
                          }}
                          isReadOnly={isReadOnly || !!id}
                          style={{
                            height: "1.5rem",
                            fontSize: "0.75rem",
                            backgroundColor: (isReadOnly || !!id) ? "#F7FAFC" : "#E2E8F0",
                          }}
                        />
                        {!(isReadOnly || !!id) && (
                          <InputRightElement h="1.5rem">
                            <CalendarIcon
                              cursor="pointer"
                              color="gray.500"
                              fontSize="0.8rem"
                              onClick={() => dateInputRef.current?.showPicker()}
                            />
                          </InputRightElement>
                        )}
                      </InputGroup>
                      <Input
                        type="date"
                        ref={dateInputRef}
                        value={jobCard.date ? jobCard.date.split("T")[0] : ""}
                        onChange={(e) =>
                          setJobCard({ ...jobCard, date: e.target.value })
                        }
                        style={{
                          position: "absolute",
                          visibility: "hidden",
                          width: 0,
                          height: 0,
                        }}
                      />
                    </Flex>
                  </FormControl>

                  {/* <FormControl w="auto">
                <Flex align="center" gap={2}>
                  <FormLabel minW="fit-content" mb={0}>
                    P.O. Date
                  </FormLabel>
                  <InputGroup maxW="180px">
                    <Input
                      as={InputMask}
                      mask="99/99/9999"
                      placeholder="DD/MM/YYYY"
                      value={toDisplayDate(jobCard.poDate)}
                      onChange={(e) => {
                        const stateDate = toStateDate(e.target.value);
                        setJobCard({ ...jobCard, poDate: stateDate });
                      }}
                      isReadOnly={isReadOnly || !!id}
                      variant="unstyled"
                      px={2}
                      border="none"
                      boxShadow="none"
                      _focus={{ boxShadow: "none", border: "none" }}
                      _hover={{ border: "none" }}
                      style={{
                        height: "1.5rem",
                        fontSize: "0.85rem",
                        backgroundColor: (isReadOnly || !!id) ? "transparent" : "#E2E8F0",
                      }}
                    />
                    {!(isReadOnly || !!id) && (
                      <InputRightElement h="1.5rem">
                        <CalendarIcon
                          cursor="pointer"
                          color="gray.500"
                          fontSize="0.8rem"
                          onClick={() => poDateInputRef.current?.showPicker()}
                        />
                      </InputRightElement>
                    )}
                  </InputGroup>
                  <Input
                    type="date"
                    ref={poDateInputRef}
                    value={jobCard.poDate ? jobCard.poDate.split("T")[0] : ""}
                    onChange={(e) =>
                      setJobCard({ ...jobCard, poDate: e.target.value })
                    }
                    style={{
                      position: "absolute",
                      visibility: "hidden",
                      width: 0,
                      height: 0,
                    }}
                  />
                </Flex>
              </FormControl> */}

                  <FormControl w="auto" className="print-span-3 print-no-border job-card-no-field">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Job Card No
                      </FormLabel>
                      <CustomInput
                        maxW="300px"
                        value={
                          jobCard.jobCardNo?.jobCardNo || jobCard.jobCardNo || ""
                        }
                        onChange={(e) =>
                          setJobCard({ ...jobCard, jobCardNo: e.target.value })
                        }
                        isReadOnly={isReadOnly || !!id}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: (isReadOnly || !!id) ? "#F7FAFC" : "#E2E8F0",
                        }}
                      />
                    </Flex>
                  </FormControl>
                </Flex>
              </SectionLayout>
              <Divider borderColor="gray.700" my={6} />
              {/* Paper Details */}
              <SectionLayout>
                <Flex className="print-form-grid" wrap="wrap" gap={10} w={"100%"}>
                  <FormControl w="auto" className="print-span-2">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Category
                      </FormLabel>
                      <CustomInput
                        maxW="300px"
                        value={jobCard.categoryName || ""}
                        isReadOnly={true}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: "#F7FAFC",
                        }}
                      />
                    </Flex>
                  </FormControl>
                  <FormControl w="auto" className="print-span-2">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Paper Type
                      </FormLabel>
                      <CustomInput
                        maxW="300px"
                        value={jobCard.paperType?.name || jobCard.paperTypeLabel || jobCard.paperType || ""}
                        onChange={(e) =>
                          setJobCard({ ...jobCard, paperType: e.target.value })
                        }
                        isReadOnly={isReadOnly || !!id}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: (isReadOnly || !!id) ? "#F7FAFC" : "#E2E8F0",
                        }}
                      />
                    </Flex>
                  </FormControl>
                  <FormControl w="auto" className="print-span-2">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        GSM
                      </FormLabel>
                      <CustomInput
                        maxW="180px"
                        value={jobCard.gsm}
                        isReadOnly
                        placeholder="Auto-filled from Artwork"
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </Flex>
                  </FormControl>

                  <FormControl w="auto" className="print-span-3">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Quality
                      </FormLabel>
                      {/* <CustomInput
                  value={jobCard.quality}
                  onChange={(e) =>
                    setJobCard({ ...jobCard, quality: e.target.value })
                  }
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                /> */}
                      <CustomInput
                        maxW="180px"
                        label="Quality"
                        value={jobCard.quality}
                        onChange={(e) =>
                          setJobCard((prev) => ({
                            ...prev,
                            quality: e.target.value,
                          }))
                        }
                        isReadOnly={isReadOnly}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                        }}
                      />
                    </Flex>
                  </FormControl>

                  <FormControl w="auto" className="print-span-3">
                    <Flex align="center" gap={2}>
                      <FormLabel minW="fit-content" mb={0}>
                        Mill
                      </FormLabel>
                      <CustomInput
                        maxW="180px"
                        value={jobCard.mill}
                        onChange={(e) =>
                          setJobCard({ ...jobCard, mill: e.target.value })
                        }
                        isReadOnly={isReadOnly}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                        }}
                      />
                    </Flex>
                  </FormControl>
                </Flex>
              </SectionLayout>
              <Divider borderColor="gray.700" my={6} />
              {/* Sheet Info */}
              <SectionLayout>
                <PaperCutSelector
                  value={jobCard.paperCut}
                  onChange={(val) => setJobCard({ ...jobCard, paperCut: val })}
                  isReadOnly={isReadOnly}
                  error={errors.paperCut}
                />
                <Flex className="print-form-grid" wrap="wrap" gap={6} rowGap={3} w="100%">
                  <FormControl w="auto" isInvalid={errors.sheetSize}>
                    <CustomFormLabel>Paper Size (Inch)</CustomFormLabel>
                    <HStack align="center" spacing={1}>
                      <CustomInput
                        placeholder="L"
                        value={sheetSizeDimensions.length}
                        onChange={(e) => {
                          const newVal = e.target.value;
                          if (!/^\d*\.?\d*$/.test(newVal)) return;
                          setSheetSizeDimensions((prev) => {
                            const newDims = { ...prev, length: newVal };
                            const sizeStr = `${newDims.length}x${newDims.width}`;
                            setJobCard((s) => ({ ...s, sheetSize: sizeStr }));
                            return newDims;
                          });
                        }}
                        isReadOnly={isReadOnly}
                        style={{
                          height: "1.8rem",
                          fontSize: "0.8rem",
                          backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                          maxWidth: "75px"
                        }}
                      />
                      <Box color="gray.400" fontSize="xs">x</Box>
                      <CustomInput
                        placeholder="W"
                        value={sheetSizeDimensions.width}
                        onChange={(e) => {
                          const newVal = e.target.value;
                          if (!/^\d*\.?\d*$/.test(newVal)) return;
                          setSheetSizeDimensions((prev) => {
                            const newDims = { ...prev, width: newVal };
                            const sizeStr = `${newDims.length}x${newDims.width}`;
                            setJobCard((s) => ({ ...s, sheetSize: sizeStr }));
                            return newDims;
                          });
                        }}
                        isReadOnly={isReadOnly}
                        style={{
                          height: "1.8rem",
                          fontSize: "0.8rem",
                          backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                          maxWidth: "75px"
                        }}
                      />
                    </HStack>
                  </FormControl>

                  <FormControl w="auto">
                    <CustomFormLabel>Paper Size (CM)</CustomFormLabel>
                    <HStack align="center" spacing={1}>
                      <CustomInput
                        placeholder="L"
                        value={sheetSizeDimensions.length ? (Number(sheetSizeDimensions.length) * 2.54).toFixed(2) : ""}
                        isReadOnly={true}
                        style={{
                          height: "1.8rem",
                          fontSize: "0.8rem",
                          backgroundColor: "#F7FAFC",
                          maxWidth: "80px"
                        }}
                      />
                      <Box color="gray.400" fontSize="xs">x</Box>
                      <CustomInput
                        placeholder="W"
                        value={sheetSizeDimensions.width ? (Number(sheetSizeDimensions.width) * 2.54).toFixed(2) : ""}
                        isReadOnly={true}
                        style={{
                          height: "1.8rem",
                          fontSize: "0.8rem",
                          backgroundColor: "#F7FAFC",
                          maxWidth: "80px"
                        }}
                      />
                    </HStack>
                  </FormControl>
                  <FormControl w="auto" isRequired isInvalid={errors.paperSheetQty}>
                    <CustomFormLabel>Paper Sheet Qty</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={jobCard.totalSheet || ""}
                      isReadOnly={true}
                      placeholder="Calculated"
                      style={{
                        height: "1.8rem",
                        fontSize: "0.8rem",
                        backgroundColor: "#F7FAFC",
                        maxWidth: "120px"
                      }}
                    />
                    {errors.paperSheetQty && (
                      <Text color="red.500" fontSize="xs" mt={1}>
                        {errors.paperSheetQty}
                      </Text>
                    )}
                  </FormControl>

                  <FormControl w="auto" isInvalid={errors.jobSheetQuantity}>
                    <CustomFormLabel>Job Sheet Qty</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={jobCard.jobSheetQuantity || ""}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "" || /^\d*$/.test(val)) {
                          setJobCard({ ...jobCard, jobSheetQuantity: val });
                          if (errors.jobSheetQuantity) {
                            setErrors({ ...errors, jobSheetQuantity: "" });
                          }
                        }
                      }}
                      placeholder="Job Sheet Qty"
                      style={{
                        height: "1.8rem",
                        fontSize: "0.8rem",
                        backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                        maxWidth: "120px"
                      }}
                    />
                  </FormControl>

                  <FormControl isRequired w="auto" isInvalid={errors.wastage}>
                    <CustomFormLabel>Extra Sheet</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={jobCard.wastage || ""}
                      maxLength={20}
                      onChange={(e) => {
                        const val = e.target.value.replace(/[^0-9]/g, "");
                        setJobCard({ ...jobCard, wastage: val });
                      }}
                      isReadOnly={isReadOnly}
                      style={{
                        height: "1.8rem",
                        fontSize: "0.8rem",
                        backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                        maxWidth: "100px"
                      }}
                    />
                    {errors.wastage && (
                      <Text color="red.500" fontSize="xs" mt={1}>
                        {errors.wastage}
                      </Text>
                    )}
                  </FormControl>

                  <FormControl w="auto" isInvalid={errors.totalJobSheetQty}>
                    <CustomFormLabel>Total Job Sheet Qty</CustomFormLabel>
                    <CustomInput
                      type="number"
                      value={jobCard.totalJobSheetQty || ""}
                      isReadOnly={true}
                      placeholder="Calculated"
                      style={{
                        height: "1.8rem",
                        fontSize: "0.8rem",
                        backgroundColor: "#F7FAFC",
                        maxWidth: "120px"
                      }}
                    />
                  </FormControl>

                  <FormControl w="auto" isInvalid={errors.trimWaste}>
                    <CustomFormLabel>Trim Waste</CustomFormLabel>
                    <CustomInput
                      type="text"
                      value={jobCard.trimWaste}
                      maxLength={20}
                      onChange={(e) => {
                        setJobCard({ ...jobCard, trimWaste: e.target.value });
                      }}
                      isReadOnly={isReadOnly}
                      style={{
                        height: "1.8rem",
                        fontSize: "0.8rem",
                        backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                        minWidth: "110px",
                        width: "110px"
                      }}
                    />
                  </FormControl>



                  <HStack gridColumn={{ lg: "span 4" }} w="fit-content" spacing={2} align="flex-start">
                    <FormControl isInvalid={errors.jobSize}>
                      <CustomFormLabel>
                        Sheet Size{" "}
                        <Text as="span" fontSize="xs" fontWeight="semibold" color="gray.600">
                          (inch)
                        </Text>
                      </CustomFormLabel>
                      <HStack align="center" spacing={2}>
                        <CustomInput
                          placeholder="L"
                          value={jobSizeDimensions.length}
                          onChange={(e) => {
                            const newVal = e.target.value;

                            // Allow only numbers and decimals
                            if (!/^\d*\.?\d*$/.test(newVal)) return;

                            setJobSizeDimensions((prev) => {
                              const newDims = { ...prev, length: newVal };
                              const sizeStr = `${newDims.length}x${newDims.width}`;
                              setJobCard((s) => ({ ...s, jobSize: sizeStr }));
                              return newDims;
                            });
                          }}
                          isReadOnly={isReadOnly}
                          style={{
                            height: "1.8rem",
                            fontSize: "0.8rem",
                            backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                            maxWidth: "80px"
                          }}
                        />
                        <Box color="gray.400" fontSize="xs">x</Box>
                        <CustomInput
                          placeholder="B"
                          value={jobSizeDimensions.width}
                          onChange={(e) => {
                            const newVal = e.target.value;

                            // Allow only numbers and decimals
                            if (!/^\d*\.?\d*$/.test(newVal)) return;

                            setJobSizeDimensions((prev) => {
                              const newDims = { ...prev, width: newVal };
                              const sizeStr = `${newDims.length}x${newDims.width}`;
                              setJobCard((s) => ({ ...s, jobSize: sizeStr }));
                              return newDims;
                            });
                          }}
                          isReadOnly={isReadOnly}
                          style={{
                            height: "1.8rem",
                            fontSize: "0.8rem",
                            backgroundColor: isReadOnly ? "#F7FAFC" : "transparent",
                            maxWidth: "80px"
                          }}
                        />
                      </HStack>
                    </FormControl>

                    <FormControl>
                      <CustomFormLabel>
                        Sheet Size{" "}
                        <Text as="span" fontSize="xs" fontWeight="semibold" color="gray.600">
                          (cm)
                        </Text>
                      </CustomFormLabel>
                      <HStack align="center" spacing={2}>
                        <CustomInput
                          placeholder="L"
                          value={
                            jobSizeDimensions.length
                              ? (Number(jobSizeDimensions.length) * 2.54).toFixed(2)
                              : ""
                          }
                          isReadOnly={true}
                          style={{
                            height: "1.8rem",
                            fontSize: "0.8rem",
                            backgroundColor: "#F7FAFC",
                            maxWidth: "80px"
                          }}
                        />
                        <Box color="gray.400" fontSize="xs">x</Box>
                        <CustomInput
                          placeholder="B"
                          value={
                            jobSizeDimensions.width
                              ? (Number(jobSizeDimensions.width) * 2.54).toFixed(2)
                              : ""
                          }
                          isReadOnly={true}
                          style={{
                            height: "1.8rem",
                            fontSize: "0.8rem",
                            backgroundColor: "#F7FAFC",
                            maxWidth: "80px"
                          }}
                        />
                      </HStack>
                    </FormControl>
                  </HStack>



                </Flex>
              </SectionLayout>
              <Divider borderColor="gray.700" my={6} />
            </>
          )}
          <JobCardRelease jobCardId={id} isReadOnly={isReadOnly} />
          <JobCardInk jobCardId={id} />
          {/* Printing Front/Back */}
          <SectionLayout>
            <SimpleGrid spacing={0} w="100%">
              {/* ---------- FRONT SIDE ---------- */}
              <Box pointerEvents="none" opacity={0.95}>
                <SimpleGrid spacing={6}>
                  {/* Front Side */}
                  <Box
                    p={3}
                    borderRight={{ base: "none", md: "1px solid #E2E8F0" }}
                    borderColor="#CBD5E0"
                  >
                    <Heading size="xs" color="#4C585B" mb={2}>
                      Printing Front :
                    </Heading>

                    {renderColorCheckboxes("printingFrontSide")}
                  </Box>
                </SimpleGrid>

                <SimpleGrid spacing={6}>
                  {/* Back Side */}
                  <Box p={3} pointerEvents="none" opacity={0.95}>
                    <Heading size="xs" color="#4C585B" mb={2}>
                      Printing Back :
                    </Heading>

                    {renderColorCheckboxes("printingBackSide")}
                  </Box>
                </SimpleGrid>

                <Flex
                  className="print-colours-grid"
                  wrap="wrap"
                  gap={5}
                  alignItems="center"
                  marginBottom={5}
                  marginTop={3}
                  marginRight={5}
                  w="fit-content"
                >
                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Front {Number(jobCard.frontColours) <= 1 ? "Colour" : "Colours"}:
                    </Text>
                    <Text fontSize="sm">
                      {jobCard.frontColours}
                    </Text>
                  </Box>

                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Back {Number(jobCard.backColours) <= 1 ? "Colour" : "Colours"}:
                    </Text>
                    <Text fontSize="sm">
                      {jobCard.backColours}
                    </Text>
                  </Box>

                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Front {Number(jobCard.frontPlates) <= 1 ? "Printing Plate" : "Printing Plates"}:
                    </Text>
                    <Text fontSize="sm">
                      {jobCard.frontPlates}
                    </Text>
                  </Box>

                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Back {Number(jobCard.backPlates) <= 1 ? "Printing Plate" : "Printing Plates"}:
                    </Text>
                    <Text fontSize="sm">
                      {jobCard.backPlates}
                    </Text>
                  </Box>

                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Front {calculateCoatingPlates("front") <= 1 ? "Coating Plate" : "Coating Plates"}:
                    </Text>
                    <Text fontSize="sm">
                      {calculateCoatingPlates("front")}
                    </Text>
                  </Box>

                  <Box display="flex" alignItems="center" whiteSpace="nowrap">
                    <Text fontSize="sm" fontWeight="bold" mr={1}>
                      Back {calculateCoatingPlates("back") <= 1 ? "Coating Plate" : "Coating Plates"}:
                    </Text>
                    <Text fontSize="sm">
                      {calculateCoatingPlates("back")}
                    </Text>
                  </Box>
                </Flex>

                <Divider borderColor="gray.700" my={6} />

                <CustomModal
                  isOpen={isLaminationOpen}
                  onClose={() => setIsLaminationOpen(false)}
                  title="Add Lamination"
                  onSubmit={async (name) => {
                    const res = await laminationService.create({ name, status: 1 });
                    if (res.status) {
                      setLaminations((prev) => [...prev, res?.data?.data || res?.data]);
                      setIsLaminationOpen(false);
                      showSuccess("Success", "Lamination added successfully");
                    } else {
                      showError("Error", "Failed to add lamination");
                    }
                  }}
                >
                  <CustomFormLabel>Lamination Name</CustomFormLabel>
                  <CustomInput placeholder="Enter Lamination Name" />
                </CustomModal>

                <CustomModal
                  isOpen={isInkAndChemicalOpen}
                  onClose={() => setIsInkAndChemicalOpen(false)}
                  title="Add Ink & Chemical"
                  onSubmit={async (name) => {
                    const res = await inkAndChemicalService.create({
                      materialName: name,
                      status: 1,
                    });
                    if (res.status) {
                      setInkAndChemicals((prev) => [...prev, res?.data?.data || res?.data]);
                      setIsInkAndChemicalOpen(false);
                      showSuccess("Success", "Ink & Chemical added successfully");
                    } else {
                      showError("Error", "Failed to add ink & chemical");
                    }
                  }}
                >
                  <CustomFormLabel>Ink / Chemical Name</CustomFormLabel>
                  <CustomInput placeholder="Enter Name" />
                </CustomModal>
              </Box>
            </SimpleGrid>
          </SectionLayout>
          {/* COATING / LAMINATION / FOILS SECTION */}
          {/* -------------------------------------- */}



          <SectionLayout>
            <Box w="100%" overflowX="auto" mt={2}>
              {(() => {
                // ── Helper: is a value non-empty and not a placeholder dash or 'no' ──
                const isValidVal = (v) => {
                  if (v === null || v === undefined) return false;
                  if (typeof v === 'object' && !Array.isArray(v)) {
                    const name = v.name || v.materialName || v.PANTONENAME || "";
                    if (name) return isValidVal(name);
                    return Object.keys(v).length > 0;
                  }
                  const s = String(v).trim().toLowerCase();
                  return s !== "" && s !== "-" && s !== "no" && s !== "notselected" && s !== "not selected";
                };

                // ── Common field visibility flags ──
                const hasCommonData = (field) =>
                  (jobCard?.products || []).some((p) => isValidVal(p[field]));

                const categoryName = (jobCard?.categoryName || "").toLowerCase();
                const isBox = categoryName === "box";
                const isLeaflet = categoryName === "leaflet";

                const showDieCut = hasCommonData("dieCut");
                const showEmboss = hasCommonData("emboss");
                const showPesting = hasCommonData("pesting");
                const showB2bPesting = hasCommonData("backToBackPesting");
                const showWindowPesting = hasCommonData("windowPesting");
                const showCutting = hasCommonData("cutting");
                const showFolding = hasCommonData("folding");
                const showBinding = hasCommonData("binding");

                // ── Post-Press Visibility Check ──
                const showCoating = (sideKey) => {
                  return (jobCard?.products || []).some((p) => {
                    const ids = p[sideKey]?.[`${sideKey}Coating`] || p[`${sideKey}Coating`] || [];
                    return (Array.isArray(ids) ? ids : [ids]).some(id => isValidVal(id));
                  });
                };

                const showLamination = (field) => {
                  return (jobCard?.products || []).some((p) => isValidVal(p[field]));
                };

                const showFoils = (field) => {
                  return (jobCard?.products || []).some((p) => {
                    const val = p[field];
                    return val && val !== "-" && String(val).toLowerCase() !== "no";
                  });
                };

                const showSpotUv = (field) => {
                  return (jobCard?.products || []).some((p) => {
                    const val = p[field];
                    return val && val !== "-" && String(val).toLowerCase() !== "no";
                  });
                };

                const hasAnyCoating = showCoating("front") || showCoating("back");
                const hasAnyLamination = showLamination("frontLamination") || showLamination("backLamination");
                const hasAnyFoils = showFoils("foilsFrontSide") || showFoils("foilsBackSide");
                const hasAnySpotUv = showSpotUv("spotUvFrontSide") || showSpotUv("spotUvBackSide");

                // ── Aggregate unique values for common fields ──
                const aggregateCommonValues = (field) => {
                  const allValues = [];
                  (jobCard?.products || []).forEach((p) => {
                    const val = p[field];
                    if (isValidVal(val) && String(val).toLowerCase() !== "no") {
                      String(val).split(",").map((s) => s.trim()).filter(Boolean).forEach((s) => allValues.push(s));
                    }
                  });
                  if (allValues.length === 0) return "-";
                  const seen = new Map();
                  allValues.forEach((v) => { const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v); });
                  return Array.from(seen.values()).join(", ");
                };

                // ── Coating: resolve IDs → master names, deduplicate ──
                const getCoatingName = (id) => {
                  if (!id) return null;
                  if (typeof id === "object" && id.name) return id.name;
                  const found = (coatings || []).find((c) => c._id === id || c.id === id);
                  return found ? found.name : String(id);
                };

                const aggregateCoating = (sideKey) => {
                  const allNames = [];
                  (jobCard?.products || []).forEach((p) => {
                    const ids = p[sideKey]?.[`${sideKey}Coating`] || p[`${sideKey}Coating`] || [];
                    (Array.isArray(ids) ? ids : [ids]).forEach((id) => {
                      const name = getCoatingName(id);
                      if (name && isValidVal(name)) allNames.push(name);
                    });
                  });
                  if (allNames.length === 0) return "-";
                  const seen = new Map();
                  allNames.forEach((v) => { const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v); });
                  return Array.from(seen.values()).join(", ");
                };

                // ── Lamination: resolve ID or object → master name, deduplicate ──
                const getLaminationName = (val) => {
                  if (!val || val === "-") return null;
                  // Already a plain name string (not a 24-hex ObjectId)
                  if (typeof val === "object" && val.name) return val.name;
                  // Try to look up by ID in the laminations master list
                  const found = (laminations || []).find((l) => l._id === val || l.id === val);
                  if (found) return found.name;
                  // If it's a 24-char hex string (raw ObjectId) and not found in master, return null (unknown ID)
                  if (/^[a-f0-9]{24}$/i.test(String(val))) return null;
                  // Otherwise treat as a plain string name
                  return String(val);
                };

                const aggregateLamination = (field) => {
                  const allNames = [];
                  (jobCard?.products || []).forEach((p) => {
                    const raw = p[field];
                    const items = Array.isArray(raw) ? raw : [raw];
                    items.forEach((item) => {
                      const name = getLaminationName(item);
                      if (name && isValidVal(name)) allNames.push(name);
                    });
                  });
                  if (allNames.length === 0) return "-";
                  const seen = new Map();
                  allNames.forEach((v) => { const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v); });
                  return Array.from(seen.values()).join(", ");
                };

                // ── Foils: only color detail, never "Yes"/"No" ──
                const aggregateFoils = (field) => {
                  const allVals = [];
                  let hasYes = false;
                  (jobCard?.products || []).forEach((p) => {
                    const val = p[field];
                    const isValArray = Array.isArray(val);
                    const isValString = typeof val === "string";

                    if (val && val !== "-" && (isValArray || (isValString && val.toLowerCase() !== "no"))) {
                      if (isValString && val.toLowerCase() === "yes") {
                        hasYes = true;
                      } else {
                        const items = isValArray ? val : String(val).split(",").map((s) => s.trim()).filter(Boolean);
                        items.forEach((s) => {
                          allVals.push(s.charAt(0).toUpperCase() + s.slice(1));
                        });
                      }
                    }
                  });
                  if (allVals.length === 0) return hasYes ? "Yes" : "-";
                  const seen = new Map();
                  allVals.forEach((v) => { const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v); });
                  return Array.from(seen.values()).join(", ");
                };

                // ── Spot UV: "Yes" if any has Yes, else "No" (never "Yes, No") ──
                const aggregateSpotUv = (field) => {
                  const allVals = [];
                  let hasYes = false;
                  (jobCard?.products || []).forEach((p) => {
                    const val = p[field];
                    if (val && val !== "-" && val.toLowerCase() !== "no") {
                      if (val.toLowerCase() === "yes") {
                        hasYes = true;
                      } else {
                        String(val).split(",").map((s) => s.trim()).filter(Boolean).forEach((s) => {
                          allVals.push(s.charAt(0).toUpperCase() + s.slice(1));
                        });
                      }
                    }
                  });
                  if (allVals.length === 0) return hasYes ? "Yes" : "-";
                  const seen = new Map();
                  allVals.forEach((v) => { const k = v.toLowerCase(); if (!seen.has(k)) seen.set(k, v); });
                  return Array.from(seen.values()).join(", ");
                };

                // ── Printing Colors: aggregate across all selecting artworks ──
                const aggregateColors = (sideKey) => {
                  const products = jobCard?.products || [];
                  if (products.length === 0) return "-";

                  const combinedColors = { c: false, m: false, y: false, k: false };
                  const allPantones = [];

                  products.forEach((p) => {
                    const colors = p.colors?.[sideKey] || p[`printing${sideKey.charAt(0).toUpperCase() + sideKey.slice(1)}Side`]?.colors || {};
                    if (colors.c) combinedColors.c = true;
                    if (colors.m) combinedColors.m = true;
                    if (colors.y) combinedColors.y = true;
                    if (colors.k) combinedColors.k = true;

                    const pantones = p[`${sideKey}PantoneInkCode`] || p[`printing${sideKey.charAt(0).toUpperCase() + sideKey.slice(1)}Side`]?.pantoneInkCodes || [];
                    (Array.isArray(pantones) ? pantones : [pantones]).forEach((ink) => {
                      if (ink) {
                        const name = ink.materialName || ink.PANTONENAME || ink.name || (typeof ink === 'string' ? ink : null);
                        if (name && !allPantones.find(n => n === name)) allPantones.push(name);
                      }
                    });
                  });

                  const result = [];
                  if (combinedColors.c) result.push("C");
                  if (combinedColors.m) result.push("M");
                  if (combinedColors.y) result.push("Y");
                  if (combinedColors.k) result.push("K");

                  return [...result, ...allPantones].join(", ") || "-";
                };

                return (
                  <Table size="sm" border="1px solid #CBD5E0" borderColor="#CBD5E0">
                    <Thead bg="gray.100">
                      <Tr>
                        <Th border="1px solid #CBD5E0">Side</Th>
                        <Th border="1px solid #CBD5E0">Coating</Th>
                        <Th border="1px solid #CBD5E0">Lamination</Th>
                        <Th border="1px solid #CBD5E0">Foils</Th>
                        <Th border="1px solid #CBD5E0">Spot UV</Th>
                        {showDieCut && <Th border="1px solid #CBD5E0">Die Cut</Th>}
                        {showEmboss && <Th border="1px solid #CBD5E0">Emboss</Th>}
                        {showPesting && <Th border="1px solid #CBD5E0">Pesting</Th>}
                        {showB2bPesting && <Th border="1px solid #CBD5E0">B2B Pesting</Th>}
                        {showWindowPesting && <Th border="1px solid #CBD5E0">Window Pesting</Th>}
                        {showCutting && <Th border="1px solid #CBD5E0">Cutting</Th>}
                        {showFolding && <Th border="1px solid #CBD5E0">Folding</Th>}
                        {showBinding && <Th border="1px solid #CBD5E0">Binding</Th>}
                      </Tr>
                    </Thead>
                    <Tbody>
                      {(jobCard?.products?.length || 0) > 0 ? (
                        <React.Fragment>
                          {/* ── Front Row — common fields use rowSpan=2 to span Front+Back ── */}
                          <Tr>
                            <Td border="1px solid #CBD5E0">Front</Td>
                            <Td border="1px solid #CBD5E0">{aggregateCoating("front")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateLamination("frontLamination")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateFoils("foilsFrontSide")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateSpotUv("spotUvFrontSide")}</Td>
                            {showDieCut && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("dieCut")}</Td>}
                            {showEmboss && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("emboss")}</Td>}
                            {showPesting && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("pesting")}</Td>}
                            {showB2bPesting && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("backToBackPesting")}</Td>}
                            {showWindowPesting && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("windowPesting")}</Td>}
                            {showCutting && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("cutting")}</Td>}
                            {showFolding && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("folding")}</Td>}
                            {showBinding && <Td border="1px solid #CBD5E0" rowSpan={2} verticalAlign="middle" textAlign="center">{aggregateCommonValues("binding")}</Td>}
                          </Tr>

                          <Tr>
                            <Td border="1px solid #CBD5E0">Back</Td>
                            <Td border="1px solid #CBD5E0">{aggregateCoating("back")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateLamination("backLamination")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateFoils("foilsBackSide")}</Td>
                            <Td border="1px solid #CBD5E0">{aggregateSpotUv("spotUvBackSide")}</Td>
                          </Tr>
                        </React.Fragment>
                      ) : (
                        <Tr>
                          <Td colSpan={5} textAlign="center" border="1px solid #CBD5E0">
                            No products found
                          </Td>
                        </Tr>
                      )}
                    </Tbody>
                  </Table>
                );
              })()}
            </Box>
          </SectionLayout>

          <div id="screen-artwork-table">
            <Divider borderColor="gray.700" my={2} />

            {/* Product & Artwork Details Table - Screen Only */}
            <SectionLayout>
              <Box w="100%">
                <Text fontWeight="bold" mb={2}>
                  Product & Artwork Details
                </Text>
                {(() => {
                  const categoryName = (jobCard?.category?.categoryName || jobCard?.category?.name || jobCard?.categoryName || "").toLowerCase();
                  const isBox = categoryName === "box";

                  const hasAnyBoxStyle = isBox && jobCard.artworkDetails?.some((row) => {
                    const val = String(row.boxStyle || "").trim().toLowerCase();
                    return val !== "" && val !== "-" && val !== "no" && val !== "notselected" && val !== "not selected" && val !== "undefined" && val !== "null";
                  });

                  const isRelevantNvzOption = (option) => {
                    const normalized = String(option || "")
                      .toLowerCase()
                      .replace(/\s+/g, " ")
                      .trim();
                    if (!normalized || normalized === "-" || normalized === "not selected" || normalized === "no") {
                      return false;
                    }
                    return normalized !== "other";
                  };

                  const getRelevantNvzList = (value, otherValue) => {
                    const customOther = String(otherValue || "").trim();
                    const list = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : []);
                    return list
                      .map((v) => String(v || "").trim())
                      .filter(Boolean)
                      .map((option) => {
                        if (option.toLowerCase() === "other") return customOther ? `Other (${customOther})` : option;
                        return option;
                      })
                      .filter(isRelevantNvzOption);
                  };

                  const hasAnyNvz = jobCard.artworkDetails?.some((row) => {
                    return getRelevantNvzList(row?.nvz, row?.otherNvz).length > 0;
                  });

                  return (
                    <Box overflowX="auto">
                      <Table variant="simple" size="sm" border="1px solid #CBD5E0">
                        <Thead bg="gray.100">
                          <Tr>
                            <Th border="1px solid #CBD5E0" color="#4C585B">PRODUCT NAME</Th>
                            <Th border="1px solid #CBD5E0" color="#4C585B">S.O. NO</Th>
                            {hasAnyBoxStyle && <Th border="1px solid #CBD5E0" color="#4C585B">BOX STYLE</Th>}
                            {hasAnyNvz && <Th border="1px solid #CBD5E0" color="#4C585B">NVZ</Th>}
                            <Th border="1px solid #CBD5E0" color="#4C585B">UPS</Th>
                            <Th border="1px solid #CBD5E0" color="#4C585B">BATCH NO.</Th>
                            <Th border="1px solid #CBD5E0" color="#4C585B">ORDER QUANTITY</Th>
                            <Th border="1px solid #CBD5E0" color="#4C585B">PRODUCTION QUANTITY</Th>
                          </Tr>
                        </Thead>
                        <Tbody>
                          {jobCard.artworkDetails?.map((row, index) => (
                            <Tr key={index}>
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                <CompactReadOnlyField value={row.productName} />
                              </Td>
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                <CompactReadOnlyField value={row.sobNo || "-"} />
                              </Td>
                              {hasAnyBoxStyle && (
                                <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                  <CompactReadOnlyField value={row.boxStyle || "-"} />
                                </Td>
                              )}
                              {hasAnyNvz && (
                                <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                  <CompactReadOnlyField value={getRelevantNvzList(row.nvz, row.otherNvz).join(", ") || "-"} />
                                </Td>
                              )}
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                {row.artWorkBatches?.length > 0 ? (
                                  row.artWorkBatches.map((b, bi) => (
                                    <Box key={bi} mb={bi < row.artWorkBatches.length - 1 ? 1 : 0}>
                                      <CompactReadOnlyField value={b.ups !== undefined && b.ups !== null && b.ups !== "-" ? b.ups : (row.ups && row.ups !== "-" ? row.ups : "")} />
                                    </Box>
                                  ))
                                ) : (
                                  <CompactReadOnlyField value={row.ups && row.ups !== "-" ? row.ups : ""} />
                                )}
                              </Td>
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                {row.artWorkBatches?.length > 0 ? (
                                  row.artWorkBatches.map((b, bi) => {
                                    const hasBatch = !!b.batchName;
                                    return (
                                      <Box key={bi} mb={bi < row.artWorkBatches.length - 1 ? 1 : 0}>
                                        <CompactReadOnlyField
                                          value={hasBatch ? b.batchName : "-"}
                                          bg={!hasBatch ? "gray.200" : "transparent"}
                                          border={!hasBatch ? "1px solid #A0AEC0" : "1px solid #CBD5E0"}
                                          color={!hasBatch ? "gray.500" : "inherit"}
                                          textAlign="center"
                                        />
                                      </Box>
                                    )
                                  })
                                ) : (
                                  <CompactReadOnlyField
                                    value="-"
                                    bg="gray.200"
                                    border="1px solid #A0AEC0"
                                    color="gray.500"
                                    textAlign="center"
                                  />
                                )}
                              </Td>
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                {row.artWorkBatches?.length > 0 ? (
                                  row.artWorkBatches.map((b, bi) => (
                                    <Box key={bi} mb={bi < row.artWorkBatches.length - 1 ? 1 : 0}>
                                      <CompactReadOnlyField value={b.orderQty} />
                                    </Box>
                                  ))
                                ) : (
                                  <CompactReadOnlyField value={row.orderQuantity} />
                                )}
                              </Td>
                              <Td border="1px solid #CBD5E0" p="2px" whiteSpace="normal">
                                {row.artWorkBatches?.length > 0 ? (
                                  row.artWorkBatches.map((b, bi) => (
                                    <Box key={bi} mb={bi < row.artWorkBatches.length - 1 ? 1 : 0}>
                                      <CompactReadOnlyField value={b.productionQty || 0} />
                                    </Box>
                                  ))
                                ) : (
                                  <CompactReadOnlyField value={row.productionQty || 0} />
                                )}
                              </Td>
                            </Tr>
                          ))}
                        </Tbody>
                      </Table>
                    </Box>
                  );
                })()}
              </Box>
            </SectionLayout>
          </div> {/* end screen-artwork-table */}



          {/* Status Section */}
          <SimpleGrid data-print-hide="true" columns={4} spacing={4} mt={6} mb={4}>
            {/* Job Card Status */}
            <FormControl isInvalid={!!errors.jobCardStatus}>
              <CustomFormLabel>Job Card Status</CustomFormLabel>
              <CustomSelect
                value={jobCard.jobCardStatus}
                onChange={(e) => {
                  const newStatus = e.target.value;
                  const isStockVerification = newStatus === "stock_available" || newStatus === "stock_shortfall";

                  setJobCard((prev) => ({
                    ...prev,
                    jobCardStatus: newStatus,
                    // Preserve shortfall items for stock_available, stock_shortfall, and complete
                    // Only clear when going back to pending
                    shortfallItems: newStatus === "pending" ? [] : prev.shortfallItems,
                    // Auto-fill stockVerifiedAt with current LOCAL date/time when entering stock verification
                    stockVerifiedAt: isStockVerification && !prev.stockVerifiedAt
                      ? (() => {
                        const now = new Date();
                        const year = now.getFullYear();
                        const month = String(now.getMonth() + 1).padStart(2, '0');
                        const day = String(now.getDate()).padStart(2, '0');
                        const hours = String(now.getHours()).padStart(2, '0');
                        const minutes = String(now.getMinutes()).padStart(2, '0');
                        return `${year}-${month}-${day}T${hours}:${minutes}`;
                      })()
                      : (newStatus === "pending" ? null : prev.stockVerifiedAt),
                    // Clear verification fields when going back to pending
                    stockVerifiedBy: newStatus === "pending" ? null : prev.stockVerifiedBy,
                  }));
                  // Reset selected shortfall types only when going back to pending
                  if (newStatus === "pending") {
                    setSelectedShortfallTypes([]);
                  }
                }}
                isReadOnly={isReadOnly}
                onBlur={() => {
                  setErrors((prev) => ({
                    ...prev,
                    jobCardStatus: jobCard?.jobCardStatus
                      ? undefined
                      : "Job Card Status is required",
                  }));
                }}
              >
                <option value="pending">Pending</option>
                <option value="stock_available">Stock Available</option>
                <option value="stock_shortfall">Stock Shortfall</option>
                <option value="complete">Complete</option>
              </CustomSelect>
              {errors.jobCardStatus && (
                <Text color="red.500" fontSize="sm" mt={1}>
                  {errors.jobCardStatus}
                </Text>
              )}
            </FormControl>

            {/* Status */}
            <StatusSelect
              formData={jobCard}
              setFormData={setJobCard}
              errors={errors}
              isReadOnly={isReadOnly}
              validate={() => {
                if (jobCard.jobCardStatus?.toLowerCase() === "complete") {
                  if (!jobCard.status || Number(jobCard.status) !== 1) {
                    setErrors((prev) => ({
                      ...prev,
                      status: "Please select Active status.",
                    }));
                    return false;
                  }
                }
                setErrors((prev) => ({ ...prev, status: undefined }));
                return true;
              }}
            />
            {id && (
              <CreatedInfoFields
                createdAt={jobCard.createdAt}
                createdBy={jobCard.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>

          {/* Buttons */}
          <ButtonsLayout>
            {!isReadOnly ? (
              <>
                <CustomButton
                  type="button"
                  onClick={handleSubmit}
                  isDisabled={id ? !isDirty : false}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  {id ? "Update" : "Create"}
                </CustomButton>

                {/* Show Print button if id exists and status is complete */}
                {jobCard?.jobCardStatus?.toLowerCase() === "complete" &&
                  Number(jobCard?.status) === 1 &&
                  id && (
                    <>
                      <CustomButton
                        designType={2}
                        type="button"
                        onClick={handleDownloadProductProcess}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        Download Product-wise Process
                      </CustomButton>
                      <CustomButton
                        designType={2}
                        type="button"
                        onClick={handlePrint}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        Print Job Card
                      </CustomButton>
                    </>
                  )}

                {/* Create MR button - Shows when MR not yet created and job card saved */}
                {isSuperAdmin && !jobCard?.mrCreated && id && (
                  <CustomButton
                    designType={2}
                    type="button"
                    onClick={handleCreateSimpleMR}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    isDisabled={true}
                  >
                    Create Requisition
                  </CustomButton>
                )}

                <CustomButton
                  designType={3}
                  onClick={() => navigate(-1)}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Cancel
                </CustomButton>
              </>
            ) : (
              <>
                {jobCard?.jobCardStatus?.toLowerCase() === "complete" &&
                  Number(jobCard?.status) === 1 &&
                  id && (
                    <>
                      <CustomButton
                        designType={2}
                        type="button"
                        onClick={handleDownloadProductProcess}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        Download Product-wise Process
                      </CustomButton>
                      <CustomButton
                        designType={2}
                        type="button"
                        onClick={handlePrint}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      >
                        Print Job Card
                      </CustomButton>
                    </>
                  )}

                {/* Create MR button - Read Only View */}
                {isSuperAdmin && !jobCard?.mrCreated && id && (
                  <CustomButton
                    designType={2}
                    type="button"
                    onClick={handleCreateSimpleMR}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    isDisabled={true}
                  >
                    Create Requisition
                  </CustomButton>
                )}

                <CustomButton
                  designType={3}
                  onClick={onClose || (() => navigate(-1))}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Close
                </CustomButton>
              </>
            )}
          </ButtonsLayout>
        </FormLayout>

        {/* ── Product & Artwork Details: always starts on page 2 ── */}
        {(() => {
          const categoryName = (jobCard?.category?.categoryName || jobCard?.category?.name || jobCard?.categoryName || "").toLowerCase();
          const isBox = categoryName === "box";

          const hasAnyBoxStyle = isBox && jobCard.artworkDetails?.some((row) => {
            const val = String(row.boxStyle || "").trim().toLowerCase();
            return val !== "" && val !== "-" && val !== "no" && val !== "notselected" && val !== "not selected" && val !== "undefined" && val !== "null";
          });

          const isRelevantNvzOption = (option) => {
            const normalized = String(option || "")
              .toLowerCase()
              .replace(/\s+/g, " ")
              .trim();
            if (!normalized || normalized === "-" || normalized === "not selected" || normalized === "no") {
              return false;
            }
            return normalized !== "other";
          };

          const getRelevantNvzList = (value, otherValue) => {
            const customOther = String(otherValue || "").trim();
            const list = Array.isArray(value) ? value : (typeof value === "string" ? value.split(",") : []);
            return list
              .map((v) => String(v || "").trim())
              .filter(Boolean)
              .map((option) => {
                if (option.toLowerCase() === "other") return customOther ? `Other (${customOther})` : option;
                return option;
              })
              .filter(isRelevantNvzOption);
          };

          const hasAnyNvz = jobCard.artworkDetails?.some((row) => {
            return getRelevantNvzList(row?.nvz, row?.otherNvz).length > 0;
          });

          return (
            <div className="print-page2">
              {/* Page 2 header */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", padding: "0 8px" }}>
                <img src={defaultLogo} alt="Parth Offset" style={{ height: "30px" }} />
                <h2 style={{ fontSize: "16px", fontWeight: "700", margin: 0 }}>Job Card</h2>
              </div>

              <h3 style={{ fontSize: "12px", fontWeight: "700", marginBottom: "8px" }}>Product & Artwork Details</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "10px" }}>
                <thead style={{ backgroundColor: "#f7fafc" }}>
                  <tr>
                    <th style={{ border: "1px solid black", padding: "4px" }}>PRODUCT NAME</th>
                    <th style={{ border: "1px solid black", padding: "4px" }}>S.O. NO</th>
                    {hasAnyBoxStyle && <th style={{ border: "1px solid black", padding: "4px" }}>BOX STYLE</th>}
                    {hasAnyNvz && <th style={{ border: "1px solid black", padding: "4px" }}>NVZ</th>}
                    <th style={{ border: "1px solid black", padding: "4px" }}>UPS</th>
                    <th style={{ border: "1px solid black", padding: "4px" }}>BATCH NO.</th>
                    <th style={{ border: "1px solid black", padding: "4px" }}>ORDER QTY</th>
                    <th style={{ border: "1px solid black", padding: "4px" }}>PRODUCTION QTY</th>
                  </tr>
                </thead>
                <tbody>
                  {jobCard.artworkDetails?.map((row, index) => (
                    <tr key={index}>
                      <td style={{ border: "1px solid black", padding: "4px" }}>{row.productName}</td>
                      <td style={{ border: "1px solid black", padding: "4px" }}>{row.sobNo || "-"}</td>
                      {hasAnyBoxStyle && <td style={{ border: "1px solid black", padding: "4px" }}>{row.boxStyle || "-"}</td>}
                      {hasAnyNvz && <td style={{ border: "1px solid black", padding: "4px" }}>{getRelevantNvzList(row.nvz, row.otherNvz).join(", ") || "-"}</td>}
                      <td style={{ border: "1px solid black", padding: "4px" }}>
                        {row.artWorkBatches?.length > 0
                          ? row.artWorkBatches.map((b, bi) => (
                            <div key={bi}>
                              {b.ups !== undefined && b.ups !== null && b.ups !== "-" ? b.ups : (row.ups && row.ups !== "-" ? row.ups : "")}
                            </div>
                          ))
                          : (row.ups && row.ups !== "-" ? row.ups : "")}
                      </td>
                      <td style={{ border: "1px solid black", padding: "4px" }}>
                        {row.artWorkBatches?.length > 0
                          ? row.artWorkBatches.map((b, bi) => <div key={bi}>{b.batchName}</div>)
                          : "-"}
                      </td>
                      <td style={{ border: "1px solid black", padding: "4px" }}>
                        {row.artWorkBatches?.length > 0
                          ? row.artWorkBatches.map((b, bi) => <div key={bi}>{b.orderQty}</div>)
                          : row.orderQuantity}
                      </td>
                      <td style={{ border: "1px solid black", padding: "4px" }}>
                        {row.artWorkBatches?.length > 0
                          ? row.artWorkBatches.map((b, bi) => <div key={bi}>{b.productionQty || 0}</div>)
                          : (row.productionQty || 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })()}
      </div>

      {typeof document !== "undefined" &&
        createPortal(
          <JobCardPrintView
            jobCard={jobCard}
            coatings={coatings}
            laminations={laminations}
            inkAndChemicals={inkAndChemicals}
            sheetSizeDimensions={sheetSizeDimensions}
            jobSizeDimensions={jobSizeDimensions}
          />,
          document.body
        )}
    </>
  );
}
