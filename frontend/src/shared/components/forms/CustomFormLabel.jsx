import React from "react";
import { FormLabel } from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";

const CustomFormLabel = ({ children, ...rest }) => {
  const { getStyles } = useTheme();

  const styles = {
    ...getStyles(["form", `label`]),
  };

  return (
    <FormLabel {...styles} {...rest}>
      {children}
    </FormLabel>
  );
};

export default CustomFormLabel;
