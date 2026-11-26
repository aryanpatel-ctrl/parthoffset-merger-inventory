import React, { useState, useEffect, useRef } from "react";
import useCompanyProfile from "../../../hooks/useCompanyProfile";
import { Helmet } from "react-helmet";
import {
  Box,
  Button,
  Flex,
  FormControl,
  FormErrorMessage,
  FormHelperText,
  SimpleGrid,
  Text,
  VStack,
  HStack,
  Textarea,
  Alert,
  AlertIcon,
  AlertDescription,
  Divider,
  Radio,
  RadioGroup,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import { BiPackage } from "react-icons/bi";
import axios from "axios";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import { CustomFormLabel, CustomInput, CustomSelect, CustomButton, CreatedInfoFields } from "../../../shared/components/forms";
import ConsigneeModal from "../../order/components/ConsigneeModal";

const serverUrl = import.meta.env.VITE_SERVER_URL || "http://localhost:4004/admin";


const MASTER_CACHE_TTL_MS = 5 * 60 * 1000;
let _productCache = null;
let _clientCache = null;

export default function ShippingLabelForm({ id: propId, isReadOnly: propIsReadOnly = false, onClose }) {
  const navigate = useNavigate();
  const { id: paramId } = useParams();
  const location = useLocation();
  const toast = useToast();

  const id = propId || paramId;
  const isReadOnly = propIsReadOnly || location.pathname.includes("/view");
  // Owner 2026-11-21: the sender is our company, its name and address from its master and letterhead (never typed here)
  const company = useCompanyProfile();

  const [formData, setFormData] = useState({
    companyName: "",
    senderCompanyName: "",
    contact: "",
    productName: "",
    packing: "",
    quantity: "",
    nos: "",
    bundle: "",
    shipperDimension: "",
    dimL: "",
    dimW: "",
    dimH: "",
    netWt: "",
    netWt1: "",
    netWt2: "",
    grossWt: "",
    grossWt1: "",
    grossWt2: "",
    shippingAddress: "",
    billingAddress: "",
    totalBoxes: "",
    partialShipperHandling: "",
    createdAt: null,
    createdBy: null,
  });
  useEffect(() => {
    if (!company) return;
    setFormData((f) => ({ ...f, senderCompanyName: f.senderCompanyName || company.name || "", billingAddress: f.billingAddress || company.address || "" }));
  }, [company]);

  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);

  const [products, setProducts] = useState([]);
  const [clients, setClients] = useState([]);
  const [masterLoading, setMasterLoading] = useState(true);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [selectedClient, setSelectedClient] = useState(null);
  const [deliveryAtType, setDeliveryAtType] = useState("");
  const userSelectedAddressType = useRef(false);
  const [isConsigneeModalOpen, setIsConsigneeModalOpen] = useState(false);
  const [consigneeData, setConsigneeData] = useState({
    consigneeName: "",
    consigneeAddress: "",
    consigneeGst: "",
  });

  useEffect(() => {
    const fetchMasterData = async () => {
      setMasterLoading(true);
      try {
        const token = localStorage.getItem("admin_accessToken") || localStorage.getItem("token");
        const authHeader = { headers: { Authorization: token ? `Bearer ${token}` : "" } };
        const now = Date.now();

        const productCached = _productCache && (now - _productCache.ts) < MASTER_CACHE_TTL_MS
          ? _productCache.data
          : null;
        const clientCached = _clientCache && (now - _clientCache.ts) < MASTER_CACHE_TTL_MS
          ? _clientCache.data
          : null;

        const fetchPromises = [];
        fetchPromises.push(
          productCached
            ? Promise.resolve({ data: { data: productCached } })
            : axios.get(`${serverUrl}/product?limit=10000&select=productName,productCode,client,artWork,size,gsm,rate&includeHistory=false`, authHeader)
                .then((res) => {
                  const list = res.data?.data?.data || res.data?.data?.items || (Array.isArray(res.data?.data) ? res.data.data : []);
                  _productCache = { ts: Date.now(), data: list };
                  return res;
                })
        );
        fetchPromises.push(
          clientCached
            ? Promise.resolve({ data: { data: clientCached } })
            : axios.get(`${serverUrl}/client?limit=10000&select=clientName,officeAddress,factoryAddress,factoryUnits`, authHeader)
                .then((res) => {
                  const list = res.data?.data?.data || res.data?.data?.items || (Array.isArray(res.data?.data) ? res.data.data : []);
                  _clientCache = { ts: Date.now(), data: list };
                  return res;
                })
        );

        const [prodRes, clientRes] = await Promise.all(fetchPromises);
        const prodList = productCached || (prodRes.data?.data?.data || prodRes.data?.data?.items || (Array.isArray(prodRes.data?.data) ? prodRes.data.data : []));
        const clientList = clientCached || (clientRes.data?.data?.data || clientRes.data?.data?.items || (Array.isArray(clientRes.data?.data) ? clientRes.data.data : []));
        const sortedProducts = (Array.isArray(prodList) ? prodList : []).sort((a, b) =>
          (a?.productName || "").toLowerCase().localeCompare((b?.productName || "").toLowerCase())
        );
        setProducts(sortedProducts);
        setClients(Array.isArray(clientList) ? clientList : []);
      } catch (err) {
        console.error("Error fetching products/clients for Shipping Label:", err);
      } finally {
        setMasterLoading(false);
      }
    };
    fetchMasterData();
  }, []);

  // Sync selectedClient & selectedProductId when products or formData change
  useEffect(() => {
    if (!products.length && !clients.length) return;

    let matchedProd = null;
    if (selectedProductId) {
      matchedProd = products.find((p) => String(p._id) === String(selectedProductId));
    } else if (formData.productName) {
      matchedProd = products.find(
        (p) => String(p.productName).trim().toLowerCase() === String(formData.productName).trim().toLowerCase()
      );
      if (matchedProd) setSelectedProductId(matchedProd._id);
    }

    let clientObj = null;
    if (matchedProd && matchedProd.client) {
      if (typeof matchedProd.client === "object" && matchedProd.client._id) {
        clientObj = matchedProd.client;
      } else {
        clientObj = clients.find((c) => String(c._id) === String(matchedProd.client));
      }
    } else if (formData.companyName) {
      clientObj = clients.find(
        (c) => String(c.clientName || "").trim().toLowerCase() === String(formData.companyName).trim().toLowerCase()
      );
    }

    if (clientObj) {
      setSelectedClient(clientObj);

      // Auto-detect deliveryAtType ONLY if user has not explicitly selected one
      if (!userSelectedAddressType.current && formData.shippingAddress && clientObj) {
        const normalize = (s) => (s || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
        const currentAddr = normalize(formData.shippingAddress);

        if (clientObj.factoryAddress && normalize(clientObj.factoryAddress) === currentAddr) {
          setDeliveryAtType("factory");
        } else if (clientObj.officeAddress && normalize(clientObj.officeAddress) === currentAddr) {
          setDeliveryAtType("office");
        } else if (Array.isArray(clientObj.factoryUnits) && clientObj.factoryUnits.length > 0) {
          let matchedIdx = -1;
          clientObj.factoryUnits.forEach((u, idx) => {
            const parts = [u.unitName, u.address, u.city?.name || u.city, u.state?.name || u.state, u.pincode].filter(Boolean);
            const fullUnit = normalize(parts.join(", "));
            const rawUnit = normalize(u.address);
            if (fullUnit === currentAddr || rawUnit === currentAddr) {
              matchedIdx = idx;
            }
          });
          if (matchedIdx !== -1) {
            setDeliveryAtType(`unit_${matchedIdx}`);
          }
        }
      }
    }
  }, [products, clients, formData.productName, formData.companyName, formData.shippingAddress, selectedProductId]);

  const handleProductChange = (prodId) => {
    if (isReadOnly) return;
    if (!prodId) {
      setSelectedProductId("");
      return;
    }

    const matchedProd = products.find((p) => String(p._id) === String(prodId));
    if (matchedProd) {
      setSelectedProductId(matchedProd._id);
      const prodName = matchedProd.productName || "";

      let clientObj = null;
      if (matchedProd.client) {
        if (typeof matchedProd.client === "object" && matchedProd.client._id) {
          clientObj = matchedProd.client;
        } else {
          clientObj = clients.find((c) => String(c._id) === String(matchedProd.client));
        }
      }

      setSelectedClient(clientObj);
      const compName = clientObj?.clientName || formData.companyName;

      userSelectedAddressType.current = false;
      setDeliveryAtType("");

      setFormData((prev) => ({
        ...prev,
        productName: prodName,
        companyName: compName || prev.companyName,
      }));

      if (errors.productName) setErrors((prev) => ({ ...prev, productName: "" }));
      if (compName && errors.companyName) setErrors((prev) => ({ ...prev, companyName: "" }));
    }
  };

  const handleAddressTypeChange = (typeVal) => {
    userSelectedAddressType.current = true;
    setDeliveryAtType(typeVal);

    let addressVal = "";
    if (typeVal === "office") {
      addressVal = selectedClient?.officeAddress || "";
    } else if (typeVal === "factory") {
      addressVal = selectedClient?.factoryAddress || "";
    } else if (typeVal.startsWith("unit_")) {
      const idx = parseInt(typeVal.replace("unit_", ""), 10);
      if (selectedClient?.factoryUnits && selectedClient.factoryUnits[idx]) {
        const u = selectedClient.factoryUnits[idx];
        const parts = [u.unitName, u.address, u.city?.name || u.city, u.state?.name || u.state, u.pincode].filter(Boolean);
        addressVal = parts.join(", ");
      }
    } else if (typeVal === "consignee") {
      addressVal = consigneeData.consigneeAddress || "";
      setIsConsigneeModalOpen(true);
    } else if (typeVal === "other") {
      addressVal = "";
    }

    if (typeVal !== "other") {
      setFormData((prev) => ({ ...prev, shippingAddress: addressVal }));
      if (errors.shippingAddress) setErrors((prev) => ({ ...prev, shippingAddress: "" }));
    }
  };

  // Fetch details if updating or viewing
  useEffect(() => {
    if (id) {
      const fetchRecord = async () => {
        setFetching(true);
        try {
          const token = localStorage.getItem("admin_accessToken") || localStorage.getItem("token");
          const res = await axios.get(`${serverUrl}/shipping-label/${id}`, {
            headers: { Authorization: token ? `Bearer ${token}` : "" },
          });

          const doc = res.data?.data;
          if (doc) {
            const cleanDimStr = doc.shipperDimension ? String(doc.shipperDimension).replace(/CM/gi, "").trim() : "";
            const dimParts = cleanDimStr ? cleanDimStr.split(/\s*[*xX]\s*/) : [];

            const cleanNetStr = doc.netWt ? String(doc.netWt).replace(/kg/gi, "").trim() : "";
            const netParts = cleanNetStr ? cleanNetStr.split(/[\s./]+/) : [];

            const cleanGrossStr = doc.grossWt ? String(doc.grossWt).replace(/kg/gi, "").trim() : "";
            const grossParts = cleanGrossStr ? cleanGrossStr.split(/[\s./]+/) : [];

            if (doc.deliveryAtType) {
              setDeliveryAtType(doc.deliveryAtType);
              userSelectedAddressType.current = true;
            }
            if (doc.consigneeName || doc.consigneeAddress || doc.consigneeGst) {
              setConsigneeData({
                consigneeName: doc.consigneeName || "",
                consigneeAddress: doc.consigneeAddress || "",
                consigneeGst: doc.consigneeGst || "",
              });
            }
            // Owner 2026-11-21: its product found by id (an older label by its name)
            if (doc.product) setSelectedProductId(String(doc.product));
            setFormData({
              companyName: doc.companyName || "",
              senderCompanyName: doc.senderCompanyName || company?.name || "",
              contact: doc.contact || "",
              productName: doc.productName || "",
              packing: doc.packing || "",
              quantity: doc.quantity || "",
              nos: doc.nos != null ? String(doc.nos) : "",
              bundle: doc.bundle != null ? String(doc.bundle) : "",
              shipperDimension: doc.shipperDimension || "",
              dimL: dimParts[0] || "",
              dimW: dimParts[1] || "",
              dimH: dimParts[2] || "",
              netWt: doc.netWt || "",
              netWt1: netParts[0] || "",
              netWt2: netParts[1] || "",
              grossWt: doc.grossWt || "",
              grossWt1: grossParts[0] || "",
              grossWt2: grossParts[1] || "",
              shippingAddress: doc.shippingAddress || "",
              billingAddress: doc.billingAddress || company?.address || "",
              totalBoxes: doc.totalBoxes || 1,
              partialShipperHandling: doc.partialShipperHandling || "",
              createdAt: doc.createdAt,
              createdBy: doc.createdBy,
            });
          }
        } catch (err) {
          console.error("Error fetching shipping label details:", err);
          toast({
            title: "Error",
            description: "Failed to load shipping label details.",
            status: "error",
            duration: 3000,
            isClosable: true,
          });
        } finally {
          setFetching(false);
        }
      };

      fetchRecord();
    }
  }, [id, toast]);

  // Auto-calculate Total Shipper (totalBoxes) when Quantity, NOS, and Bundle are valid
  useEffect(() => {
    if (isReadOnly) return;
    const qtyNum = Number(formData.quantity);
    const nosNum = Number(formData.nos);
    const bundleNum = Number(formData.bundle);

    if (qtyNum > 0 && nosNum > 0 && bundleNum > 0) {
      const perShipperQty = nosNum * bundleNum;
      if (perShipperQty > 0) {
        const remainder = qtyNum % perShipperQty;
        let calculatedBoxes = Math.ceil(qtyNum / perShipperQty);
        if (remainder > 0 && formData.partialShipperHandling === "add_to_last") {
          const fullShippers = Math.floor(qtyNum / perShipperQty);
          calculatedBoxes = fullShippers > 0 ? fullShippers : 1;
        }
        setFormData((prev) => ({ ...prev, totalBoxes: String(calculatedBoxes) }));
      }
    }
  }, [formData.quantity, formData.nos, formData.bundle, formData.partialShipperHandling, isReadOnly]);

  // Auto-update Packing field when NOS or Bundle changes
  useEffect(() => {
    if (isReadOnly) return;
    if (formData.nos && formData.bundle) {
      setFormData((prev) => ({
        ...prev,
        packing: `${prev.nos} Nos x ${prev.bundle} Bundle`,
      }));
    }
  }, [formData.nos, formData.bundle, isReadOnly]);

  const handleQuantityChange = (e) => {
    if (isReadOnly) return;
    const val = e.target.value.replace(/[^0-9]/g, "");
    setFormData((prev) => ({ ...prev, quantity: val }));
    if (errors.quantity) setErrors((prev) => ({ ...prev, quantity: "" }));
    if (errors.nosBundle) setErrors((prev) => ({ ...prev, nosBundle: "" }));
  };

  const handleNosChange = (e) => {
    if (isReadOnly) return;
    const val = e.target.value.replace(/[^0-9]/g, "");
    setFormData((prev) => ({ ...prev, nos: val }));
    if (errors.nos) setErrors((prev) => ({ ...prev, nos: "" }));
    if (errors.nosBundle) setErrors((prev) => ({ ...prev, nosBundle: "" }));
  };

  const handleBundleChange = (e) => {
    if (isReadOnly) return;
    const val = e.target.value.replace(/[^0-9]/g, "");
    setFormData((prev) => ({ ...prev, bundle: val }));
    if (errors.bundle) setErrors((prev) => ({ ...prev, bundle: "" }));
    if (errors.nosBundle) setErrors((prev) => ({ ...prev, nosBundle: "" }));
  };

  const updateDimension = (newL, newW, newH) => {
    const parts = [newL, newW, newH].map((s) => s.trim()).filter(Boolean);
    const combined = parts.length > 0 ? `${parts.join(" x ")} Cm` : "";
    setFormData((prev) => ({
      ...prev,
      dimL: newL,
      dimW: newW,
      dimH: newH,
      shipperDimension: combined,
    }));
    if (errors.shipperDimension) setErrors((prev) => ({ ...prev, shipperDimension: "" }));
  };

  const sanitizeDimensionInput = (val) => {
    let clean = val.replace(/[^0-9.]/g, "");
    const parts = clean.split(".");
    if (parts.length > 2) {
      clean = parts[0] + "." + parts.slice(1).join("");
    }
    const [intPart, decPart] = clean.split(".");
    const limitedInt = (intPart || "").slice(0, 2);
    if (decPart !== undefined) {
      const limitedDec = decPart.slice(0, 2);
      return `${limitedInt}.${limitedDec}`;
    }
    return limitedInt;
  };

  const handleDimLChange = (e) => {
    if (isReadOnly) return;
    const val = sanitizeDimensionInput(e.target.value);
    updateDimension(val, formData.dimW, formData.dimH);
  };

  const handleDimWChange = (e) => {
    if (isReadOnly) return;
    const val = sanitizeDimensionInput(e.target.value);
    updateDimension(formData.dimL, val, formData.dimH);
  };

  const handleDimHChange = (e) => {
    if (isReadOnly) return;
    const val = sanitizeDimensionInput(e.target.value);
    updateDimension(formData.dimL, formData.dimW, val);
  };

  const sanitizeWeightBox1 = (val) => {
    return val.replace(/[^0-9]/g, "").slice(0, 2);
  };

  const sanitizeWeightBox2 = (val) => {
    return val.replace(/[^0-9]/g, "").slice(0, 3);
  };

  const updateNetWt = (v1, v2) => {
    const val1 = v1.trim();
    const val2 = v2.trim();
    let combined = "";
    if (val1 && val2) {
      combined = `${val1}.${val2} Kg`;
    } else if (val1) {
      combined = `${val1} Kg`;
    } else if (val2) {
      combined = `0.${val2} Kg`;
    }
    setFormData((prev) => ({
      ...prev,
      netWt1: v1,
      netWt2: v2,
      netWt: combined,
    }));
    if (errors.netWt) setErrors((prev) => ({ ...prev, netWt: "" }));
  };

  const handleNetWt1Change = (e) => {
    if (isReadOnly) return;
    const val = sanitizeWeightBox1(e.target.value);
    updateNetWt(val, formData.netWt2);
  };

  const handleNetWt2Change = (e) => {
    if (isReadOnly) return;
    const val = sanitizeWeightBox2(e.target.value);
    updateNetWt(formData.netWt1, val);
  };

  const updateGrossWt = (v1, v2) => {
    const val1 = v1.trim();
    const val2 = v2.trim();
    let combined = "";
    if (val1 && val2) {
      combined = `${val1}.${val2} Kg`;
    } else if (val1) {
      combined = `${val1} Kg`;
    } else if (val2) {
      combined = `0.${val2} Kg`;
    }
    setFormData((prev) => ({
      ...prev,
      grossWt1: v1,
      grossWt2: v2,
      grossWt: combined,
    }));
    if (errors.grossWt) setErrors((prev) => ({ ...prev, grossWt: "" }));
  };

  const handleGrossWt1Change = (e) => {
    if (isReadOnly) return;
    const val = sanitizeWeightBox1(e.target.value);
    updateGrossWt(val, formData.grossWt2);
  };

  const handleGrossWt2Change = (e) => {
    if (isReadOnly) return;
    const val = sanitizeWeightBox2(e.target.value);
    updateGrossWt(formData.grossWt1, val);
  };

  const validate = () => {
    const errs = {};
    if (!formData.companyName.trim()) {
      errs.companyName = "Company Name is required.";
    } else if (formData.companyName.length > 100) {
      errs.companyName = "Company Name cannot exceed 100 characters.";
    }

    if (!formData.senderCompanyName || !formData.senderCompanyName.trim()) {
      errs.senderCompanyName = "Company Name is required.";
    } else if (formData.senderCompanyName.length > 100) {
      errs.senderCompanyName = "Company Name cannot exceed 100 characters.";
    }

    if (formData.contact && formData.contact.length > 50) {
      errs.contact = "Batch Number cannot exceed 50 characters.";
    }

    if (!formData.shippingAddress.trim()) {
      errs.shippingAddress = "Receiver is required.";
    }

    if (!formData.billingAddress.trim()) {
      errs.billingAddress = "Sender is required.";
    }

    if (!formData.productName.trim()) {
      errs.productName = "Product Name is required.";
    }

    if (!formData.packing.trim()) {
      errs.packing = "Packing is required.";
    }

    if (!formData.quantity || !String(formData.quantity).trim()) {
      errs.quantity = "Quantity is required.";
    }

    if (!formData.totalBoxes || !String(formData.totalBoxes).trim()) {
      errs.totalBoxes = "Shipper Number is required.";
    }

    // NOS & Bundle Validation rules
    const hasNos = Boolean(formData.nos && String(formData.nos).trim() !== "");
    const hasBundle = Boolean(formData.bundle && String(formData.bundle).trim() !== "");

    if (hasNos && !hasBundle) {
      errs.bundle = "Bundle is required when NOS is filled.";
      errs.nosBundle = "Please fill both NOS and Bundle, or leave both empty.";
    } else if (!hasNos && hasBundle) {
      errs.nos = "NOS is required when Bundle is filled.";
      errs.nosBundle = "Please fill both NOS and Bundle, or leave both empty.";
    } else if (hasNos && hasBundle) {
      const nosNum = Number(formData.nos);
      const bundleNum = Number(formData.bundle);

      if (isNaN(nosNum) || nosNum < 1) {
        errs.nos = "NOS must be a valid number greater than 0.";
      }
      if (isNaN(bundleNum) || bundleNum < 1) {
        errs.bundle = "Bundle must be a valid number greater than 0.";
      }

      if (!isNaN(nosNum) && nosNum >= 1 && !isNaN(bundleNum) && bundleNum >= 1) {
        const qtyNum = Number(formData.quantity);
        if (!isNaN(qtyNum) && qtyNum > 0) {
          const perShipperQty = nosNum * bundleNum;
          if (perShipperQty > 0 && (qtyNum % perShipperQty !== 0)) {
            if (!formData.partialShipperHandling) {
              errs.partialShipperHandling = "Please select how to handle the leftover pieces.";
            }
          }
        }
      }
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleDownloadPdfOnly = async () => {
    if (!id) return;
    setLoading(true);
    try {
      const token = localStorage.getItem("admin_accessToken") || localStorage.getItem("token");
      const res = await axios.get(`${serverUrl}/shipping-label/${id}/download`, {
        headers: { Authorization: token ? `Bearer ${token}` : "" },
        responseType: "blob",
      });

      const blob = new Blob([res.data], { type: "application/pdf" });
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.setAttribute("download", `shipping_labels_${formData.totalBoxes}_boxes.pdf`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(downloadUrl);

      toast({
        title: "Success",
        description: "Shipping label PDF downloaded successfully.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
    } catch (err) {
      console.error("Error downloading PDF:", err);
      toast({
        title: "Error",
        description: "Failed to download PDF.",
        status: "error",
        duration: 3000,
        isClosable: true,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (isReadOnly) return;
    if (!validate()) return;

    setLoading(true);

    try {
      const token = localStorage.getItem("admin_accessToken") || localStorage.getItem("token");
      const headers = {
        Authorization: token ? `Bearer ${token}` : "",
        "Content-Type": "application/json",
      };

      const payload = {
        // Owner 2026-11-21: the client and product by id, beside the names as printed
        ...(selectedClient?._id ? { client: selectedClient._id } : {}),
        ...(selectedProductId ? { product: selectedProductId } : {}),
        companyName: formData.companyName.trim(),
        senderCompanyName: formData.senderCompanyName ? formData.senderCompanyName.trim() : "",
        contact: formData.contact ? formData.contact.trim() : "",
        productName: formData.productName ? formData.productName.trim() : "",
        packing: formData.packing ? formData.packing.trim() : "",
        quantity: formData.quantity ? formData.quantity.trim() : "",
        nos: formData.nos !== "" ? Number(formData.nos) : null,
        bundle: formData.bundle !== "" ? Number(formData.bundle) : null,
        shipperDimension: formData.shipperDimension ? formData.shipperDimension.trim() : "",
        netWt: formData.netWt ? formData.netWt.trim() : "",
        grossWt: formData.grossWt ? formData.grossWt.trim() : "",
        shippingAddress: formData.shippingAddress.trim(),
        deliveryAtType: deliveryAtType || "",
        consigneeName: consigneeData.consigneeName || "",
        consigneeAddress: consigneeData.consigneeAddress || "",
        consigneeGst: consigneeData.consigneeGst || "",
        billingAddress: formData.billingAddress.trim(),
        totalBoxes: Number(formData.totalBoxes),
        partialShipperHandling: formData.partialShipperHandling || "",
      };

      if (id) {
        // Update mode
        await axios.put(`${serverUrl}/shipping-label/${id}`, payload, { headers });
      } else {
        // Create mode
        await axios.post(`${serverUrl}/shipping-label`, payload, { headers });
      }

      toast({
        title: "Success",
        description: id
          ? "Shipping label updated successfully."
          : "Shipping label created successfully.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });

      navigate("/admin/shipping-label");
    } catch (err) {
      console.error("Error saving shipping label PDF:", err);
      let errorMsg = "Failed to save shipping label PDF.";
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
        title: "Error",
        description: errorMsg,
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    if (onClose) {
      onClose();
    } else {
      navigate("/admin/shipping-label");
    }
  };

  const pageTitleText = isReadOnly
    ? "View Shipping Label"
    : id
    ? "Update Shipping Label"
    : "Create Shipping Label";

  const headerTitleText = isReadOnly
    ? "View Shipping Label Details"
    : id
    ? "Update Shipping Label Details"
    : "Shipping & Consignee Details";

  return (
    <>
      <Helmet>
        <title>{pageTitleText} | Parthoffset</title>
      </Helmet>

      <FormLayout>
        <VStack w="100%" spacing={3} align="stretch" pt={1}>
          {/* Main Card Container */}
          <SectionLayout>
            <Box
              w="100%"
              bg="white"
              borderRadius="md"
              border="1px solid #E2E8F0"
              p={4}
              shadow="xs"
            >
              {/* Section Header */}
              <HStack spacing={2} mb={2} align="center">
                <Box color="#275B9B" fontSize="1.1rem">
                  <BiPackage />
                </Box>
                <Text fontWeight="600" fontSize="0.85rem" color="#2D3748">
                  {headerTitleText}
                </Text>
              </HStack>
              <Divider mb={3} borderColor="#E2E8F0" />

              {/* Form Grid */}
              <VStack spacing={3} align="stretch">
                <Flex direction={{ base: "column", md: "row" }} gap={3} w="100%" align="flex-start" wrap="wrap">
                  <FormControl isInvalid={!!errors.contact} w={{ base: "100%", md: "135px" }} flexShrink={0}>
                    <CustomFormLabel>Batch Number</CustomFormLabel>
                    <CustomInput
                      placeholder="Batch No"
                      value={formData.contact}
                      maxLength={50}
                      isReadOnly={isReadOnly}
                      onChange={(e) => {
                        if (isReadOnly) return;
                        const val = e.target.value.replace(/[^a-zA-Z0-9\s\-\/]/g, "");
                        if (val.length <= 50) {
                          setFormData({ ...formData, contact: val });
                          if (errors.contact) setErrors({ ...errors, contact: "" });
                        }
                      }}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                    {errors.contact && (
                      <FormErrorMessage fontSize="0.7rem">
                        {errors.contact}
                      </FormErrorMessage>
                    )}
                  </FormControl>

                  <FormControl isRequired isInvalid={!!errors.productName} flex={{ base: "1", md: "1.8" }} minW="180px">
                    <CustomFormLabel>Product Name</CustomFormLabel>
                    {isReadOnly ? (
                      <CustomInput
                        placeholder="Enter Product Name"
                        value={formData.productName}
                        isReadOnly={true}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    ) : (
                      (() => {
                        const currentMatched = products.find((p) => String(p._id) === String(selectedProductId));
                        const hasMatchedInProducts = Boolean(currentMatched);
                        const selectValue = selectedProductId || (formData.productName ? "temp_product" : "");

                        return (
                          <CustomSelect
                            isLoading={masterLoading && !formData.productName}
                            placeholder="Select Product"
                            isSearchable={true}
                            value={selectValue}
                            onChange={(e) => {
                              if (e.target.value === "temp_product") return;
                              handleProductChange(e.target.value);
                            }}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          >
                            {formData.productName && !hasMatchedInProducts && (
                              <option value="temp_product">{formData.productName}</option>
                            )}
                            {products.map((prod) => {
                              const label = prod.productCode ? `${prod.productCode} - ${prod.productName}` : (prod.productName || "Unnamed");
                              return (
                                <option key={prod._id} value={prod._id}>
                                  {label}
                                </option>
                              );
                            })}
                          </CustomSelect>
                        );
                      })()
                    )}
                    {errors.productName && (
                      <FormErrorMessage fontSize="0.7rem">
                        {errors.productName}
                      </FormErrorMessage>
                    )}
                  </FormControl>

                  <FormControl isInvalid={!!errors.shipperDimension} w={{ base: "100%", md: "205px" }} flexShrink={0}>
                    <CustomFormLabel>Shipper Dimension</CustomFormLabel>
                    <HStack spacing={1} align="center">
                      <CustomInput
                        placeholder="L"
                        value={formData.dimL}
                        maxLength={5}
                        isReadOnly={isReadOnly}
                        onChange={handleDimLChange}
                        w="52px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.75rem" color="gray.500" fontWeight="bold">x</Text>
                      <CustomInput
                        placeholder="W"
                        value={formData.dimW}
                        maxLength={5}
                        isReadOnly={isReadOnly}
                        onChange={handleDimWChange}
                        w="52px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.75rem" color="gray.500" fontWeight="bold">x</Text>
                      <CustomInput
                        placeholder="H"
                        value={formData.dimH}
                        maxLength={5}
                        isReadOnly={isReadOnly}
                        onChange={handleDimHChange}
                        w="52px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.75rem" color="gray.600" fontWeight="bold" flexShrink={0} ml={0.5}>
                        Cm
                      </Text>
                    </HStack>
                    {errors.shipperDimension && (
                      <FormErrorMessage fontSize="0.7rem">
                        {errors.shipperDimension}
                      </FormErrorMessage>
                    )}
                  </FormControl>

                  <FormControl isInvalid={!!errors.netWt} w={{ base: "100%", md: "160px" }} flexShrink={0}>
                    <CustomFormLabel>Net Wt</CustomFormLabel>
                    <HStack spacing={1} align="center">
                      <CustomInput
                        placeholder="00"
                        value={formData.netWt1}
                        maxLength={2}
                        isReadOnly={isReadOnly}
                        onChange={handleNetWt1Change}
                        w="42px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.9rem" color="gray.600" fontWeight="bold" mx={0.5}>.</Text>
                      <CustomInput
                        placeholder="000"
                        value={formData.netWt2}
                        maxLength={3}
                        isReadOnly={isReadOnly}
                        onChange={handleNetWt2Change}
                        w="50px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.75rem" color="gray.600" fontWeight="bold" flexShrink={0} ml={0.5}>
                        Kg
                      </Text>
                    </HStack>
                    {errors.netWt && (
                      <FormErrorMessage fontSize="0.7rem">
                        {errors.netWt}
                      </FormErrorMessage>
                    )}
                  </FormControl>

                  <FormControl isInvalid={!!errors.grossWt} w={{ base: "100%", md: "160px" }} flexShrink={0}>
                    <CustomFormLabel>Gross Wt</CustomFormLabel>
                    <HStack spacing={1} align="center">
                      <CustomInput
                        placeholder="00"
                        value={formData.grossWt1}
                        maxLength={2}
                        isReadOnly={isReadOnly}
                        onChange={handleGrossWt1Change}
                        w="42px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.9rem" color="gray.600" fontWeight="bold" mx={0.5}>.</Text>
                      <CustomInput
                        placeholder="000"
                        value={formData.grossWt2}
                        maxLength={3}
                        isReadOnly={isReadOnly}
                        onChange={handleGrossWt2Change}
                        w="50px"
                        style={{ height: "1.75rem", fontSize: "0.8rem", textAlign: "center", padding: "0 2px" }}
                      />
                      <Text fontSize="0.75rem" color="gray.600" fontWeight="bold" flexShrink={0} ml={0.5}>
                        Kg
                      </Text>
                    </HStack>
                    {errors.grossWt && (
                      <FormErrorMessage fontSize="0.7rem">
                        {errors.grossWt}
                      </FormErrorMessage>
                    )}
                  </FormControl>
                </Flex>

                {/* Row 2: Compact Shipper Number, Quantity, NOS, Bundle, Packing */}
                {(() => {
                  const isQtyFilled = Boolean(formData.quantity && Number(formData.quantity) > 0);
                  const hasNos = Boolean(formData.nos && String(formData.nos).trim() !== "");
                  const hasBundle = Boolean(formData.bundle && String(formData.bundle).trim() !== "");
                  const bothFilled = hasNos && hasBundle;
                  const singleFilled = (hasNos && !hasBundle) || (!hasNos && hasBundle);

                  const nosNum = Number(formData.nos);
                  const bundleNum = Number(formData.bundle);
                  const qtyNum = Number(formData.quantity);
                  const perShipperQty = nosNum * bundleNum;
                  const totalShippers = (perShipperQty > 0 && qtyNum > 0) ? Math.ceil(qtyNum / perShipperQty) : 0;
                  const fullShippers = (perShipperQty > 0 && qtyNum > 0) ? Math.floor(qtyNum / perShipperQty) : 0;
                  const remainder = (perShipperQty > 0 && qtyNum > 0) ? qtyNum % perShipperQty : 0;

                  return (
                    <VStack spacing={2} align="stretch" w="100%">
                      <Flex direction={{ base: "column", md: "row" }} spacing={3} gap={3} w="100%" align="flex-start" wrap="wrap">
                        <FormControl isRequired isInvalid={!!errors.totalBoxes} w={{ base: "100%", md: "135px" }} flexShrink={0}>
                          <CustomFormLabel>Shipper Number</CustomFormLabel>
                          <CustomInput
                            placeholder="Auto-calculated"
                            value={formData.totalBoxes}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#EDF2F7",
                              color: "#4A5568",
                              cursor: "not-allowed",
                            }}
                          />
                          {errors.totalBoxes && (
                            <FormErrorMessage fontSize="0.7rem">
                              {errors.totalBoxes}
                            </FormErrorMessage>
                          )}
                        </FormControl>

                        <FormControl isRequired isInvalid={!!errors.quantity} w={{ base: "100%", md: "120px" }} flexShrink={0}>
                          <CustomFormLabel>Quantity</CustomFormLabel>
                          <CustomInput
                            placeholder="Qty"
                            value={formData.quantity}
                            isReadOnly={isReadOnly}
                            onChange={handleQuantityChange}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          />
                          {errors.quantity && (
                            <FormErrorMessage fontSize="0.7rem">
                              {errors.quantity}
                            </FormErrorMessage>
                          )}
                        </FormControl>

                        <FormControl isInvalid={!!errors.nos || (singleFilled && !hasNos)} w={{ base: "100%", md: "70px" }} flexShrink={0}>
                          <CustomFormLabel style={{ fontSize: "0.75rem", color: "#2D3748" }}>
                            Nos
                          </CustomFormLabel>
                          <CustomInput
                            placeholder="Nos"
                            value={formData.nos}
                            isReadOnly={isReadOnly || !isQtyFilled}
                            onChange={handleNosChange}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: !isQtyFilled ? "#EDF2F7" : "inherit",
                            }}
                          />
                          {errors.nos && (
                            <FormErrorMessage fontSize="0.65rem">
                              {errors.nos}
                            </FormErrorMessage>
                          )}
                        </FormControl>

                        <FormControl isInvalid={!!errors.bundle || (singleFilled && !hasBundle)} w={{ base: "100%", md: "70px" }} flexShrink={0}>
                          <CustomFormLabel style={{ fontSize: "0.75rem", color: "#2D3748" }}>
                            Bundle
                          </CustomFormLabel>
                          <CustomInput
                            placeholder="Bundle"
                            value={formData.bundle}
                            isReadOnly={isReadOnly || !isQtyFilled}
                            onChange={handleBundleChange}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: !isQtyFilled ? "#EDF2F7" : "inherit",
                            }}
                          />
                          {errors.bundle && (
                            <FormErrorMessage fontSize="0.65rem">
                              {errors.bundle}
                            </FormErrorMessage>
                          )}
                        </FormControl>

                        <FormControl isRequired isInvalid={!!errors.packing} w={{ base: "100%", md: "140px" }} flexShrink={0}>
                          <CustomFormLabel>Packing</CustomFormLabel>
                          <CustomInput
                            placeholder="Nos x Bundle"
                            value={formData.packing}
                            isReadOnly={true}
                            style={{
                              height: "1.5rem",
                              fontSize: "0.75rem",
                              backgroundColor: "#EDF2F7",
                              color: "#4A5568",
                              cursor: "not-allowed",
                            }}
                          />
                          {errors.packing && (
                            <FormErrorMessage fontSize="0.7rem">
                              {errors.packing}
                            </FormErrorMessage>
                          )}
                        </FormControl>
                      </Flex>

                      {/* Live Shipper Calculation Breakdown */}
                      {bothFilled && isQtyFilled && perShipperQty > 0 ? (
                        <Box
                          mt={1}
                          ml={{ base: 0, md: "147px" }}
                          p={2.5}
                          px={3}
                          bg="green.50"
                          border="1px solid"
                          borderColor={errors.partialShipperHandling ? "red.400" : "green.300"}
                          borderRadius="md"
                          maxW={{ base: "100%", md: "480px" }}
                        >
                          <Text fontSize="0.7rem" color="green.800" fontWeight="bold">
                            📦 Shipper Calculation:
                          </Text>
                          <Text fontSize="0.68rem" color="green.900" mt={0.5}>
                            • Per Shipper Qty = {nosNum} × {bundleNum} = <b>{perShipperQty} pcs/box</b>
                          </Text>
                          <Text fontSize="0.68rem" color="green.900">
                            • Total Shipper = <b>{formData.totalBoxes || totalShippers} Shipper(s)</b>
                          </Text>
                          {remainder > 0 ? (
                            <VStack align="start" spacing={1.5} mt={1}>
                              <Text fontSize="0.68rem" color="green.700" italic>
                                ➔ {fullShippers} full Shipper(s) ({perShipperQty} pcs each) + 1 partial Shipper ({remainder} pcs)
                              </Text>

                              <Divider borderColor="green.200" my={0.5} />

                              <Text fontSize="0.68rem" color="green.900" fontWeight="bold">
                                Your quantity results in {remainder} extra pieces after {fullShippers} full Shipper(s). How would you like to handle this?
                              </Text>

                              <RadioGroup
                                value={formData.partialShipperHandling || ""}
                                onChange={(val) => {
                                  if (isReadOnly) return;
                                  setFormData((prev) => ({ ...prev, partialShipperHandling: val }));
                                  if (errors.partialShipperHandling) {
                                    setErrors((prev) => ({ ...prev, partialShipperHandling: "" }));
                                  }
                                }}
                              >
                                <VStack align="start" spacing={1}>
                                  <Radio value="separate" size="sm" colorScheme="green" isDisabled={isReadOnly}>
                                    <Text fontSize="0.68rem" color="green.900">
                                      Create as a separate partial Shipper (Shipper {fullShippers + 1} — {remainder} pcs)
                                    </Text>
                                  </Radio>
                                  <Radio value="add_to_last" size="sm" colorScheme="green" isDisabled={isReadOnly}>
                                    <Text fontSize="0.68rem" color="green.900">
                                      Add to the last Shipper (Shipper {fullShippers > 0 ? fullShippers : 1} — total {fullShippers > 0 ? perShipperQty + remainder : qtyNum} pcs)
                                    </Text>
                                  </Radio>
                                </VStack>
                              </RadioGroup>

                              {errors.partialShipperHandling && (
                                <Text fontSize="0.65rem" color="red.600" fontWeight="semibold">
                                  {errors.partialShipperHandling}
                                </Text>
                              )}
                            </VStack>
                          ) : (
                            <Text fontSize="0.68rem" color="green.700" italic mt={0.5}>
                              ➔ {fullShippers} full Shipper(s) ({perShipperQty} pcs each)
                            </Text>
                          )}
                        </Box>
                      ) : singleFilled ? (
                        <Text fontSize="0.68rem" color="orange.600" mt={0.5} ml={{ base: 0, md: "147px" }}>
                          Please fill both NOS and Bundle, or leave both empty.
                        </Text>
                      ) : errors.nosBundle ? (
                        <Text fontSize="0.68rem" color="red.500" mt={0.5} ml={{ base: 0, md: "147px" }}>
                          {errors.nosBundle}
                        </Text>
                      ) : null}
                    </VStack>
                  );
                })()}

                {/* Addresses Section with Company Name and Address Type side by side */}
                <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3} w="100%">
                  <VStack spacing={3} align="stretch" w="100%">
                    <Flex gap={2} w="100%">
                      <FormControl isRequired isInvalid={!!errors.companyName} flex={1.8}>
                        <CustomFormLabel>Company Name</CustomFormLabel>
                        <CustomInput
                          placeholder="Enter Company Name"
                          value={formData.companyName}
                          maxLength={100}
                          isReadOnly={isReadOnly}
                          onChange={(e) => {
                            if (isReadOnly) return;
                            setFormData({ ...formData, companyName: e.target.value });
                            if (errors.companyName) setErrors({ ...errors, companyName: "" });
                          }}
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.companyName && (
                          <FormErrorMessage fontSize="0.7rem">
                            {errors.companyName}
                          </FormErrorMessage>
                        )}
                      </FormControl>

                      <FormControl flex={0.85}>
                        <CustomFormLabel>Address Type</CustomFormLabel>
                        {!isReadOnly ? (
                          <CustomSelect
                            isLoading={masterLoading}
                            placeholder="Select Address"
                            value={deliveryAtType}
                            onChange={(e) => handleAddressTypeChange(e.target.value)}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          >
                            <option value="office">
                              Office {selectedClient?.officeAddress?.trim() ? (
                                <Box
                                  as="span"
                                  display="inline-flex"
                                  alignItems="center"
                                  justifyContent="center"
                                  bg="#22C55E"
                                  color="white"
                                  borderRadius="full"
                                  w="14px"
                                  h="14px"
                                  ml={1.5}
                                  verticalAlign="middle"
                                >
                                  <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                </Box>
                              ) : null}
                            </option>
                            <option value="factory">
                              Factory {selectedClient?.factoryAddress?.trim() ? (
                                <Box
                                  as="span"
                                  display="inline-flex"
                                  alignItems="center"
                                  justifyContent="center"
                                  bg="#22C55E"
                                  color="white"
                                  borderRadius="full"
                                  w="14px"
                                  h="14px"
                                  ml={1.5}
                                  verticalAlign="middle"
                                >
                                  <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                </Box>
                              ) : null}
                            </option>
                            {Array.isArray(selectedClient?.factoryUnits) &&
                              selectedClient.factoryUnits.map((unit, idx) => (
                                <option key={idx} value={`unit_${idx}`}>
                                  {unit.unitName || `Unit ${idx + 1}`} {unit.address?.trim() ? (
                                    <Box
                                      as="span"
                                      display="inline-flex"
                                      alignItems="center"
                                      justifyContent="center"
                                      bg="#22C55E"
                                      color="white"
                                      borderRadius="full"
                                      w="14px"
                                      h="14px"
                                      ml={1.5}
                                      verticalAlign="middle"
                                    >
                                      <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                    </Box>
                                  ) : null}
                                </option>
                              ))}
                            <option value="consignee">Consignee</option>
                            <option value="other">Other</option>
                          </CustomSelect>
                        ) : (
                          <CustomInput
                            value={(() => {
                              if (deliveryAtType === "office") return "OFFICE";
                              if (deliveryAtType === "factory") return "FACTORY";
                              if (deliveryAtType?.startsWith("unit_")) {
                                const idx = parseInt(deliveryAtType.replace("unit_", ""), 10);
                                const unitName = selectedClient?.factoryUnits?.[idx]?.unitName;
                                return (unitName || `UNIT ${idx + 1}`).toUpperCase();
                              }
                              if (deliveryAtType === "consignee") return "CONSIGNEE";
                              return (deliveryAtType || "").toUpperCase();
                            })()}
                            isReadOnly={true}
                            style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          />
                        )}
                      </FormControl>
                    </Flex>

                    {deliveryAtType === "consignee" && (
                      <Box
                        p={2}
                        border="1px solid"
                        borderColor="blue.200"
                        borderRadius="md"
                        bg="blue.50"
                        position="relative"
                        w="100%"
                      >
                        <Text fontSize="0.7rem" fontWeight="bold" color="blue.700">
                          Consignee Details:
                        </Text>
                        <Text fontSize="0.7rem">
                          <b>Name:</b> {consigneeData.consigneeName}
                        </Text>
                        <Text fontSize="0.7rem">
                          <b>Address:</b> {consigneeData.consigneeAddress}
                        </Text>
                        {consigneeData.consigneeGst && (
                          <Text fontSize="0.7rem">
                            <b>GST:</b> {consigneeData.consigneeGst}
                          </Text>
                        )}
                        {!isReadOnly && (
                          <Button
                            size="xs"
                            colorScheme="blue"
                            variant="outline"
                            position="absolute"
                            top={1}
                            right={1}
                            onClick={() => setIsConsigneeModalOpen(true)}
                            fontSize="0.7rem"
                            h="1.5rem"
                            tabIndex={0}
                          >
                            Edit
                          </Button>
                        )}
                      </Box>
                    )}

                    <FormControl isRequired isInvalid={!!errors.shippingAddress}>
                      <CustomFormLabel>Receiver</CustomFormLabel>
                      <Textarea
                        placeholder="Enter Receiver"
                        value={formData.shippingAddress}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          if (isReadOnly) return;
                          setFormData({ ...formData, shippingAddress: e.target.value });
                          if (errors.shippingAddress) setErrors({ ...errors, shippingAddress: "" });
                        }}
                        fontSize="0.75rem"
                        rows={3}
                        borderRadius="md"
                        borderColor="#CBD5E0"
                        _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
                        p={2}
                      />
                      {errors.shippingAddress && (
                        <FormErrorMessage fontSize="0.7rem">
                          {errors.shippingAddress}
                        </FormErrorMessage>
                      )}
                    </FormControl>
                  </VStack>

                  <VStack spacing={3} align="stretch" w="100%">
                    <FormControl isRequired isInvalid={!!errors.senderCompanyName}>
                      <CustomFormLabel>Company Name</CustomFormLabel>
                      <CustomInput
                        placeholder="Enter Company Name"
                        value={formData.senderCompanyName || ""}
                        maxLength={100}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          if (isReadOnly) return;
                          setFormData({ ...formData, senderCompanyName: e.target.value });
                          if (errors.senderCompanyName) setErrors({ ...errors, senderCompanyName: "" });
                        }}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.senderCompanyName && (
                        <FormErrorMessage fontSize="0.7rem">
                          {errors.senderCompanyName}
                        </FormErrorMessage>
                      )}
                    </FormControl>

                    <FormControl isRequired isInvalid={!!errors.billingAddress}>
                      <CustomFormLabel>Sender</CustomFormLabel>
                      <Textarea
                        placeholder="Enter Sender"
                        value={formData.billingAddress}
                        isReadOnly={isReadOnly}
                        onChange={(e) => {
                          if (isReadOnly) return;
                          setFormData({ ...formData, billingAddress: e.target.value });
                          if (errors.billingAddress) setErrors({ ...errors, billingAddress: "" });
                        }}
                        fontSize="0.75rem"
                        rows={3}
                        borderRadius="md"
                        borderColor="#CBD5E0"
                        _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
                        p={2}
                      />
                      {errors.billingAddress && (
                        <FormErrorMessage fontSize="0.7rem">
                          {errors.billingAddress}
                        </FormErrorMessage>
                      )}
                    </FormControl>
                  </VStack>
                </SimpleGrid>

                {/* Audit Fields if viewing/editing an existing record */}
                {id && formData.createdAt && (
                  <Box pt={1}>
                    <CreatedInfoFields
                      createdAt={formData.createdAt}
                      createdBy={formData.createdBy}
                    />
                  </Box>
                )}

                {/* PDF Generation Info Alert */}
                <Alert
                  status="info"
                  variant="left-accent"
                  borderRadius="md"
                  py={2}
                  px={3}
                  bg="blue.50"
                  borderColor="#275B9B"
                >
                  <AlertIcon color="#275B9B" boxSize="14px" />
                  <AlertDescription fontSize="0.72rem" color="#2C5282">
                    Maximum 8 boxes will be placed on each page. If you enter 12 boxes, the PDF will contain 8 boxes on page 1 and 4 boxes on page 2.
                  </AlertDescription>
                </Alert>
              </VStack>
            </Box>
          </SectionLayout>

          {/* Form Buttons */}
          <ButtonsLayout>
            {isReadOnly ? (
              <CustomButton
                designType={3}
                onClick={handleClose}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Close
              </CustomButton>
            ) : (
              <>
                {(() => {
                  const hasNos = Boolean(formData.nos && String(formData.nos).trim() !== "");
                  const hasBundle = Boolean(formData.bundle && String(formData.bundle).trim() !== "");
                  const isInvalidNosBundle =
                    (hasNos && !hasBundle) ||
                    (!hasNos && hasBundle) ||
                    (hasNos && hasBundle && (Number(formData.nos) < 1 || Number(formData.bundle) < 1));

                  return (
                    <CustomButton
                      onClick={handleSubmit}
                      isLoading={loading || fetching}
                      isDisabled={isInvalidNosBundle}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    >
                      {id ? "Update" : "Save"}
                    </CustomButton>
                  );
                })()}
                <CustomButton
                  designType={3}
                  onClick={handleClose}
                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                >
                  Cancel
                </CustomButton>
              </>
            )}
          </ButtonsLayout>
        </VStack>
      </FormLayout>

      <ConsigneeModal
        isOpen={isConsigneeModalOpen}
        onClose={() => setIsConsigneeModalOpen(false)}
        onConfirm={(data) => {
          setConsigneeData(data);
          setFormData((prev) => ({
            ...prev,
            shippingAddress: data.consigneeAddress || "",
          }));
        }}
        initialData={consigneeData}
      />
    </>
  );
}
