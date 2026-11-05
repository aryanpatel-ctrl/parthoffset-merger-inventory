import {
  HStack,
  InputGroup,
  InputLeftElement,
  Select,
  Icon,
  Input,
  FormLabel,
} from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { useTheme } from "../context/ThemeContext";
import CustomFormLabel from "../../shared/components/forms/CustomFormLabel";
import CustomSelect from "../../shared/components/forms/CustomSelect";
import CustomInput from "../../shared/components/forms/CustomInput";

const SearchBar = ({
  status,
  setStatus,
  query,
  setQuery,
  showStatus = true,
  statusItems = "",
  onlyStatus = false,
  onlySearch = false,
  // Shown right after the search box (e.g. the MR list's status buttons); the bar then takes the room it needs
  children = null,
}) => {
  const { getStyles } = useTheme();
  return (
    // With buttons after the search box: on wide screens they stay beside it and wrap among themselves (minW 0 lets
    // the row shrink); on small screens they go under it
    <HStack
      w={{ base: "100%", md: (children || onlySearch || onlyStatus) ? "auto" : "50%" }}
      minW={children ? 0 : undefined}
      flexWrap={children ? { base: "wrap", lg: "nowrap" } : undefined}
    >
      {showStatus && !onlySearch && (
        <HStack>
          <CustomSelect
            borderColor={"#4C585B"}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            w={{ base: "115px", lg: "130px" }}
            fontSize={"xs"}
            size={"xs"}
            borderRadius={"md"}
          >
            {/* ... (rest of the options) ... */}
            {statusItems === "orders" ? (
              <>
                <option value="Placed">Placed</option>
                <option value="Failed">Failed</option>
                <option value="Shipped">Shipped</option>
                <option value="Out For Delivery">Out For Delivery</option>
                <option value="Delivered">Delivered</option>
                <option value="Cancelled">Cancelled</option>
                <option value="Return Accepted">Return Accepted</option>
                <option value="Return Rejected">Return Rejected</option>
                <option value="Pickup Completed">Pickup Completed</option>
                <option value="Refund Initiated">Refund Initiated</option>
                <option value="Refund Completed">Refund Completed</option>
                <option value="all">All</option>
              </>
            ) : statusItems === "jobCard" ? (
              <>
                <option value="all">All</option>
                <option value="open">Open</option>
                <option value="released">Released</option>
                <option value="in_production">In production</option>
                <option value="produced">Produced</option>
                <option value="complete">Complete</option>
                <option value="2">Deleted</option>
              </>
            ) : (
              <>
                <option value="1">Active</option>
                <option value="0">Inactive</option>
                <option value="2">Deleted</option>
                <option value="all">All</option>
              </>
            )}
          </CustomSelect>
        </HStack>
      )}
      {!onlyStatus && (
        <InputGroup
          w={{ base: "100%", md: "auto" }}
          size={{ base: "xs", md: "sm" }}
        >
          <InputLeftElement
            pointerEvents="none"
            height="100%"
            display="flex"
            alignItems="center"
            justifyContent="center"
          >
            <Icon as={BiSearchAlt} color="#4C585B" fontSize="16px" />
          </InputLeftElement>
          <CustomInput
            {...getStyles(["input1"])}
            size={{ base: "xs", md: "xs" }}
            placeholder="Search"
            pl="2rem"
            borderColor="#4C585B"
            borderRadius={"md"}
            value={query || ""}
            onChange={(e) => setQuery && setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
              }
            }}
          />
        </InputGroup>
      )}
      {children}
    </HStack>
  );
};

export default SearchBar;
