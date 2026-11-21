import React, { useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Tooltip} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { FiDownload } from "react-icons/fi";
import axios from "axios";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";

const serverUrl = import.meta.env.VITE_SERVER_URL || "http://localhost:4004/admin";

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
      const token = localStorage.getItem("admin_accessToken") || localStorage.getItem("token");
      const res = await axios.get(
        `${serverUrl}/shipping-label/${row._id}/download`,
        {
          headers: {
            Authorization: token ? `Bearer ${token}` : "",
          },
          responseType: "blob",
        }
      );

      const blob = new Blob([res.data], { type: "application/pdf" });
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.setAttribute(
        "download",
        `shipping_labels_${row.totalBoxes || 1}_boxes.pdf`
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(downloadUrl);

      toast({
        title: "Download Started",
        description: "Shipping label PDF downloaded successfully.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (err) {
      console.error("Error downloading PDF:", err);
      let errorMsg = "Failed to download shipping label PDF.";
      if (err.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text();
          const json = JSON.parse(text);
          errorMsg = json.message || errorMsg;
        } catch (e) {
          // fallback
        }
      } else if (err.response?.data?.message) {
        errorMsg = err.response.data.message;
      }

      toast({
        title: "Download Failed",
        description: errorMsg,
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
          url={`${serverUrl}/shipping-label`}
          createurl="/shipping-label/create"
          updateurl="/shipping-label/edit"
          viewurl="/shipping-label/view"
          deleteurl={`${serverUrl}/shipping-label`}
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
