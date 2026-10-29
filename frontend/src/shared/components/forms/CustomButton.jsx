import React from "react";
import { Button } from "@chakra-ui/react";

const CustomButton = ({ children, onClick, designType = 1, ...props }) => {
  const variant = designType === 3 ? "outline" : "solid";
  const colorScheme = designType === 3 ? "gray" : "blue";

  return (
    <Button onClick={onClick} variant={variant} colorScheme={colorScheme} {...props}>
      {children}
    </Button>
  );
};

export default CustomButton;
