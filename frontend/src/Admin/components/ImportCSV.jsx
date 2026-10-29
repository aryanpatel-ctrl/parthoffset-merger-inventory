import React, { useCallback, useEffect, useState } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalCloseButton,
  Button,
  VStack,
  useDisclosure,
  Text,
  Box,
  ButtonGroup,
} from "@chakra-ui/react";
import { useDropzone } from "react-dropzone";
import CustomButton from "../../shared/components/forms/CustomButton";
import importcsv from "../utils/importcsv";
import { useApiCall } from "../context/ApiCallContext";
import { useUser } from "../context/UserContext";
import { useCustomToast } from "../../hooks/useCustomToast";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function ImportCSV({
  templatePath,
  uploadUrl,
  reload,
  setReload,
  usedFor,
}) {
  const { callApi } = useApiCall();
  const { user } = useUser();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [file, setFile] = useState(null);
  const [categories, setCategories] = useState([]);
  const [leadStatus, setLeadStatus] = useState([]);
  const [methodsOfContact, setMethodsOfContact] = useState([]);
  const [promotionalActivity, setPromotionalActivities] = useState([]);
  const [referral, setReferrals] = useState([]);
  const [asignee, setAssignees] = useState([]);
  const [campaign, setCampaign] = useState([]);
  const [customerCategories, setCustomercategories] = useState([]);
  const [attributesData, setAttributesData] = useState([]);
  const [promotion, setPromotions] = useState([]);
  const [attributesType, setAttributesType] = useState([]);
  const [attributesValue, setAttributesValue] = useState([]);
  const [leadTypeOptions, setLeadTypeOptions] = useState([]);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [status, setStatus] = useState([
    {
      _id: "1",
      status: "Active",
    },
    {
      _id: "0",
      status: "Inactive",
    },
    {
      _id: "2",
      status: "Deleted",
    },
  ]);

  const { showSuccess, showError, showWarning } = useCustomToast();

  const fetchData = useCallback(async () => {
    setDataLoaded(false);
    const getAllPromotions = async () => {
      const response = await callApi({
        url: `${serverUrl}/promotions?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setPromotions(response.data.data.data);
        }
      }
    };

    const getAllLeadStatus = async () => {
      const response = await callApi({
        url: `${serverUrl}/lead_status?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });

      if (response && response.status) {
        if (response.data.data.data) {
          setLeadStatus(response.data.data.data);
        }
      }
    };

    const getAllMethods = async () => {
      const response = await callApi({
        url: `${serverUrl}/methods_of_contact?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response?.data?.data?.data) {
          setMethodsOfContact(response?.data?.data?.data);
        }
      }
    };

    const getStaffs = async () => {
      const response = await callApi({
        url: `${serverUrl}/users?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });

      if (response && response.status) {
        if (response.data.data) {
          const assignees = response.data?.data?.data || [];
          const userExists = assignees.some((item) => item?._id === user?._id);
          if (!userExists) {
            assignees.push(user);
          }

          setAssignees(assignees);
        }
      }
    };

    const getAllCategories = async () => {
      const response = await callApi({
        url: `${serverUrl}/categories?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setCategories(response.data.data.data);
        }
      }
    };

    const getAllCustomerCategories = async () => {
      const response = await callApi({
        url: `${serverUrl}/customer-category?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setCustomercategories(response.data.data.data);
        }
      }
    };

    const getCampaign = async () => {
      const response = await callApi({
        url: `${serverUrl}/campaign?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setCampaign(response.data.data.data);
        }
      }
    };

    const getReferrals = async () => {
      const response = await callApi({
        url: `${serverUrl}/referrals?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setReferrals(response.data.data.data);
        }
      }
    };
    const getPromotionalActivity = async () => {
      const response = await callApi({
        url: `${serverUrl}/promotional_activity?limit=10000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        if (response.data.data.data) {
          setPromotionalActivities(response.data.data.data);
        }
      }
    };

    const getAttributesType = async () => {
      const response = await callApi({
        url: `${serverUrl}/attributesType`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        setAttributesType(response.data.data.data);
      }
    };

    const getAttributesValue = async () => {
      const response = await callApi({
        url: `${serverUrl}/attributes?limit=1000`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        setAttributesValue(response.data.data.data);
      }
    };

    const getAllLeadType = async () => {
      const response = await callApi({
        url: `${serverUrl}/lead-type`,
        method: "GET",
        showSuccessToast: false,
      });
      if (response && response.status) {
        setLeadTypeOptions(response.data.data.data);
      }
    };

    await Promise.all([
      getAllMethods(),
      getAllLeadStatus(),
      getAllPromotions(),
      getStaffs(),
      getAllCategories(),
      getAllCustomerCategories(),
      getCampaign(),
      getPromotionalActivity(),
      getReferrals(),
      getAttributesType(),
      getAttributesValue(),
      getAllLeadType(),
    ]);

    setDataLoaded(true);
  }, []);

  const handleOpenModal = () => {
    onOpen();
    if (!dataLoaded) {
      fetchData();
    }
  };

  const onDrop = (acceptedFiles) => {
    if (acceptedFiles.length > 0) {
      _handleFileUpload(acceptedFiles[0]);
    }
  };
  const { getRootProps, getInputProps } = useDropzone({
    onDrop,
    accept: { "text/csv": [".csv"] },
  });

  const handleFileUpload = (event) => {
    const uploadedFile = event.target.files?.[0];
    if (uploadedFile) {
      _handleFileUpload(uploadedFile);
    }
  };

  const _handleFileUpload = async (uploadedFile) => {
    const data = await importcsv(uploadedFile);
    upload(data);
  };

  const addProductAttributes = async (mappedAttributes) => {
    const response = await callApi({
      url: `${serverUrl}/productAttributes/bulk-add`,
      method: "POST",
      body: JSON.stringify(mappedAttributes),
      contentType: "application/json",
      showSuccessToast: false,
    });

    const attributeIds = response.data.data.map((data) => data?._id);

    return attributeIds;
  };

  const upload = async (jsonData) => {
    try {
      const attributeIdSubmitted = await Promise.all(
        jsonData.map(async (item) => {
          const matchedType = attributesType.find(
            (type) => type.name === item.attributeType
          );

          const matchedValue = attributesValue.find(
            (val) =>
              typeof val.name === "string" &&
              typeof item.attributeValue === "string" &&
              val.name.trim().toLowerCase() ===
              item.attributeValue.trim().toLowerCase()
          );

          if (!matchedType?._id || !matchedValue?._id) return null;

          const result = await addProductAttributes([
            {
              attributesMain: [
                {
                  attributeType: matchedType._id,
                  attributeValue: matchedValue._id,
                },
              ],
              price: item.attributePrice,
              currentPrice: item.attributeCurrentprice,
              stock: item.attributeStock,
            },
          ]);

          console.log(":result", result);
          return result?.[0] || null;
        })
      );
      let body;
      if (usedFor == "Products") {
        body = jsonData.map((l, index) => ({
          ...l,
          permalink:
            l.name && typeof l.name === "string"
              ? "/" + l.name.trim().toLowerCase().replace(/\s+/g, "-")
              : "",
          isPublished:
            typeof l.isPublished === "string"
              ? l.isPublished.trim().toLowerCase() === "true"
              : Boolean(l.isPublished),
          attributes: attributeIdSubmitted[index]
            ? [attributeIdSubmitted[index]]
            : [],
          categories:
            typeof l.categories === "string"
              ? l.categories
                .split(",")
                .map(
                  (name) =>
                    categories
                      ?.find(
                        (item) =>
                          item?.name?.trim()?.toLowerCase() ===
                          name?.trim()?.toLowerCase()
                      )
                      ?._id?.toString() || null
                )
                .filter(Boolean)
              : Array.isArray(l.categories)
                ? l.categories
                  .map(
                    (name) =>
                      categories
                        ?.find(
                          (item) =>
                            item?.name?.trim()?.toLowerCase() ===
                            name?.trim()?.toLowerCase()
                        )
                        ?._id?.toString() || null
                  )
                  .filter(Boolean)
                : [],
          status:
            status?.find(
              (ls) =>
                ls.status?.trim()?.toLowerCase() ===
                l.status?.trim()?.toLowerCase()
            )?._id || 1,
        }));
      } else {
        body = jsonData.map((l) => ({
          ...l,
          asignee:
            asignee?.find(
              (ls) =>
                ls?.name?.trim()?.toLowerCase() ===
                l.asignee?.trim()?.toLowerCase()
            )?._id || null,
          campaign: Array.isArray(l.campaign)
            ? l.campaign
              .map(
                (i) =>
                  campaign?.find(
                    (c) =>
                      c.name?.trim()?.toLowerCase() ===
                      i?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : typeof l.campaign === "string"
              ? l.campaign
                .split(", ")
                .map(
                  (i) =>
                    campaign?.find(
                      (c) =>
                        c.name?.trim()?.toLowerCase() ===
                        i?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],

          customerCategory: Array.isArray(l.customerCategory)
            ? l.customerCategory
              .map(
                (i) =>
                  customerCategories?.find(
                    (c) =>
                      c.name?.trim()?.toLowerCase() ===
                      i?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : typeof l.customerCategory === "string"
              ? l.customerCategory
                .split(", ")
                .map(
                  (i) =>
                    customerCategories?.find(
                      (c) =>
                        c.name?.trim()?.toLowerCase() ===
                        i?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],

          interestedCategories: Array.isArray(l.interestedCategories)
            ? l.interestedCategories
              .map(
                (i) =>
                  categories?.find(
                    (c) =>
                      c.name?.trim()?.toLowerCase() ===
                      i?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : typeof l.interestedCategories === "string"
              ? l.interestedCategories
                .split(", ")
                .map(
                  (i) =>
                    categories?.find(
                      (c) =>
                        c.name?.trim()?.toLowerCase() ===
                        i?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],

          leadType: Array.isArray(l.leadType)
            ? l.leadType
              .map(
                (i) =>
                  leadTypeOptions.find(
                    (option) => option.name.toLowerCase() === i?.toLowerCase()
                  )?.name || null
              )
              .filter(Boolean)
            : l.leadType
              ? l.leadType
                .split(", ")
                .map(
                  (i) =>
                    leadTypeOptions.find(
                      (option) =>
                        option.name.toLowerCase() === i.trim()?.toLowerCase()
                    )?.name || null
                )
                .filter(Boolean)
              : [],
          leadStatus:
            leadStatus?.find(
              (ls) =>
                ls.name?.trim()?.toLowerCase() ===
                l.leadStatus?.trim()?.toLowerCase()
            )?._id || null,

          preferredMethodOfContact: Array.isArray(l.preferredMethodOfContact)
            ? l.preferredMethodOfContact
              .map(
                (moc) =>
                  methodsOfContact?.find(
                    (m) =>
                      m.name?.trim()?.toLowerCase() ===
                      moc?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : l.preferredMethodOfContact
              ? l.preferredMethodOfContact
                .split(", ")
                .map(
                  (moc) =>
                    methodsOfContact?.find(
                      (m) =>
                        m.name?.trim()?.toLowerCase() ===
                        moc?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],

          promotion: Array.isArray(l.promotion)
            ? l.promotion
              .map(
                (moc) =>
                  promotion?.find(
                    (m) =>
                      m.name?.trim()?.toLowerCase() ===
                      moc?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : l.promotion
              ? l.promotion
                .split(", ")
                .map(
                  (moc) =>
                    promotion?.find(
                      (m) =>
                        m.name?.trim()?.toLowerCase() ===
                        moc?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],

          promotionalActivity: Array.isArray(l.promotionalActivity)
            ? l.promotionalActivity
              .map(
                (moc) =>
                  promotionalActivity?.find(
                    (m) =>
                      m.name?.trim()?.toLowerCase() ===
                      moc?.trim()?.toLowerCase()
                  )?._id || null
              )
              .filter(Boolean)
            : l.promotionalActivity
              ? l.promotionalActivity
                .split(", ")
                .map(
                  (moc) =>
                    promotionalActivity?.find(
                      (m) =>
                        m.name?.trim()?.toLowerCase() ===
                        moc?.trim()?.toLowerCase()
                    )?._id || null
                )
                .filter(Boolean)
              : [],
          referral:
            referral?.find(
              (ls) =>
                ls.name?.trim()?.toLowerCase() ===
                l.referral?.trim()?.toLowerCase()
            )?._id || null,
          status:
            status?.find(
              (ls) =>
                ls.status?.trim()?.toLowerCase() ===
                l.status?.trim()?.toLowerCase()
            )?._id || 1,
        }));
      }
      const response = await callApi({
        url: uploadUrl,
        method: "POST",
        body: JSON.stringify(body),
        contentType: "application/json",
      });

      if (response?.status) {
        setReload(reload + 1);
        onClose();
      }
    } catch (error) {
      console.error("Upload Failed:", error);
    }
  };

  const handleDownloadTemplate = () => {
    if (!templatePath) {
      return alert("Template path is not provided");
    }

    const a = document.createElement("a");
    a.href = templatePath;
    a.download = templatePath.split("/").pop() || "CSV_Template.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <>
      <CustomButton
        onClick={handleOpenModal}
        borderRadius={0}
        background={"transparent !important"}
        color={"#B83336"}
        border={"1px solid #B83336"}
      >
        Import
      </CustomButton>

      {isOpen && (
        <Modal
          isOpen={isOpen}
          onClose={() => {
            setFile(null);
            onClose();
          }}
          size="md"
        >
          <ModalOverlay />
          <ModalContent borderRadius={0}>
            <ModalHeader color={"#B83336"}>Upload CSV File</ModalHeader>
            <ModalCloseButton />
            <ModalBody>
              <VStack spacing={4}>
                {/* Drag & Drop Area */}
                <Box
                  {...getRootProps()}
                  p={6}
                  border="2px dashed gray"
                  textAlign="center"
                  cursor="pointer"
                  _hover={{ borderColor: "blue.500" }}
                >
                  <input
                    {...getInputProps()}
                    id="fileUpload"
                    type="file"
                    accept=".csv"
                    onChange={handleFileUpload}
                    hidden
                  />
                  <Text>Drag & drop a CSV file here, or click to select</Text>
                </Box>
                <ButtonGroup gap={1}>
                  <Button
                    as="label"
                    htmlFor="fileUpload"
                    size={"sm"}
                    background={"#DEE7FF !important"}
                    border="1px solid #2D68A5"
                    color={"#2D68A5"}
                    borderRadius={0}
                  >
                    Choose File
                  </Button>

                  {file && <CustomButton>Upload</CustomButton>}
                </ButtonGroup>

                {/* Show Selected File */}
                {file && <Text fontSize="sm">Selected: {file.name}</Text>}

                {/* Download CSV Template Button */}
                <Button
                  border={"1px solid #009B17"}
                  color={"#009B17"}
                  background={"#DBFFD7"}
                  borderRadius={0}
                  onClick={handleDownloadTemplate}
                  size={"sm"}
                >
                  Download CSV Template
                </Button>
              </VStack>
            </ModalBody>
          </ModalContent>
        </Modal>
      )}
    </>
  );
}
