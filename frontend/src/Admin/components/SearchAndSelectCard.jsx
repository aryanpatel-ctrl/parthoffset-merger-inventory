import {
  Card,
  CardBody,
  FormControl,
  IconButton,
  Image,
  Select,
  Stack,
  Input,
  Text,
  FormLabel,
} from "@chakra-ui/react";
import React from "react";
import { BiTrash } from "react-icons/bi";
import { updateFormInputStyle } from "../utils/sizes";

export default function SearchAndSelectCard({
  document,
  deleteFunction,
  isDiscount,
}) {
  return (
    <Card
      direction={{ base: "column", sm: "row" }}
      overflow="hidden"
      variant="outline"
      fontSize={"xs"}
    >
      <Image
        objectFit="cover"
        maxW={{ base: "100%", sm: "150px", lg: "70px" }}
        src={`${process.env.REACT_APP_PHOTO_URL}/${document.medias[document.thumbnail]}`}
        alt={document.name}
        fallbackSrc={process.env.REACT_APP_FALLBACK_SRC}
      />

      <Stack w={"100%"}>
        <CardBody>
          <Stack
            direction={{ base: "column", md: "row" }}
            justifyContent={"space-between"}
            alignItems={"center"}
          >
            <Text>{document.name}</Text>
            {isDiscount && (
              <Stack direction={{ base: "column", lg: "row" }} w={"100%"}>
                <FormControl>
                  <FormLabel fontSize={"sm"}>Discount Type</FormLabel>
                  <Select
                    size={"xs"}
                    value={document.discountType}
                    onChange={e => {}}
                    // size={"xs"}
                  >
                    <option value={"percentage"}>Percentage</option>
                    <option value={"fixed"}>Fixed</option>
                  </Select>
                </FormControl>
                <FormControl>
                  <FormLabel fontSize={"sm"}>Discount</FormLabel>
                  <Input {...updateFormInputStyle} type="number" size={"xs"} />
                </FormControl>
              </Stack>
            )}
            <IconButton
              size={"xs"}
              icon={<BiTrash />}
              onClick={() => {
                deleteFunction(document, false);
              }}
            />
          </Stack>
        </CardBody>
      </Stack>
    </Card>
  );
}
