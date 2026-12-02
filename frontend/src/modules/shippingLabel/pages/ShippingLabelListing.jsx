import React, { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Tooltip} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { FiDownload } from "react-icons/fi";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { saveFile } from "../../../shared/doc/saveFile";

export default function ShippingLabelListing() {
  const toast = useToast();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [downloadingId, setDownloadingId] = useState(null);

  const handleDownloadPdf = async (row) => {
    setDownloadingId(row._id);
    try {
      await saveFile(`/shipping-label/${row._id}/download`, `shipping_labels_${row.totalBoxes || 1}_boxes.pdf`);

      toast({
        title: "Download Started",
        description: "Shipping label PDF downloaded successfully.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (err) {
      console.error("Error downloading PDF:", err);
      toast({
        title: "Download Failed",
        description: err?.message || "Failed to download shipping label PDF.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const renderExtraActions = (row) => {
    return (
      <Tooltip label="Download PDF" placement="top">
        <span>
          <CustomIconButton
            designType={1}
            icon={<FiDownload color="#275B9B" />}
            onClick={() => handleDownloadPdf(row)}
            isLoading={downloadingId === row._id}
            size="xs"
            aria-label="Download PDF"
          />
        </span>
      </Tooltip>
    );
  };

  const columns = [
    {
      name: "Company Name",
      value: "companyName",
    },
    {
      name: "Product Name",
      value: "productName",
    },
    {
      name: "Packing",
      value: "packing",
    },
    {
      name: "Quantity",
      value: "quantity",
    },
    {
      name: "Batch No",
      value: "contact",
    },
    {
      name: "Shipper Number",
      value: "totalBoxes",
    },
    {
      name: "Created Date",
      value: "createdAt",
      render: (row) =>
        row.createdAt
          ? new Date(row.createdAt).toLocaleDateString("en-IN", {
              day: "2-digit",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "-",
    },
  ];

  return (
    <Box display="flex" flexDirection="column" h="100%">
      <Helmet>
        <title>Shipping Labels | Parthoffset</title>
      </Helmet>

      <Box flex="1" minH={0}>
        <ListingLayout
          columns={columns}
          url="/shipping-label"
          createurl="/shipping-label/create"
          updateurl="/shipping-label/edit"
          viewurl="/shipping-label/view"
          deleteurl="/shipping-label"
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          reload={reload}
          query={query}
          searchFields={["companyName", "contact", "productName", "packing", "quantity"]}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={true}
          updatePermission={true}
          deletePermission={false}
          viewPermission={true}
          showStatus={false}
          compactActions={true}
          renderExtraActions={renderExtraActions}
          moduleName="shippingLabel"
        />
      </Box>
    </Box>
  );
}
