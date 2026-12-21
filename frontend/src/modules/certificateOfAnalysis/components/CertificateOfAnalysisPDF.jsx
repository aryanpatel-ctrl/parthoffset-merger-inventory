import React from "react";
import { Document, Page, View, Text, Image, StyleSheet } from "@react-pdf/renderer";
import {
  COA_SPEC_ROWS,
  buildCoaPageHeader,
  chunkCoaPages,
  coaLetterhead,
  hasCoaSpecValue,
} from "../utils/coaHelpers";

const BORDER_COLOR = "#CBD5E0";
const HEADER_BG = "#E2E8F0";
const LABEL_BG = "#EDF2F7";

const styles = StyleSheet.create({
  page: {
    padding: 18,
    fontSize: 8,
    fontFamily: "Helvetica",
    color: "#181C32",
    backgroundColor: "#FFFFFF",
  },
  logoWrap: {
    alignItems: "center",
    marginBottom: 6,
  },
  logoImage: {
    height: 30,
    objectFit: "contain",
  },
  addressText: {
    fontSize: 7.5,
    color: "#3F4254",
    textAlign: "center",
    marginTop: 2,
  },
  titleBox: {
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: BORDER_COLOR,
    backgroundColor: HEADER_BG,
    paddingVertical: 4,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  titleText: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: "#181C32",
  },
  table: {
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderColor: BORDER_COLOR,
    marginBottom: 6,
  },
  row: {
    flexDirection: "row",
  },
  cell: {
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: BORDER_COLOR,
    paddingVertical: 2,
    paddingHorizontal: 5,
    justifyContent: "center",
  },
  labelCell: {
    backgroundColor: LABEL_BG,
    fontFamily: "Helvetica-Bold",
    color: "#181C32",
  },
  headerRowCell: {
    backgroundColor: HEADER_BG,
    fontFamily: "Helvetica-Bold",
    color: "#181C32",
    fontSize: 8,
  },
  boldText: {
    fontFamily: "Helvetica-Bold",
    color: "#181C32",
  },
  valueText: {
    fontFamily: "Helvetica",
    color: "#181C32",
  },
  valueBoldText: {
    fontFamily: "Helvetica-Bold",
    color: "#181C32",
  },
});

/**
 * The certificate as an A4 PDF, two products a page, on our company's letterhead (`company`: useCompanyProfile's)
 */
export const CertificateOfAnalysisPDF = ({ details, items, company }) => {
  const letterhead = coaLetterhead(company);
  const normalizedItems =
    Array.isArray(items) && items.length > 0
      ? items
      : details
        ? [details]
        : [];
  const pages = chunkCoaPages(normalizedItems, 2);

  return (
    <Document>
      {pages.map((pageItems, pageIdx) => {
        const pageHeader = buildCoaPageHeader(pageItems);

        return (
          <Page key={`coa-page-${pageIdx}`} size="A4" style={styles.page}>
            <View style={styles.logoWrap}>
              <Image src={letterhead.logo} style={styles.logoImage} />
              {letterhead.address ? <Text style={styles.addressText}>{letterhead.address}</Text> : null}
              {letterhead.email ? <Text style={styles.addressText}>Email: {letterhead.email}</Text> : null}
            </View>
            <View style={styles.titleBox}>
              <Text style={styles.titleText}>Certificate of Analysis</Text>
            </View>

            {/* Shared Header Details Table */}
            <View style={styles.table}>
              <View style={styles.row}>
                <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                  <Text style={styles.boldText}>Client Name</Text>
                </View>
                <View style={[styles.cell, { width: "80%" }]}>
                  <Text style={styles.valueBoldText}>{pageHeader.clientName}</Text>
                </View>
              </View>

              <View style={styles.row}>
                <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                  <Text style={styles.boldText}>PO Number</Text>
                </View>
                <View style={[styles.cell, { width: "30%" }]}>
                  <Text style={styles.valueText}>{pageHeader.poNo}</Text>
                </View>
                <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                  <Text style={styles.boldText}>PO Date</Text>
                </View>
                <View style={[styles.cell, { width: "30%" }]}>
                  <Text style={styles.valueText}>{pageHeader.poDate}</Text>
                </View>
              </View>

              <View style={styles.row}>
                <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                  <Text style={styles.boldText}>Invoice Number</Text>
                </View>
                <View style={[styles.cell, { width: "30%" }]}>
                  <Text style={styles.valueText}>{pageHeader.invoiceNo}</Text>
                </View>
                <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                  <Text style={styles.boldText}>Date</Text>
                </View>
                <View style={[styles.cell, { width: "30%" }]}>
                  <Text style={styles.valueText}>{pageHeader.date}</Text>
                </View>
              </View>
            </View>

            {/* Unified Product & Specification Blocks (max 2 per page) */}
            {pageItems.map((data, itemIdx) => {
              const specs = data?.specs || {};
              const batchText = String(data?.batchNo || "").trim();
              const hasBatchNo = Boolean(batchText && batchText !== "-");
              const visibleSpecRows = COA_SPEC_ROWS.filter(
                (row) =>
                  row.key === "printingMethod" || hasCoaSpecValue(specs[row.key])
              );

              return (
                <View key={`coa-item-${pageIdx}-${itemIdx}`} style={styles.table}>
                  <View style={styles.row}>
                    <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                      <Text style={styles.boldText}>Product Name</Text>
                    </View>
                    <View style={[styles.cell, { width: "35%" }]}>
                      <Text style={styles.valueBoldText}>{data?.productName || "-"}</Text>
                    </View>
                    <View style={[styles.cell, styles.labelCell, { width: "22.5%" }]}>
                      <Text style={styles.boldText}>Quantity</Text>
                    </View>
                    <View style={[styles.cell, { width: "22.5%" }]}>
                      <Text style={styles.valueText}>{data?.quantity || "-"}</Text>
                    </View>
                  </View>

                  <View style={styles.row}>
                    <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                      <Text style={styles.boldText}>Packing</Text>
                    </View>
                    <View style={[styles.cell, { width: "35%" }]}>
                      <Text style={styles.valueText}>{data?.packing || "-"}</Text>
                    </View>
                    <View style={[styles.cell, styles.labelCell, { width: "22.5%" }]}>
                      <Text style={styles.boldText}>Total Shipper</Text>
                    </View>
                    <View style={[styles.cell, { width: "22.5%" }]}>
                      <Text style={styles.valueText}>{data?.totalShipper || "-"}</Text>
                    </View>
                  </View>

                  {hasBatchNo && (
                    <View style={styles.row}>
                      <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                        <Text style={styles.boldText}>Batch No</Text>
                      </View>
                      <View style={[styles.cell, { width: "80%" }]}>
                        <Text style={styles.valueText}>{batchText}</Text>
                      </View>
                    </View>
                  )}

                  {visibleSpecRows.length > 0 && (
                    <>
                      <View style={styles.row}>
                        <View style={[styles.cell, styles.headerRowCell, { width: "20%" }]}>
                          <Text />
                        </View>
                        <View style={[styles.cell, styles.headerRowCell, { width: "35%" }]}>
                          <Text style={styles.boldText}>Specification</Text>
                        </View>
                        <View style={[styles.cell, styles.headerRowCell, { width: "22.5%" }]}>
                          <Text style={styles.boldText}>Finding</Text>
                        </View>
                        <View style={[styles.cell, styles.headerRowCell, { width: "22.5%" }]}>
                          <Text style={styles.boldText}>Remarks</Text>
                        </View>
                      </View>

                      {visibleSpecRows.map((row) => (
                        <View key={row.key} style={styles.row}>
                          <View style={[styles.cell, styles.labelCell, { width: "20%" }]}>
                            <Text style={styles.boldText}>{row.label}</Text>
                          </View>
                          <View style={[styles.cell, { width: "35%" }]}>
                            <Text style={styles.valueText}>{specs[row.key] || "-"}</Text>
                          </View>
                          <View style={[styles.cell, { width: "22.5%" }]}>
                            <Text style={styles.valueText}>{data?.findings?.[row.key] || ""}</Text>
                          </View>
                          <View style={[styles.cell, { width: "22.5%" }]}>
                            <Text style={styles.valueText}>{data?.remarks?.[row.key] || ""}</Text>
                          </View>
                        </View>
                      ))}
                    </>
                  )}
                </View>
              );
            })}
          </Page>
        );
      })}
    </Document>
  );
};

export default CertificateOfAnalysisPDF;
