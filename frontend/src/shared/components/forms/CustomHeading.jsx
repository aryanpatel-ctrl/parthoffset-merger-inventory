import React from "react";
import { Heading } from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";

const CustomHeading = ({ children }) => {
  const { getStyles } = useTheme();

  const styles = {
    ...getStyles(["heading"]),
  };

  return <Heading {...styles}>{children}</Heading>;
};

export default CustomHeading;
