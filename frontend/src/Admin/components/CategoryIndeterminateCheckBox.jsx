import { Center, Checkbox, HStack, Icon, Text, VStack } from "@chakra-ui/react";
import React, { useState } from "react";
import { BiChevronDown, BiChevronUp } from "react-icons/bi";
import { productFormText, updateFormcheckboxstyle } from "../utils/sizes";

export default function CategoryIndeterminateCheckBox({
  category,
  categories = [],
  updateCategories,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const subCategories = category.subCategories || [];

  const isLeafCategory = subCategories.length === 0;

  // Recursive check: all children are selected
  const allChildrenChecked =
    subCategories.length > 0 &&
    subCategories.every((s) => categories.includes(s._id));

  // Recursive check: some children are selected
  const someChildrenChecked =
    subCategories.length > 0 &&
    subCategories.some((s) => categories.includes(s._id));

  // Handle full check (either leaf selected, or all children selected)
  const isChecked =
    categories.includes(category._id) || (subCategories.length > 0 && allChildrenChecked);

  // Handle indeterminate state
  const isIndeterminate =
    subCategories.length > 0 && someChildrenChecked && !allChildrenChecked;

  // Recursive selector
  const handleCategoryChangeRecursively = (cat, checked) => {
    updateCategories(cat._id, checked);
    if (cat.subCategories?.length > 0) {
      cat.subCategories.forEach((subCat) =>
        handleCategoryChangeRecursively(subCat, checked)
      );
    }
  };

  const handleMainCategoryChange = () => {
    const shouldCheck = !isChecked;
    if (subCategories.length > 0) {
      handleCategoryChangeRecursively(category, shouldCheck);
    } else {
      // Leaf node: only update self
      updateCategories(category._id, shouldCheck);
    }
  };

  return (
    <VStack w="100%" align="start">
      <HStack w="100%">
        <Checkbox
          {...updateFormcheckboxstyle}
          isChecked={isChecked}
          isIndeterminate={isIndeterminate}
          onChange={handleMainCategoryChange}
        />
        <Text {...productFormText}>{category.name}</Text>

        {subCategories.length > 0 && (
          <Center ml="auto" onClick={() => setIsOpen(!isOpen)} cursor="pointer">
            <Icon as={isOpen ? BiChevronUp : BiChevronDown} />
          </Center>
        )}
      </HStack>

      {isOpen &&
        subCategories.map((subCategory) => (
          <HStack
            w="100%"
            key={subCategory._id}
            pl={5}
            {...productFormText}
            align="start"
          >
            <CategoryIndeterminateCheckBox
              category={subCategory}
              categories={categories}
              updateCategories={updateCategories}
            />
          </HStack>
        ))}
    </VStack>
  );
}


