// components/PageHeader.jsx
import { Box, Divider, Text } from "@chakra-ui/react";
import { Helmet } from "react-helmet";

const PageHeader = ({ title, subtitle, pageTitle }) => {
  return (
    <>
      <Helmet>
        <title>{`${pageTitle || title} | Parthoffset`}</title>
      </Helmet>
      <Box mb={2}>
        <Text fontWeight="bold">{title}</Text>
        {subtitle && (
          <Text color="#B5B5C3" mb={1}>
            {subtitle}
          </Text>
        )}
        <Divider />
      </Box>
    </>
  );
};

export default PageHeader;
