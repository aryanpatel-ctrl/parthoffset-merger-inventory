import React from "react";
import { FormHelperText } from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";

const CustomFormHelperText = ({ children, ...rest }) => {
  const { getStyles } = useTheme();

  const styles = {
    ...getStyles(["form", `helperText`]),
  };

  return (
    <FormHelperText {...styles} {...rest}>
      {children}
    </FormHelperText>
  );
};

export default CustomFormHelperText;
