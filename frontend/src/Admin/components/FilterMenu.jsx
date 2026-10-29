import {
  Button,
  Center,
  HStack,
  Menu,
  MenuButton,
  MenuList,
  Stack,
  useBreakpointValue,
  Radio,
  RadioGroup,
  Flex,
  Text,
  Icon,
  InputGroup,
  InputLeftElement,
} from "@chakra-ui/react";
import { BiTrash } from "react-icons/bi";
import { CiFilter } from "react-icons/ci";
import CustomButton from "../../shared/components/forms/CustomButton";
import CustomSelect from "../../shared/components/forms/CustomSelect";
import { useTheme } from "../context/ThemeContext";
import CustomInput from "../../shared/components/forms/CustomInput";
import CustomIconButton from "../../shared/components/forms/CustomIconButton";
import { SearchIcon } from "@chakra-ui/icons";
import { useState } from "react";

const FilterMenu = ({
  columns,
  filters,
  setFilters,
  getFilteredSearchData,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const { getStyles } = useTheme();
  const menuButtonText = useBreakpointValue({ base: "", sm: "Filter" });
  // const [selectedNames, setSelectedNames] = useState([]);

  const searchTypes = [
    { name: "Equals to", value: "eq" },
    { name: "Not Equals to", value: "neq" },
    { name: "Starts with", value: "startsWith" },
    { name: "Contains", value: "contains" },
    { name: "Greater than", value: "gt" },
    { name: "Greater than or equal to", value: "gte" },
    { name: "Less than", value: "lt" },
    { name: "Less than or equal to", value: "lte" },
  ];

  return (
    <Menu
      size={"sm"}
      onOpen={() => setIsOpen(true)}
      onClose={() => setIsOpen(false)}
    >
      <MenuButton
        as={CustomButton}
        variant="outline"
        size={{ base: "xs", md: "sm" }}
        px={4}
        py={2}
        display="flex"
        alignItems="center"
        background={isOpen ? "#2D68A5 !important" : "#DEE7FF !important"}
        border="1px solid #2D68A5"
        color={isOpen ? "white" : "#2D68A5"}
      >
        <Flex align="center" justify="center" w="100%" gap={2} px={2}>
          <Text flexShrink={0} color={isOpen ? "white" : "#2D68A5"}>
            {menuButtonText}
          </Text>
          <Icon color={isOpen ? "white" : "#2D68A5"} as={CiFilter} />
        </Flex>
      </MenuButton>

      <MenuList
        maxH="calc(100vh - 220px)"
        overflowY={"auto"}
        bgColor={"white"}
        borderRadius={0}
      >
        {filters.map((filter, index) => (
          <Center key={index}>
            <HStack m={3} w={"100%"} justifyContent={"space-between"}>
              <Stack direction={{ base: "column", sm: "row" }}>
                <CustomSelect
                  size={"xs"}
                  value={filter.columnName}
                  onChange={(e) => {
                    const updatedFilters = [...filters];
                    updatedFilters[index].columnName = e.target.value;
                    setFilters(updatedFilters);
                  }}
                >
                  <option
                    value={""}
                    disabled
                    style={{ ...getStyles(["select", "options"]) }}
                  >
                    Select
                  </option>
                  {columns
                    .filter(
                      (column) =>
                        column.name !== "Image" &&
                        column.name !== "Avatar" &&
                        column.name !== "Media" &&
                        column.name !== "Status"
                    )
                    .map((column, i) => (
                      <option
                        key={i}
                        value={column.value}
                        style={{ ...getStyles(["select", "options"]) }}
                      >
                        {column.name}
                      </option>
                    ))}
                </CustomSelect>
                <CustomSelect
                  size={"xs"}
                  value={filter.searchType}
                  onChange={(e) => {
                    const updatedFilters = [...filters];
                    updatedFilters[index].searchType = e.target.value;
                    setFilters(updatedFilters);
                  }}
                >
                  <option
                    value={""}
                    disabled
                    style={{ ...getStyles(["select", "options"]) }}
                  >
                    Select
                  </option>
                  {(filter.columnName === "price" ||
                  filter.columnName === "createdAt" ||
                  filter.columnName === "updatedAt"
                    ? searchTypes.filter(
                        (s) =>
                          s.value !== "contains" && s.value !== "startsWith"
                      )
                    : filter.columnName.startsWith("is") ||
                      filter.columnName === "color"
                    ? searchTypes.filter(
                        (s) => s.value === "eq" || s.value === "neq"
                      )
                    : searchTypes.filter(
                        (s) =>
                          s.value === "eq" ||
                          s.value === "neq" ||
                          s.value === "startsWith" ||
                          s.value === "contains"
                      )
                  ).map((searchType, i) => (
                    <option
                      key={i}
                      value={searchType.value}
                      style={{ ...getStyles(["select", "options"]) }}
                    >
                      {searchType.name}
                    </option>
                  ))}
                </CustomSelect>
                {filter.columnName === "createdAt" ||
                filter.columnName === "updatedAt" ? (
                  <CustomInput
                    designType={1}
                    size={"xs"}
                    type="date"
                    mb={0}
                    value={filter.searchValue}
                    onChange={(e) => {
                      const updatedFilters = [...filters];
                      updatedFilters[index].searchValue = e.target.value;
                      setFilters(updatedFilters);
                    }}
                  />
                ) : filter.columnName.startsWith("is") ? (
                  <RadioGroup
                    value={filter.searchValue}
                    borderRadius={0}
                    mb={0}
                    onChange={(value) => {
                      const updatedFilters = [...filters];
                      updatedFilters[index].searchValue = value;
                      setFilters(updatedFilters);
                    }}
                  >
                    <Stack direction="row">
                      <Radio size="sm" value="true">
                        True
                      </Radio>
                      <Radio size="sm" value="false">
                        False
                      </Radio>
                    </Stack>
                  </RadioGroup>
                ) : (
                  <InputGroup size="xs" mb={0}>
                    <InputLeftElement pointerEvents="none">
                      <SearchIcon color="#B83336" />
                    </InputLeftElement>
                    <CustomInput
                      size="xs"
                      type={filter.columnName === "price" ? "number" : "text"}
                      value={filter.searchValue}
                      placeholder="Search"
                      border="1px solid #B83336"
                      pl="1.3rem"
                      onChange={(e) => {
                        const updatedFilters = [...filters];
                        updatedFilters[index].searchValue = e.target.value;
                        setFilters(updatedFilters);
                      }}
                    />
                  </InputGroup>
                )}
              </Stack>
              <CustomButton
                color={"white"}
                backgroundColor={"#2D68A5"}
                isDisabled={filters.length <= 1}
                borderRadius={0}
                padding={0}
                onClick={() =>
                  setFilters(filters.filter((_, i) => i !== index))
                }
              >
                <BiTrash size={16} />
              </CustomButton>
            </HStack>
          </Center>
        ))}
        <HStack w={"100%"} px={3} justifyContent={"flex-end"}>
          <CustomButton
            designType={1}
            isDisabled={filters.length >= columns.length}
            background={"#2D68A5 !important"}
            onClick={() =>
              setFilters([
                ...filters,
                { columnName: "", searchType: "", searchValue: "" },
              ])
            }
          >
            Add Filter
          </CustomButton>
          <CustomButton
            designType={1}
            onClick={getFilteredSearchData}
            background={"#2D68A5 !important"}
          >
            Apply
          </CustomButton>
          <CustomButton
            background={"#DEE7FF"}
            color={"#2D68A5"}
            border={"1px solid #2D68A5"}
            designType={3}
            onClick={() =>
              setFilters([{ columnName: "", searchType: "", searchValue: "" }])
            }
          >
            Reset
          </CustomButton>
        </HStack>
      </MenuList>
    </Menu>
  );
};

export default FilterMenu;
