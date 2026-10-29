import React, { useEffect, useState, useCallback } from "react";
import {
  VStack,
  Divider,
  InputGroup,
  InputLeftElement,
  Icon,
  Box,
  List,
  ListItem,
  HStack,
  Image,
  Text,
} from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import fallBackImage from "../../assets/fallback.png";
import debounce from "lodash.debounce";
import CustomFormLabel from "../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../shared/components/forms/CustomInput";
import { useApiCall } from "../context/ApiCallContext";
import miniLogo from "../../assets/logo.svg";

const photoUrl = import.meta.env.VITE_PHOTO_URL;

const SearchAndSelect = ({
  label,
  placeholder,
  searchUrl,
  onSelect,
  queryParams = "",
  multiple = false,
  isReadonly = false
}) => {
  const [searchText, setSearchText] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [showResults, setShowResults] = useState(false);
  const { callApi } = useApiCall();

  const fetchSearchResults = async (query) => {
    if (query.length > 1) {
      try {
        const response = await callApi({
          url: `${searchUrl}/?search=${query}${
            queryParams ? `&${queryParams}` : ""
          }`,
          method: "GET",
          showSuccessToast: false,
          // Typing must not cover the screen with the global overlay
          needsLoader: false,
        });
        setSearchResults(response?.data?.data?.data || []);
        setShowResults(true);
      } catch (error) {
        console.error("Error fetching search results:", error);
        setShowResults(false);
      }
    } else {
      setShowResults(false);
    }
  };

  const debouncedFetchResults = useCallback(
    debounce(fetchSearchResults, 300),
    []
  );

  useEffect(() => {
    debouncedFetchResults(searchText);
  }, [searchText]);

  const handleProductClick = (product) => {
    if (multiple) {
      onSelect(product, false);
      setSearchText("");
    } else {
      onSelect(product, true);
      setShowResults(false);
      setSearchText(""); // Clear search input
    }
  };

  return (
    <VStack w={"100%"} alignItems={"flex-start"} position={"relative"}>
      <CustomFormLabel fontSize={"sm"}>{label}</CustomFormLabel>
      <Divider borderColor={"gray.500"} />
      <InputGroup>
        <InputLeftElement>
          <Icon as={BiSearchAlt} />
        </InputLeftElement>
        <CustomInput
          pl={"1.7rem"}
          placeholder={placeholder}
          isReadOnly={isReadonly}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
      </InputGroup>
      {showResults && (
        <Box
          bgColor="white"
          boxShadow="md"
          mt={2}
          w="100%"
          maxH="200px"
          overflowY="auto"
          zIndex={2}
          position="absolute"
          style={{ top: "82px" }}
        >
          {searchResults.length > 0 ? (
            <List spacing={2} pb={20}>
              {searchResults.map((product) => (
                <ListItem
                  key={product._id}
                  p={2}
                  _hover={{ bgColor: "gray.100" }}
                  cursor="pointer"
                  onClick={() => handleProductClick(product)}
                >
                  <HStack>
                    <Image
                      src={
                        product?.medias?.[product?.thumbnail]
                          ? `${photoUrl}/${product.medias[product.thumbnail]}`
                          : product?.attributes?.[0]?.media?.[0]
                          ? `${photoUrl}/${product.attributes[0].media[0]}`
                          : `${fallBackImage}`
                      }
                      fallbackSrc={miniLogo}
                      maxW={"70px"}
                      maxH={"70px"}
                    />
                    <Text>{product?.name}</Text>
                  </HStack>
                </ListItem>
              ))}
            </List>
          ) : (
            <Box textAlign="center" p={4}>
              <Text>No data found</Text>
            </Box>
          )}
        </Box>
      )}
    </VStack>
  );
};

export default SearchAndSelect;
