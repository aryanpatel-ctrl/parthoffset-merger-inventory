import React from "react";
import { IconButton } from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";

const CustomIconButton = React.forwardRef(({ designType = 1, ...rest }, ref) => {
  const { getStyles } = useTheme();

  const styles = {
    ...getStyles(`iconButton${designType}`),
  };

  return <IconButton ref={ref} {...styles} {...rest} />;
});

export default CustomIconButton;
