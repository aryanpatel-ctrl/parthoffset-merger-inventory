import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  FiPrinter,
  FiArrowRight,
  FiFileText,
  FiLayers,
  FiPackage,
  FiInbox,
  FiTag,
} from "react-icons/fi";
import { BiBrush } from "react-icons/bi";
import { TbCube } from "react-icons/tb";
import apiClient from "../../../api/client";
import { useUser } from "../../../Admin/context/UserContext";

// In-memory module cache to display widget immediately without loading skeleton flash
let widgetCache = {
  products: null,
  totalProductsCount: 0,
  statusCounts: null,
};

export default function ProductWiseProgressWidget({ data: propData }) {
  const navigate = useNavigate();
  const { user, isSuperAdmin } = useUser();

  const isAdmin = user?.roles?.some((role) => {
    const name = typeof role === "object" ? role?.roleName : role;
    return name && (name.toLowerCase().trim() === "admin" || name.toLowerCase().trim() === "super admin");
  });
  const isAdminOrSuperAdmin = Boolean(isSuperAdmin || isAdmin);
  const [products, setProducts] = useState(() => propData || widgetCache.products || []);
  const [loading, setLoading] = useState(() => !propData && !widgetCache.products);
  const [totalProductsCount, setTotalProductsCount] = useState(() => widgetCache.totalProductsCount || 0);
  const [statusCounts, setStatusCounts] = useState(() => widgetCache.statusCounts || {
    onTrack: 0,
    atRisk: 0,
    overdue: 0,
  });

  const fetchProgressData = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await apiClient.get("/report-product-progress/list?limit=5");
      const list = res?.data || [];
      const summary = res?.summary || {};
      const total = res?.pagination?.total ?? list.length;
      const counts = {
        onTrack: summary.onTrack ?? 0,
        atRisk: summary.atRisk ?? 0,
        overdue: summary.overdue ?? 0,
      };

      setProducts(list);
      setTotalProductsCount(summary.total ?? total);
      setStatusCounts(counts);

      widgetCache.products = list;
      widgetCache.totalProductsCount = summary.total ?? total;
      widgetCache.statusCounts = counts;
    } catch (err) {
      console.error("Failed to fetch product-wise progress:", err);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAdminOrSuperAdmin) return;
    if (propData && propData.length > 0) {
      setProducts(propData.slice(0, 5));
      setTotalProductsCount(propData.length);
      const onTrack = propData.filter(
        (p) => String(p.status || "").toLowerCase() === "on track"
      ).length;
      const atRisk = propData.filter(
        (p) => String(p.status || "").toLowerCase() === "at risk"
      ).length;
      const overdue = propData.filter(
        (p) => String(p.status || "").toLowerCase() === "overdue"
      ).length;
      setStatusCounts({ onTrack, atRisk, overdue });
      setLoading(false);
      return;
    }

    const hasCache = Boolean(widgetCache.products && widgetCache.products.length > 0);
    fetchProgressData(hasCache);
  }, [propData]);

  const getStageBadgeStyle = (stage) => {
    const s = String(stage || "").toLowerCase();
    if (s.includes("card")) {
      return {
        bg: "#ECFDF5",
        color: "#047857",
        border: "#A7F3D0",
        icon: <FiPrinter size={13} />,
      };
    }
    if (s.includes("sheet")) {
      return {
        bg: "#FEF3C7",
        color: "#92400E",
        border: "#FDE68A",
        icon: <FiFileText size={13} />,
      };
    }
    if (s.includes("art")) {
      return {
        bg: "#E0F2FE",
        color: "#0369A1",
        border: "#BAE6FD",
        icon: <BiBrush size={13} />,
      };
    }
    if (s.includes("sob") || s.includes("sales")) {
      return {
        bg: "#FAF5FF",
        color: "#7E22CE",
        border: "#E9D5FF",
        icon: <FiTag size={13} />,
      };
    }
    if (s.includes("order") || s.includes("received")) {
      return {
        bg: "#F0F9FF",
        color: "#0284C7",
        border: "#BAE6FD",
        icon: <FiInbox size={13} />,
      };
    }
    return {
      bg: "#F1F5F9",
      color: "#334155",
      border: "#CBD5E1",
      icon: <FiPackage size={13} />,
    };
  };

  const getStatusBadgeStyle = (status) => {
    switch (String(status || "").toLowerCase()) {
      case "on track":
        return {
          bg: "#ECFDF5",
          color: "#059669",
          border: "#A7F3D0",
        };
      case "at risk":
        return {
          bg: "#FFFBEB",
          color: "#D97706",
          border: "#FDE68A",
        };
      case "overdue":
        return {
          bg: "#FEF2F2",
          color: "#DC2626",
          border: "#FECACA",
        };
      default:
        return {
          bg: "#F1F5F9",
          color: "#475569",
          border: "#E2E8F0",
        };
    }
  };

  const formatSobDisplay = (sob) => {
    if (!sob || sob === "-") return "-";
    if (Array.isArray(sob)) {
      const list = sob.map((s) => String(s || "").trim()).filter((s) => s && s !== "-");
      const unique = [...new Set(list)];
      return unique.length > 0 ? unique.join(", ") : "-";
    }
    const str = String(sob).trim();
    if (!str || str === "-") return "-";
    return str;
  };

  const onTrackCount = statusCounts.onTrack;
  const atRiskCount = statusCounts.atRisk;
  const overdueCount = statusCounts.overdue;

  if (!isAdminOrSuperAdmin) return null;

  return (
    <div
      style={{
        background: "#ffffff",
        borderRadius: "12px",
        border: "1px solid #E2E8F0",
        borderTop: "3.5px solid #E28743",
        boxShadow: "0 2px 10px rgba(0, 0, 0, 0.04)",
        padding: "20px 24px",
        marginBottom: "24px",
        marginTop: "16px",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
          marginBottom: "16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <TbCube size={26} color="#E28743" />
          <span
            style={{
              fontSize: "18px",
              fontWeight: "700",
              color: "#1E293B",
              letterSpacing: "-0.2px",
            }}
          >
            Product-wise Progress Report
          </span>
          <span
            style={{
              background: "#FFF5EB",
              color: "#DD6B20",
              border: "1px solid #FBD38D",
              borderRadius: "6px",
              padding: "2px 8px",
              fontSize: "11px",
              fontWeight: "700",
              letterSpacing: "0.5px",
            }}
          >
            NEW
          </span>
        </div>

        <button
          onClick={() => navigate("/detailedproductwiseprogressreport")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "#0F2942",
            color: "#ffffff",
            border: "none",
            borderRadius: "8px",
            padding: "8px 16px",
            fontSize: "13px",
            fontWeight: "600",
            cursor: "pointer",
            transition: "all 0.2s ease",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "#1E3A8A")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "#0F2942")}
        >
          <FiArrowRight size={14} />
          Show All Products
        </button>
      </div>

      {/* Table */}
      <div style={{ overflowX: "auto" }}>
        <table
          style={{
            width: "100%",
            borderCollapse: "collapse",
            textAlign: "left",
          }}
        >
          <thead>
            <tr style={{ borderBottom: "1px solid #F1F5F9" }}>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                PRODUCT NAME
              </th>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                CLIENT
              </th>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                ORDER ID
              </th>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                CURRENT STAGE
              </th>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                DAYS IN STAGE
              </th>
              <th
                style={{
                  padding: "12px 14px",
                  fontSize: "11px",
                  fontWeight: "700",
                  color: "#64748B",
                  textTransform: "uppercase",
                  letterSpacing: "0.5px",
                }}
              >
                STATUS
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              [1, 2, 3, 4].map((n) => (
                <tr key={`skeleton-${n}`} style={{ borderBottom: "1px solid #F1F5F9" }}>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "160px",
                        height: "16px",
                        background: "#F1F5F9",
                        borderRadius: "4px",
                        marginBottom: "6px",
                      }}
                    />
                    <div
                      style={{
                        width: "100px",
                        height: "12px",
                        background: "#F8FAFC",
                        borderRadius: "4px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "80px",
                        height: "22px",
                        background: "#F1F5F9",
                        borderRadius: "14px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "70px",
                        height: "16px",
                        background: "#F1F5F9",
                        borderRadius: "4px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "90px",
                        height: "24px",
                        background: "#F1F5F9",
                        borderRadius: "14px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "50px",
                        height: "16px",
                        background: "#F1F5F9",
                        borderRadius: "4px",
                      }}
                    />
                  </td>
                  <td style={{ padding: "14px" }}>
                    <div
                      style={{
                        width: "70px",
                        height: "24px",
                        background: "#F1F5F9",
                        borderRadius: "14px",
                      }}
                    />
                  </td>
                </tr>
              ))
            ) : products.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  style={{
                    padding: "36px 14px",
                    textAlign: "center",
                    color: "#94A3B8",
                    fontSize: "14px",
                    fontWeight: "500",
                  }}
                >
                  No pending products currently found.
                </td>
              </tr>
            ) : (
              products.map((item) => {
                const stageStyle = getStageBadgeStyle(item.currentStage);
                const statusStyle = getStatusBadgeStyle(item.status);
                const step = item.stageProgress?.step || (
                  String(item.currentStage || "").toLowerCase().includes("card") ? 5 :
                  String(item.currentStage || "").toLowerCase().includes("sheet") ? 4 :
                  String(item.currentStage || "").toLowerCase().includes("art") ? 3 :
                  String(item.currentStage || "").toLowerCase().includes("sob") ? 2 : 1
                );
                const isJobStage = step === 4 || step === 5;

                return (
                  <tr
                    key={item.id}
                    style={{
                      borderBottom: "1px solid #F1F5F9",
                      transition: "background 0.15s ease",
                    }}
                    onMouseEnter={(e) =>
                      (e.currentTarget.style.background = "#F8FAFC")
                    }
                    onMouseLeave={(e) =>
                      (e.currentTarget.style.background = "transparent")
                    }
                  >
                    {/* Product Name & Code */}
                    <td style={{ padding: "14px" }}>
                      {isJobStage ? (
                        <div>
                          <div
                            style={{
                              fontSize: "13px",
                              fontWeight: "700",
                              color: "#275B9B",
                              lineHeight: "1.3",
                            }}
                          >
                            {item.productNames || item.productName}
                          </div>
                          {(() => {
                            const jobNo = step === 4
                              ? (item.jobSheetNo && item.jobSheetNo !== "-" ? item.jobSheetNo : null)
                              : (item.jobCardNo && item.jobCardNo !== "-" ? item.jobCardNo : (item.jobSheetNo && item.jobSheetNo !== "-" ? item.jobSheetNo : null));
                            if (!jobNo) return null;
                            const label = step === 4 ? "JS" : (item.jobCardNo && item.jobCardNo !== "-" ? "JC" : "JS");
                            const displayNo = String(jobNo).toUpperCase().startsWith(label) ? jobNo : `${label}: ${jobNo}`;
                            return (
                              <div
                                style={{
                                  fontSize: "12px",
                                  fontWeight: "500",
                                  color: "#334155",
                                  marginTop: "2px",
                                  lineHeight: "1.35",
                                }}
                              >
                                {displayNo}
                              </div>
                            );
                          })()}
                          <div
                            style={{
                              fontSize: "11px",
                              color: "#64748B",
                              marginTop: "2px",
                              lineHeight: "1.35",
                            }}
                          >
                            SOB: {formatSobDisplay(item.sobNo)}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div
                            style={{
                              fontSize: "14px",
                              fontWeight: "600",
                              color: "#1E293B",
                              lineHeight: "1.3",
                            }}
                          >
                            {item.productName}
                          </div>
                          {item.productCode && item.productCode !== "-" && (
                            <div
                              style={{
                                fontSize: "11px",
                                color: "#94A3B8",
                                marginTop: "1px",
                              }}
                            >
                              {item.productCode}
                            </div>
                          )}
                          <div
                            style={{
                              fontSize: "11px",
                              color: "#64748B",
                              marginTop: "2px",
                              lineHeight: "1.35",
                            }}
                          >
                            SOB: {formatSobDisplay(item.sobNo)}
                          </div>
                        </div>
                      )}
                    </td>

                    {/* Client */}
                    <td style={{ padding: "14px" }}>
                      <span
                        style={{
                          display: "inline-block",
                          background: "#F1F5F9",
                          color: "#475569",
                          fontSize: "12px",
                          fontWeight: "500",
                          padding: "3px 12px",
                          borderRadius: "14px",
                        }}
                      >
                        {item.client}
                      </span>
                    </td>

                    {/* Order ID */}
                    <td
                      style={{
                        padding: "14px",
                        fontSize: "13px",
                        fontWeight: "500",
                        color: "#475569",
                      }}
                    >
                      {item.orderId && !String(item.orderId).trim().toUpperCase().startsWith("SOB") ? item.orderId : "-"}
                    </td>

                    {/* Current Stage */}
                    <td style={{ padding: "14px" }}>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          background: stageStyle.bg,
                          color: stageStyle.color,
                          border: `1px solid ${stageStyle.border}`,
                          fontSize: "12px",
                          fontWeight: "600",
                          padding: "4px 12px",
                          borderRadius: "14px",
                        }}
                      >
                        {stageStyle.icon}
                        {item.currentStage}
                      </span>
                    </td>

                    {/* Days in Stage */}
                    <td
                      style={{
                        padding: "14px",
                        fontSize: "13px",
                        fontWeight: "500",
                        color: "#475569",
                      }}
                    >
                      {item.daysInStage}
                    </td>

                    {/* Status */}
                    <td style={{ padding: "14px" }}>
                      <span
                        style={{
                          display: "inline-block",
                          background: statusStyle.bg,
                          color: statusStyle.color,
                          border: `1px solid ${statusStyle.border}`,
                          fontSize: "12px",
                          fontWeight: "600",
                          padding: "4px 14px",
                          borderRadius: "14px",
                        }}
                      >
                        {item.status}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "12px",
          marginTop: "16px",
          paddingTop: "6px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            flexWrap: "wrap",
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "#F8FAFC",
              border: "1px solid #E2E8F0",
              borderRadius: "16px",
              padding: "4px 12px",
              fontSize: "12px",
              fontWeight: "600",
              color: "#334155",
            }}
          >
            <span
              style={{
                width: "8px",
                height: "8px",
                borderRadius: "50%",
                background: "#10B981",
              }}
            />
            {onTrackCount} On Track
          </span>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "#F8FAFC",
              border: "1px solid #E2E8F0",
              borderRadius: "16px",
              padding: "4px 12px",
              fontSize: "12px",
              fontWeight: "600",
              color: "#334155",
            }}
          >
            <span
              style={{
                width: "8px",
                height: "8px",
                borderRadius: "50%",
                background: "#F59E0B",
              }}
            />
            {atRiskCount} At Risk
          </span>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "#F8FAFC",
              border: "1px solid #E2E8F0",
              borderRadius: "16px",
              padding: "4px 12px",
              fontSize: "12px",
              fontWeight: "600",
              color: "#334155",
            }}
          >
            <span
              style={{
                width: "8px",
                height: "8px",
                borderRadius: "50%",
                background: "#EF4444",
              }}
            />
            {overdueCount} Overdue
          </span>
        </div>

        <div style={{ fontSize: "13px", color: "#64748B", fontWeight: "500" }}>
          Showing {products.length} of {totalProductsCount || products.length} pending products
        </div>
      </div>
    </div>
  );
}
