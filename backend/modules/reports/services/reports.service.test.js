jest.mock("exceljs", () => ({ Workbook: function Workbook() {} }));
jest.mock("../../order/models", () => ({
  OrderReceived: {},
  SalesOrderBooking: {},
}));
jest.mock("../../production/models", () => ({
  ArtWork: {},
  JobSheetPreparation: {
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  },
}));
jest.mock("../../process_approval/models", () => ({
  Foils: {},
  Emboss: {},
  DieDrawing: {},
  PrintingPlate: {},
  CoatingPlate: {},
  JobCardGenerate: { findOne: jest.fn(), findByIdAndUpdate: jest.fn() },
}));
jest.mock("../../../core/utils", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const reportsService = require("./reports.service");

describe("ReportsService._mapPendingQtyReportRow", () => {
  test("falls back to artWorkNo when formal Artwork Number is empty", () => {
    const row = reportsService._mapPendingQtyReportRow(
      { _id: "order1", updatedAt: "2026-01-01T00:00:00.000Z" },
      {
        aw: {
          artWorkNo: "SERIAL-000123",
          artWorkNumber: "",
          salesOrderBookingId: {},
        },
      }
    );

    expect(row.artworkInfo.artWorkNumber).toBe("SERIAL-000123");
  });

  test("prefers SalesOrderBooking.artWorkNumber when available", () => {
    const row = reportsService._mapPendingQtyReportRow(
      { _id: "order1", updatedAt: "2026-01-01T00:00:00.000Z" },
      {
        aw: {
          artWorkNo: "SERIAL-000123",
          artWorkNumber: "",
          salesOrderBookingId: { artWorkNumber: "AW-999" },
        },
      }
    );

    expect(row.artworkInfo.artWorkNumber).toBe("AW-999");
  });
});

describe("ReportsService._groupPendingQtyReportByProduct", () => {
  test("preserves '-' for grouped rows when no Artwork Number exists", () => {
    const grouped = reportsService._groupPendingQtyReportByProduct([
      {
        _id: "row1",
        poNo: "PO-1",
        sobNo: "SOB-19",
        pendingQuantity: 100,
        totalQuantity: 100,
        producedQuantity: 0,
        jobCardNo: "-",
        batchNumber: "-",
        artWorkNo: "SERIAL-000123",
        artworkInfo: { artWorkNumber: "-" },
      },
    ]);

    expect(grouped).toHaveLength(1);
    expect(grouped[0].artworkInfo.artWorkNumber).toBe("-");
    expect(grouped[0].artWorkNo).toBe("SERIAL-000123");
  });
});

describe("Pending Qty calculations", () => {
  test("shows pending as totalQuantity when production has not started (job sheet path)", () => {
    const rows = [];
    reportsService._pushPendingQtyRowsFromJobSheetDetail(
      rows,
      { _id: "order1" },
      { artWorkNumber: "AW-1" },
      {
        js: { jobCardNo: "JC-1", createdAt: "2026-01-01T00:00:00.000Z" },
        detail: { orderQuantity: 100, pendingQty: 100, productionQty: 0 },
      }
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].totalQuantity).toBe(100);
    expect(rows[0].producedQuantity).toBe(0);
    expect(rows[0].pendingQuantity).toBe(100);
  });

  test("shows pending as totalQuantity when no job sheet exists", () => {
    const rows = [];
    reportsService._pushPendingQtyRowsWithoutJobSheet(
      rows,
      { _id: "order1", updatedAt: "2026-01-01T00:00:00.000Z" },
      { artWorkNumber: "AW-1", batches: [] },
      250
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].totalQuantity).toBe(250);
    expect(rows[0].producedQuantity).toBe(0);
    expect(rows[0].pendingQuantity).toBe(250);
  });

});

