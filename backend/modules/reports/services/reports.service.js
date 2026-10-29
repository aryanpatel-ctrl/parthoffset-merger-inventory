//repots.service.js

const ExcelJS = require('exceljs');
const OrderReceived = require('../../order/models').OrderReceived;
const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
const ArtWork = require('../../production/models').ArtWork;
const Foils = require('../../process_approval/models').Foils;
const Emboss = require('../../process_approval/models').Emboss;
const DieDrawing = require('../../process_approval/models').DieDrawing;
const PrintingPlate = require('../../process_approval/models').PrintingPlate;
const CoatingPlate = require('../../process_approval/models').CoatingPlate;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const Dispatch = require('../../dispatch/models/dispatch.model');
const Coating = require('../../master/models').Coating;
const Vendor = require('../../master/models').Vendor;
const Product = require('../../master/models').Product;
const { logger } = require('../../../core/utils');
const mongoose = require('mongoose');
const User = require('../../../core/models').User;


// In-memory cache for Product-Wise Progress Report to provide instant (<5ms) pagination navigation
let productProgressCache = {
  timestamp: 0,
  allProducts: null,
  summary: null,
};
let productProgressInFlightPromise = null;

class ReportsService {
  /**
   * Helper: Get Reference ID from artwork or jobcard
   */
  _getReferenceId(item) {
    if (!item) return '';
    if (item.artWorkId?.salesOrderBookingId?.referenceId) {
      return item.artWorkId.salesOrderBookingId.referenceId;
    }
    if (item.jobCardNo?.artWork && Array.isArray(item.jobCardNo.artWork)) {
      for (const art of item.jobCardNo.artWork) {
        if (art?.salesOrderBookingId?.referenceId) {
          return art.salesOrderBookingId.referenceId;
        }
      }
    }
    return '';
  }

  /**
   * Helper: Format date as DD/MM/YYYY
   */
  _formatDate(date) {
    if (!date) return '';
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  }

  /**
   * Helper: Build date filter
   */
  _buildDateFilter(fromDate, toDate, dateFieldName = 'date', status = null) {
    const cleanFromDate = Array.isArray(fromDate) ? fromDate[0] : fromDate;
    const cleanToDate = Array.isArray(toDate) ? toDate[0] : toDate;
    const filter = {};
    if (cleanFromDate || cleanToDate) {
      filter[dateFieldName] = {};
      if (cleanFromDate) {
        const start = new Date(cleanFromDate + "T00:00:00.000Z");
        start.setUTCMinutes(start.getUTCMinutes() - 330);
        filter[dateFieldName].$gte = start;
      }
      if (cleanToDate) {
        const end = new Date(cleanToDate + "T23:59:59.999Z");
        end.setUTCMinutes(end.getUTCMinutes() - 330);
        filter[dateFieldName].$lte = end;
      }
    }

    if (status === 'deleted') {
      filter.status = { $in: [2, 3] };
    } else if (status === 'active' || status === 'pending' || status === 'draft' || status === 'complete' || status === 'completed' || status === 'approval_pending' || status === 'approved' || status === 'correction_required' || status === 'rejected') {
      filter.status = 1;
    } else if (status !== null && status !== undefined && status !== 'all' && status !== '') {
      if (!isNaN(status)) {
        const parsed = Number(status);
        if (parsed === 2 || parsed === 3) {
          filter.status = { $in: [2, 3] };
        } else {
          filter.status = parsed;
        }
      } else {
        filter.status = status;
      }
    } else {
      filter.status = { $nin: [2, 3] };
    }
    return filter;
  }

  /**
   * Helper: Map numeric or string status to Display Text
   */
  _getDisplayStatus(statusVal) {
    if (statusVal === undefined || statusVal === null || statusVal === '') return '';
    // Handle numeric values
    const STATUS_LABELS = { 0: 'Inactive', 1: 'Active', 2: 'Deleted', 3: 'Pending' };
    if (typeof statusVal === 'number') {
      return STATUS_LABELS[statusVal] || String(statusVal);
    }
    // Handle string values (e.g., 'pending' -> 'Pending', 'in_progress' -> 'In Progress')
    if (typeof statusVal === 'string') {
      const trimmed = statusVal.trim();
      if (!trimmed) return '';
      return trimmed
        .split('_')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ');
    }
    return statusVal;
  }

  _getTotalCoatingPlateCount(plate) {
    const hasSavedPlateCount =
      plate?.noOfPlate !== undefined && plate?.noOfPlate !== null && plate?.noOfPlate !== '';
    const basePlateCount = hasSavedPlateCount ? Number(plate.noOfPlate) || 0 : 1;
    return basePlateCount + (Number(plate?.noOfExtraPlates) || 0);
  }

  _countPlatesForSide(side) {
    if (!side || !side.colors) return 0;
    const { colors, pantoneInkCodes } = side;
    const cmykCount = ["c", "m", "y", "k"].filter((key) => colors[key]).length;
    const pantoneCount = colors.pantone ? (pantoneInkCodes?.length || 0) : 0;
    return cmykCount + pantoneCount;
  }

  _countPlatesFromJobCardArtworks(jobCard) {
    const artworks = jobCard?.artWorkDetails;
    if (!Array.isArray(artworks) || artworks.length === 0) return 0;

    const aggregated = {
      front: { c: false, m: false, y: false, k: false, pantone: false, inks: new Set() },
      back: { c: false, m: false, y: false, k: false, pantone: false, inks: new Set() },
    };

    const inkId = (ink) => (ink && typeof ink === "object" ? ink._id || ink.id : ink);

    artworks.forEach((aw) => {
      const sides = [
        { src: aw?.printingFrontSide, target: aggregated.front, fallbackInks: aw?.frontPantoneInkCode },
        { src: aw?.printingBackSide, target: aggregated.back, fallbackInks: aw?.backPantoneInkCode },
      ];

      sides.forEach(({ src, target, fallbackInks }) => {
        const colors = src?.colors || {};
        if (colors.c) target.c = true;
        if (colors.m) target.m = true;
        if (colors.y) target.y = true;
        if (colors.k) target.k = true;
        if (colors.pantone) target.pantone = true;

        const inkList =
          Array.isArray(src?.pantoneInkCodes) && src.pantoneInkCodes.length
            ? src.pantoneInkCodes
            : (Array.isArray(fallbackInks) ? fallbackInks : []);

        inkList.forEach((ink) => {
          const id = inkId(ink);
          if (id) target.inks.add(String(id));
        });
      });
    });

    const tally = (s) =>
      ["c", "m", "y", "k"].filter((key) => s[key]).length + (s.pantone ? s.inks.size : 0);

    return tally(aggregated.front) + tally(aggregated.back);
  }

  _getTotalPrintingPlateCount(plate) {
    const savedFront = Number(plate.noOfFrontPlate) || 0;
    const savedBack = Number(plate.noOfBackPlate) || 0;
    const savedExtra = Number(plate.noOfExtraPlates) || 0;
    const savedTotal = savedFront + savedBack + savedExtra;
    if (savedTotal > 0) return savedTotal;

    const fromOwnSides =
      this._countPlatesForSide(plate.printingFrontSide) +
      this._countPlatesForSide(plate.printingBackSide) +
      this._countPlatesForSide(plate.extraFrontSide) +
      this._countPlatesForSide(plate.extraBackSide);
    if (fromOwnSides > 0) return fromOwnSides + savedExtra;

    return this._countPlatesFromJobCardArtworks(plate.jobCardNo) + savedExtra;
  }

  _isObjectIdLike(value) {
    return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value.trim());
  }

  _getBatchKey(batch, index = null) {
    if (!batch) return '';
    const name = String(
      batch.batchName ||
      batch.batchNumber ||
      batch.batchNo ||
      batch.name ||
      batch.label ||
      ''
    ).trim().toLowerCase();
    if (name && name !== '-') return `name_${name}`;

    const bId = batch.batchId || batch._id || '';
    if (bId) return String(bId);
    const qty = Number(
      batch.orderQty ||
      batch.qty ||
      batch.orderQuantity ||
      0
    );
    const indexSuffix = index !== null && index !== undefined ? `::idx_${index}` : '';
    return `_qty_${qty}${indexSuffix}`;
  }

  _getInkName(ink) {
    if (!ink) return '';
    if (typeof ink === 'string') return this._isObjectIdLike(ink) ? '' : ink;
    if (typeof ink === 'object') {
      return ink.materialName || ink.name || ink.inkName || ink.PANTONENAME || ink.pantoneName || ink.label || '';
    }
    return '';
  }

  _getInkNames(inks = []) {
    if (!Array.isArray(inks)) return [];
    return inks.map((ink) => this._getInkName(ink)).filter(Boolean);
  }

  _getColorsFromPrintingSide(side, fallbackInks = []) {
    if (!side?.colors) return [];
    const colors = [];
    if (side.colors.c) colors.push('C');
    if (side.colors.m) colors.push('M');
    if (side.colors.y) colors.push('Y');
    if (side.colors.k) colors.push('K');

    if (side.colors.pantone) {
      const ownInkNames = this._getInkNames(side.pantoneInkCodes);
      const fallbackInkNames = this._getInkNames(fallbackInks);
      const pantoneNames = ownInkNames.length ? ownInkNames : fallbackInkNames;
      pantoneNames.forEach((name) => colors.push(name));
    }

    return colors;
  }

  _getPrintingPlateColors(plate) {
    const colors = new Set([
      ...this._getColorsFromPrintingSide(plate.printingFrontSide),
      ...this._getColorsFromPrintingSide(plate.printingBackSide),
      ...this._getColorsFromPrintingSide(plate.extraFrontSide),
      ...this._getColorsFromPrintingSide(plate.extraBackSide),
    ]);

    if (Array.isArray(plate.jobCardNo?.artWorkDetails)) {
      plate.jobCardNo.artWorkDetails.forEach((artwork) => {
        this._getColorsFromPrintingSide(artwork.printingFrontSide, artwork.frontPantoneInkCode)
          .forEach((color) => colors.add(color));
        this._getColorsFromPrintingSide(artwork.printingBackSide, artwork.backPantoneInkCode)
          .forEach((color) => colors.add(color));
      });
    }

    return Array.from(colors).join(', ') || '';
  }

  _getPrintingPlateFrontColors(plate) {
    const colors = new Set([
      ...this._getColorsFromPrintingSide(plate.printingFrontSide),
      ...this._getColorsFromPrintingSide(plate.extraFrontSide),
    ]);

    if (Array.isArray(plate.jobCardNo?.artWorkDetails)) {
      plate.jobCardNo.artWorkDetails.forEach((artwork) => {
        this._getColorsFromPrintingSide(artwork.printingFrontSide, artwork.frontPantoneInkCode)
          .forEach((color) => colors.add(color));
      });
    }

    return Array.from(colors).join(', ') || '-';
  }

  _getPrintingPlateBackColors(plate) {
    const colors = new Set([
      ...this._getColorsFromPrintingSide(plate.printingBackSide),
      ...this._getColorsFromPrintingSide(plate.extraBackSide),
    ]);

    if (Array.isArray(plate.jobCardNo?.artWorkDetails)) {
      plate.jobCardNo.artWorkDetails.forEach((artwork) => {
        this._getColorsFromPrintingSide(artwork.printingBackSide, artwork.backPantoneInkCode)
          .forEach((color) => colors.add(color));
      });
    }

    return Array.from(colors).join(', ') || '-';
  }

  _formatColorValue(value) {
    if (!value) return '';
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (this._isObjectIdLike(trimmed)) return '';
      return trimmed.toUpperCase();
    }
    if (typeof value === 'object') {
      const label = value.colorCode || value.code || value.name || value.materialName || value.inkName || value.label || '';
      return typeof label === 'string' ? label.trim().toUpperCase() : '';
    }
    return String(value).trim().toUpperCase();
  }

  _getCoatingPlateColor(plate) {
    return this._formatColorValue(plate?.colorCode) || 'K';
  }

  /**
   * Order Received Report
   */
  async generateOrderReceivedReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);

    if (status === 'pending') {
      filter.orderReceivedStatus = { $nin: ["complete", "done", "Done", "Complete"] };
    } else if (status === 'completed') {
      filter.orderReceivedStatus = { $in: ["complete", "done", "Done", "Complete"] };
    }

    const orders = await OrderReceived.find(filter)
      .populate('client product category products')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Order Received');

    worksheet.columns = [
      { header: 'Order No', key: 'orderNo', width: 15 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Client', key: 'client', width: 20 },
      { header: 'Product', key: 'product', width: 20 },
      { header: 'PO', key: 'poNo', width: 15 },
      { header: 'Category', key: 'category', width: 20 },
      { header: 'Qty', key: 'totalQuantity', width: 10 },
      { header: 'Order Received Status', key: 'orderReceivedStatus', width: 20 }
    ];

    orders.forEach((order) => {
      worksheet.addRow({
        orderNo: order.orderNo,
        date: this._formatDate(order.date),
        client: order.client?.clientName || '',
        product:
          (order.products || []).map((p) => p.productName).filter(Boolean).join(', ') ||
          order.product?.productName ||
          '',
        poNo: order.poNo,
        category: order.category?.name || '',
        totalQuantity: order.totalQuantity,
        orderReceivedStatus: this._getDisplayStatus(order.orderReceivedStatus)
      });
    });

    return this._writeWorkbook(res, workbook, 'OrderReceivedReport.xlsx');
  }

  /**
   * Sales Order Booking Report
   */
  async generateSalesOrderBookingReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);

    if (status === 'pending') {
      filter.salesOrderBookingStatus = { $nin: ["complete", "done", "Done", "Complete"] };
    } else if (status === 'completed') {
      filter.salesOrderBookingStatus = { $in: ["complete", "done", "Done", "Complete"] };
    }

    const bookings = await SalesOrderBooking.find(filter)
      .populate('client product category orderMode')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Sales Order Booking');

    worksheet.columns = [
      { header: 'SOB No', key: 'sobNo', width: 15 },
      { header: 'Order No', key: 'orderNo', width: 15 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Client', key: 'client', width: 20 },
      { header: 'Product', key: 'product', width: 20 },
      { header: 'Category', key: 'category', width: 20 },
      { header: 'Quantity', key: 'totalQuantity', width: 10 },
      { header: 'Sales Order Booking Status', key: 'salesOrderBookingStatus', width: 25 }
    ];

    bookings.forEach((booking) => {
      worksheet.addRow({
        sobNo: booking.sobNo,
        orderNo: booking.orderNo,
        date: this._formatDate(booking.date),
        client: booking.client?.clientName || '',
        product: booking.product?.productName || '',
        category: booking.category?.name || '',
        totalQuantity: booking.totalQuantity,
        salesOrderBookingStatus: this._getDisplayStatus(booking.salesOrderBookingStatus)
      });
    });

    return this._writeWorkbook(res, workbook, 'SalesOrderBookingReport.xlsx');
  }

  /**
   * ArtWork Report
   */
  async generateArtWorkReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);

    if (status === 'pending') {
      filter.artWorkStatus = { $nin: ["approval_pending", "Approval Pending", "approved", "Approved", "correction_required", "need_correction", "Correction Required", "rejected", "Rejected"] };
    } else if (status === 'approval_pending') {
      filter.artWorkStatus = { $in: ["approval_pending", "Approval Pending"] };
    } else if (status === 'approved') {
      filter.artWorkStatus = { $in: ["approved", "Approved"] };
    } else if (status === 'correction_required') {
      filter.artWorkStatus = { $in: ["correction_required", "need_correction", "Correction Required"] };
    } else if (status === 'rejected') {
      filter.artWorkStatus = { $in: ["rejected", "Rejected"] };
    }

    const artworks = await ArtWork.find(filter)
      .populate('client product category')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('ArtWork Report');

    worksheet.columns = [
      { header: 'Art Work No', key: 'artWorkNo', width: 20 },
      { header: 'Sob No', key: 'sobNo', width: 15 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Client', key: 'client', width: 20 },
      { header: 'Product', key: 'product', width: 20 },
      { header: 'Category', key: 'category', width: 20 },
      { header: 'Quantity', key: 'totalQuantity', width: 10 },
      { header: 'Art Work Status', key: 'artWorkStatus', width: 15 }
    ];

    artworks.forEach((artwork) => {
      worksheet.addRow({
        artWorkNo: artwork.artWorkNumber || artwork.artWorkNo || '',
        sobNo: artwork.sobNo,
        date: this._formatDate(artwork.date),
        client: artwork.client?.clientName || '',
        product: artwork.product?.productName || '',
        category: artwork.category?.name || '',
        totalQuantity: artwork.totalQuantity || '',
        artWorkStatus: this._getDisplayStatus(artwork.artWorkStatus)
      });
    });

    return this._writeWorkbook(res, workbook, 'ArtWorkReport.xlsx');
  }

  /**
   * Foils Report
   */
  async generateFoilsReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);
    if (status === 'pending') {
      filter.$or = [{ foilsStatus: 'pending' }, { foilsStatus: null }, { foilsStatus: '' }, { foilsStatus: { $exists: false } }];
      filter.status = 1;
    } else if (status === 'draft' || status === 'complete') {
      filter.foilsStatus = status;
      filter.status = 1;
    }
    const foils = await Foils.find(filter)
      .populate({
        path: 'artWorkId',
        populate: { path: 'salesOrderBookingId', select: 'referenceId' }
      })
      .populate({
        path: 'jobCardNo',
        populate: {
          path: 'artWork',
          populate: { path: 'salesOrderBookingId', select: 'referenceId' }
        }
      })
      .populate('productId')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Foils Report');

    worksheet.columns = [
      { header: 'Reference ID', key: 'referenceId', width: 20 },
      { header: 'Art Work No', key: 'artWorkNo', width: 20 },
      { header: 'Job Card No', key: 'jobCardNo', width: 20 },
      { header: 'PO No', key: 'poNo', width: 20 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Product', key: 'product', width: 25 },
      { header: 'Foils Status', key: 'foilsStatus', width: 15 }
    ];

    foils.forEach((foil) => {
      const fs = (foil.foilsStatus || 'pending').toLowerCase();
      const foilsStatusLabel = fs === 'complete' ? 'Sent' : fs.charAt(0).toUpperCase() + fs.slice(1);
      worksheet.addRow({
        referenceId: this._getReferenceId(foil),
        artWorkNo: foil.artWorkId?.artWorkNumber || foil.artWorkId?.artWorkNo || '',
        jobCardNo: foil.jobCardNo?.jobCardNo || foil.jobCardNo?._id?.toString() || foil.jobCardNo?.toString() || '-',
        poNo: foil.artWorkId?.poNo || '',
        date: this._formatDate(foil.date),
        product: foil.productId?.productName || '',
        foilsStatus: foilsStatusLabel
      });
    });

    return this._writeWorkbook(res, workbook, 'FoilsReport.xlsx');
  }

  /**
   * Emboss Report
   */
  async generateEmbossReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);
    if (status === 'pending') {
      filter.$or = [{ embossStatus: 'pending' }, { embossStatus: null }, { embossStatus: '' }, { embossStatus: { $exists: false } }];
      filter.status = 1;
    } else if (status === 'draft' || status === 'complete') {
      filter.embossStatus = status;
      filter.status = 1;
    }
    const embossList = await Emboss.find(filter)
      .populate({
        path: 'artWorkId',
        populate: { path: 'salesOrderBookingId', select: 'referenceId' }
      })
      .populate({
        path: 'jobCardNo',
        populate: {
          path: 'artWork',
          populate: { path: 'salesOrderBookingId', select: 'referenceId' }
        }
      })
      .populate('productId')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Emboss Report');

    worksheet.columns = [
      { header: 'Reference ID', key: 'referenceId', width: 20 },
      { header: 'Art Work No', key: 'artWorkNo', width: 20 },
      { header: 'Job Card No', key: 'jobCardNo', width: 20 },
      { header: 'PO No', key: 'poNo', width: 20 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Product', key: 'product', width: 25 },
      { header: 'Emboss Status', key: 'embossStatus', width: 15 }
    ];

    embossList.forEach((emboss) => {
      const es = (emboss.embossStatus || 'pending').toLowerCase();
      const embossStatusLabel = es === 'complete' ? 'Sent' : es.charAt(0).toUpperCase() + es.slice(1);
      worksheet.addRow({
        referenceId: this._getReferenceId(emboss),
        artWorkNo: emboss.artWorkId?.artWorkNumber || emboss.artWorkId?.artWorkNo || '',
        jobCardNo: emboss.jobCardNo?.jobCardNo || emboss.jobCardNo?._id?.toString() || emboss.jobCardNo?.toString() || '-',
        poNo: emboss.artWorkId?.poNo || '',
        date: this._formatDate(emboss.date),
        product: emboss.productId?.productName || '',
        embossStatus: embossStatusLabel
      });
    });

    return this._writeWorkbook(res, workbook, 'EmbossReport.xlsx');
  }

  /**
   * Die Drawing Report
   */
  async generateDieDrawingReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'sendingDate', status);
    const dieDrawings = await DieDrawing.find(filter)
      .populate({
        path: 'jobCardNo',
        populate: {
          path: 'artWork',
          populate: { path: 'salesOrderBookingId', select: 'referenceId' }
        }
      })
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Die Drawing Report');

    worksheet.columns = [
      { header: 'Reference ID', key: 'referenceId', width: 20 },
      { header: 'Job Card No', key: 'jobCardNo', width: 25 },
      { header: 'Paper Size', key: 'paperSize', width: 20 },
      { header: 'Sent Date', key: 'sentDate', width: 15 },
      { header: 'Approval Date', key: 'approvalDate', width: 15 },
      { header: 'Type', key: 'mode', width: 15 },
      { header: 'Status', key: 'dieDrawingStatus', width: 15 },
    ];

    dieDrawings.forEach((item) => {
      let approvalDate = '';
      const rawApprovalDate =
        item.correctionInformation?.receivedApprovalDate ||
        item.plateTimestamps?.approvalRejectionDate ||
        (["complete", "done"].includes((item.dieDrawingStatus || "").toLowerCase()) ? item.updatedAt : null);
      if (rawApprovalDate) {
        const d = new Date(rawApprovalDate);
        approvalDate = d.toLocaleDateString("en-GB", { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, ', ');
      }
      let sentDate = '';
      const dateVal = item.sendingDate || item.createdAt;
      if (dateVal) {
        const d = new Date(dateVal);
        sentDate = d.toLocaleDateString("en-GB", { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, ', ');
      }

      worksheet.addRow({
        referenceId: this._getReferenceId(item),
        jobCardNo: item.jobCardNo?.jobCardNo || '',
        paperSize: item.jobCardNo?.jobPaperSize || '',
        sentDate: sentDate || '-',
        approvalDate: approvalDate || '-',
        mode: item.mode && item.mode.toLowerCase() !== "auto" ? item.mode.charAt(0).toUpperCase() + item.mode.slice(1) : '-',
        dieDrawingStatus: this._getDisplayStatus(item.dieDrawingStatus),
      });
    });

    return this._writeWorkbook(res, workbook, 'DieDrawingReport.xlsx');
  }

  /**
   * Printing Plate Report
   */
  async generatePrintingPlateReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);
    const plates = await PrintingPlate.find(filter)
      .populate({
        path: 'jobCardNo',
        populate: [
          { path: 'artWorkDetails.frontPantoneInkCode', select: 'materialName name inkName PANTONENAME pantoneName label' },
          { path: 'artWorkDetails.backPantoneInkCode', select: 'materialName name inkName PANTONENAME pantoneName label' },
        ],
      })
      .populate('printingFrontSide.pantoneInkCodes printingBackSide.pantoneInkCodes extraFrontSide.pantoneInkCodes extraBackSide.pantoneInkCodes')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Printing Plate Report');

    worksheet.columns = [
      { header: 'Job Card No', key: 'jobCardNo', width: 25 },
      { header: 'Printing Plate Created Date', key: 'createdAt', width: 25 },
      { header: 'Plate Size', key: 'plateSize', width: 15 },
      { header: 'Extra Plate Qty', key: 'noOfExtraPlates', width: 15 },
      { header: 'Total Plate Count', key: 'totalPlateCount', width: 18 },
      { header: 'Front Colors', key: 'frontColors', width: 25 },
      { header: 'Back Colors', key: 'backColors', width: 25 },
      { header: 'Extra Plate Reason', key: 'extraPlateReason', width: 25 },
      { header: 'Status', key: 'printingPlateStatus', width: 15 },
    ];

    plates.forEach((plate) => {
      let len = plate.printingPlateMachine?.plateSizeLength || "";
      let wid = plate.printingPlateMachine?.plateSizeWidth || "";
      let plateSize = (len && wid) ? `${len} x ${wid}` : (len || wid || "-");

      let extraReason = plate.extraPlateReason || "";
      if (extraReason.includes("Other") && plate.otherReason) {
        extraReason = extraReason.replace("Other", `Other (${plate.otherReason})`);
      }

      worksheet.addRow({
        jobCardNo: plate.jobCardNo?.jobCardNo || plate.jobCardNo?._id?.toString() || plate.jobCardNo?.toString() || '-',
        createdAt: this._formatDate(plate.createdAt),
        plateSize: plateSize,
        noOfExtraPlates: plate.noOfExtraPlates || 0,
        totalPlateCount: this._getTotalPrintingPlateCount(plate),
        frontColors: this._getPrintingPlateFrontColors(plate),
        backColors: this._getPrintingPlateBackColors(plate),
        extraPlateReason: extraReason || "-",
        printingPlateStatus: this._getDisplayStatus(plate.printingPlateStatus),
      });
    });

    return this._writeWorkbook(res, workbook, 'PrintingPlateReport.xlsx');
  }

  /**
   * Coating Plate Report
   */
  async generateCoatingPlateReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'date', status);
    const plates = await CoatingPlate.find(filter).populate('jobCardNo').lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Coating Plate Report');

    worksheet.columns = [
      { header: 'Job Card No', key: 'jobCardNo', width: 25 },
      { header: 'Coating Plate Created Date', key: 'createdAt', width: 25 },
      { header: 'Plate Size', key: 'plateSize', width: 15 },
      { header: 'Extra Plate Qty', key: 'noOfExtraPlates', width: 15 },
      { header: 'Total Plate Count', key: 'totalPlateCount', width: 18 },
      { header: 'Color', key: 'color', width: 20 },
      { header: 'Extra Plate Reason', key: 'extraPlateReason', width: 25 },
      { header: 'Status', key: 'coatingPlateStatus', width: 15 },
    ];

    plates.forEach((plate) => {
      let len = plate.coatingPlateMachine?.plateSizeLength || "";
      let wid = plate.coatingPlateMachine?.plateSizeWidth || "";
      let plateSize = (len && wid) ? `${len} x ${wid}` : (len || wid || "-");

      let extraReason = plate.extraPlateReason || "";
      if (extraReason.includes("Other") && plate.otherReason) {
        extraReason = extraReason.replace("Other", `Other (${plate.otherReason})`);
      }

      worksheet.addRow({
        jobCardNo: plate.jobCardNo?.jobCardNo || plate.jobCardNo?._id?.toString() || plate.jobCardNo?.toString() || '-',
        createdAt: this._formatDate(plate.createdAt),
        plateSize: plateSize,
        noOfExtraPlates: Number(plate.noOfExtraPlates) || 0,
        totalPlateCount: this._getTotalCoatingPlateCount(plate),
        color: this._getCoatingPlateColor(plate),
        extraPlateReason: extraReason || "-",
        coatingPlateStatus: this._getDisplayStatus(plate.coatingPlateStatus),
      });
    });

    return this._writeWorkbook(res, workbook, 'CoatingPlateReport.xlsx');
  }

  /**
   * Job Sheet Report
   */
  async generateJobSheetReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'createdAt', status);

    if (status === 'pending') {
      filter.jobSheetStatus = { $nin: ["complete", "done", "Done", "Complete"] };
    } else if (status === 'completed') {
      filter.jobSheetStatus = { $in: ["complete", "done", "Done", "Complete"] };
    }

    const jobSheets = await JobSheetPreparation.find(filter)
      .populate('category paperType artWork')
      .populate({
        path: 'artWorkDetails.artWorkId',
        select: 'artWorkNo artWorkNumber sobNo poNo salesOrderBookingId',
        populate: { path: 'salesOrderBookingId', select: 'sobNo poNo artWorkNumber' }
      })
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Job Sheet Report');

    worksheet.columns = [
      { header: 'Job Card No', key: 'jobCardNo', width: 20 },
      { header: 'Date', key: 'createdAt', width: 25 },
      { header: 'Art Work No', key: 'artWorkNo', width: 25 },
      { header: 'Sob Id', key: 'sobId', width: 25 },
      { header: 'Artwork Status', key: 'artworkStatus', width: 15 },
      { header: 'Job Sheet Status', key: 'jobSheetStatus', width: 15 },
      { header: 'Job Card Flag', key: 'jobCardFlag', width: 15 },
    ];

    jobSheets.forEach((sheet) => {
      const details = (Array.isArray(sheet.artWork) && typeof sheet.artWork[0] === 'object' && sheet.artWork.length > 0)
        ? sheet.artWork
        : (sheet.artWorkDetails || []);
      const normId = (id) => String(id?._id || id || '');
      const artWorkList = Array.isArray(sheet.artWork) ? sheet.artWork : [];
      const artWorkNos = [
        ...new Set(
          (sheet.artWorkDetails || [])
            .map((d) => {
              const matchedArt = artWorkList.find(
                (a) => normId(a?._id) === normId(d?.artWorkId)
              );
              return (
                matchedArt?.artWorkNumber ||
                matchedArt?.salesOrderBookingId?.artWorkNumber ||
                d?.artWorkId?.artWorkNumber ||
                d?.artWorkId?.salesOrderBookingId?.artWorkNumber ||
                d?.artWorkNumber ||
                matchedArt?.artWorkNo ||
                d?.artWorkNo
              );
            })
            .filter(Boolean)
        ),
      ];

      if (!artWorkNos.length && artWorkList.length > 0) {
        artWorkList.forEach((a) => {
          const num =
            a?.artWorkNumber ||
            a?.salesOrderBookingId?.artWorkNumber ||
            a?.artWorkNo;
          if (num) artWorkNos.push(num);
        });
      }

      const sobNos = [...new Set((sheet.artWorkDetails || []).map((d) => d.sobNo).filter(Boolean))];

      const total = details.length || 0;
      const completed = details.filter((aw) => {
        const st = String(aw.artWorkStatus || "").trim().toLowerCase();
        const isApproved = st === "approved" || st === "complete" || st === "completed";
        const isSent =
          aw.sendForApproval?.status === "yes" ||
          aw.sendForApprovalStatus === "yes" ||
          aw.correctionInformation?.correctionRequire === "yes";
        const isFinal =
          aw.correctionInformation?.markAsFinalRevision === true ||
          aw.markAsFinalRevision === true ||
          isApproved;
        return isApproved && (isSent ? isFinal : true);
      }).length || 0;
      const artworkStatus = `${completed}/${total}`;

      const isComplete = ["complete", "completed"].includes(String(sheet.jobSheetStatus || "").trim().toLowerCase());
      const jobSheetStatus = isComplete ? "Complete" : "Pending";

      const isDone = sheet.jobCardFlag === true || ["true", "done", "completed"].includes(String(sheet.jobCardFlag || "").trim().toLowerCase());
      const jobCardFlag = isDone ? "Done" : "Pending";

      worksheet.addRow({
        jobCardNo: sheet.jobCardNo || '-',
        createdAt: this._formatDate(sheet.createdAt),
        artWorkNo: artWorkNos.length > 0 ? artWorkNos.join(', ') : '-',
        sobId: sobNos.length > 0 ? sobNos.join(', ') : '-',
        artworkStatus: artworkStatus,
        jobSheetStatus: jobSheetStatus,
        jobCardFlag: jobCardFlag,
      });
    });

    return this._writeWorkbook(res, workbook, 'JobSheetReport.xlsx');
  }

  /**
   * Job Card Scheduling Report
   */
  async generateJobCardReport(res, fromDate, toDate, status) {
    const filter = this._buildDateFilter(fromDate, toDate, 'createdAt', status);

    if (status === 'pending') {
      filter.jobCardStatus = { $nin: ['complete'] };
    } else if (status === 'completed') {
      filter.jobCardStatus = 'complete';
    }

    const jobCards = await JobCardGenerate.find(filter)
      .populate({
        path: 'jobCardNo',
        populate: [
          {
            path: 'artWork',
            populate: {
              path: 'salesOrderBookingId',
            },
          },
          { path: 'paperTypes', select: 'name' },
          { path: 'paperType', select: 'name' },
        ],
      })
      .populate('category paperType')
      .lean();

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Job Card Report');

    worksheet.columns = [
      { header: 'Job Card No', key: 'jobCardNo', width: 20 },
      { header: 'Created Date', key: 'createdAt', width: 25 },
      { header: 'Sob No', key: 'sobNo', width: 25 },
      { header: 'Reference ID', key: 'referenceId', width: 25 },
      { header: 'Category', key: 'category', width: 20 },
      { header: 'Paper Type', key: 'paperType', width: 25 },
      { header: 'GSM', key: 'gsm', width: 10 },
      { header: 'Status', key: 'jobCardStatus', width: 15 },
    ];

    const isMongoId = (val) => typeof val === 'string' && /^[0-9a-fA-F]{24}$/.test(val.trim());
    const getCleanPaperName = (p) => {
      if (!p) return null;
      if (typeof p === 'object') {
        const name = p.name || p.paperTypeName || p.label;
        return name && !isMongoId(name) ? String(name).trim() : null;
      }
      if (typeof p === 'string') {
        const trimmed = p.trim();
        return trimmed && trimmed !== '-' && !isMongoId(trimmed) ? trimmed : null;
      }
      return null;
    };

    jobCards.forEach((card) => {
      const details = card.artWorkDetails || [];
      const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
      const referenceId = this._getReferenceId(card);

      let paperNames = [];
      if (details.length > 0) {
        paperNames = details.map((d) => getCleanPaperName(d.paper || d.paperType)).filter(Boolean);
      }
      if (paperNames.length === 0 && Array.isArray(card.jobCardNo?.paperTypes) && card.jobCardNo.paperTypes.length > 0) {
        paperNames = card.jobCardNo.paperTypes.map(getCleanPaperName).filter(Boolean);
      }
      if (paperNames.length === 0 && Array.isArray(card.paperTypes) && card.paperTypes.length > 0) {
        paperNames = card.paperTypes.map(getCleanPaperName).filter(Boolean);
      }
      const uniquePaperNames = [...new Set(paperNames)];
      const resolvedPaperType =
        uniquePaperNames.length > 0
          ? uniquePaperNames.join(', ')
          : getCleanPaperName(card.paperType) || getCleanPaperName(card.jobCardNo?.paperType) || '-';

      worksheet.addRow({
        jobCardNo: card.jobCardNo?.jobCardNo || card.jobCardNo?._id?.toString() || '-',
        createdAt: this._formatDate(card.createdAt),
        sobNo: sobNos.length > 0 ? sobNos.join(', ') : '-',
        referenceId: referenceId || '-',
        category: card.category?.name || '-',
        paperType: resolvedPaperType,
        gsm: card.gsm || '-',
        jobCardStatus: this._getDisplayStatus(card.jobCardStatus),
      });
    });

    return this._writeWorkbook(res, workbook, 'JobCardReport.xlsx');
  }

  /**
   * Helper: Sum production from artWorkDetails (handles both batches and root level)
   */
  _sumProduction(detail) {
    let batchSum = 0;
    if (detail.artWorkBatches && detail.artWorkBatches.length > 0) {
      detail.artWorkBatches.forEach(b => {
        batchSum += Math.max(Number(b.completedProductionQty) || 0, Number(b.productionQty) || 0);
      });
    }
    const rootSum = Math.max(Number(detail.completedProductionQty) || 0, Number(detail.productionQty) || 0);
    return Math.max(batchSum, rootSum);
  }

  /**
   * Helper: Format pending/extra quantity with +/- sign
   */
  _formatPendingExtraQuantity(value) {
    if (value === null || value === undefined) return "0";
    const numericValue = Number(value);
    if (numericValue > 0) return `-${numericValue}`;
    if (numericValue < 0) return `+${Math.abs(numericValue)}`;
    return "0";
  }

  _normalizeMatchKey(value) {
    return String(value || "").trim().toLowerCase();
  }

  _detailMatchesTarget(detail, { sobNo, artWorkNo, batchName }) {
    if (!detail) return false;
    const targetSob = this._normalizeMatchKey(sobNo);
    const targetAw = this._normalizeMatchKey(artWorkNo);
    const detailSob = this._normalizeMatchKey(detail.sobNo);
    const detailAw = this._normalizeMatchKey(detail.artWorkNo);

    const sobMatches = !targetSob || detailSob === targetSob || detailSob === "-";
    const awMatches = !targetAw || detailAw === targetAw;
    if (!sobMatches || !awMatches) return false;

    if (batchName && batchName !== "-") {
      const batches = Array.isArray(detail.artWorkBatches) ? detail.artWorkBatches : [];
      return batches.some(
        (b) => this._normalizeMatchKey(b.batchName) === this._normalizeMatchKey(batchName)
      );
    }

    return true;
  }

  /**
   * Compute pending-qty display for report rows.
   * DB pendingQty stores remaining balance;
   */
  _computePendingQtyRowValues(line, { isBatch = false, isManuallyClosed = false, fallbackOrderQty = 0 } = {}) {
    const produced = isBatch
      ? Math.max(Number(line.completedProductionQty) || 0, Number(line.productionQty) || 0)
      : this._sumProduction(line);

    const rawOrderQty = Number(
      line.orderQty ||
      line.qty ||
      line.orderQuantity ||
      (isBatch ? 0 : line.orderQuantity) ||
      0
    );
    const orderQty = rawOrderQty > 0 ? rawOrderQty : Number(fallbackOrderQty || 0);

    // Step 1 - order quantity (opening balance)
    // restored on load: saved + prodQty
    let opening = orderQty;
    if (opening === 0) {
      const savedPending = Number(line.pendingQty) || 0;
      opening = savedPending + produced;
    }

    // pending calculation
    let pending = opening - produced;
    if (line.pendingQtyManuallyClosed || isManuallyClosed) {
      pending = 0;
    }
    return { opening, produced, pending };
  }

  _toMillis(value) {
    if (!value) return 0;
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }

  _getJobSheetActivityTime(jobSheet) {
    if (!jobSheet) return 0;
    return (
      this._toMillis(jobSheet.updatedAt) ||
      this._toMillis(jobSheet.createdAt) ||
      0
    );
  }

  _getOrderActivityTime(order) {
    if (!order) return 0;
    return (
      this._toMillis(order.date) ||
      this._toMillis(order.createdAt) ||
      0
    );
  }

  _mapPendingQtyReportRow(order, options = {}) {
    const {
      aw = null,
      jobCardNo = "-",
      batchNumber = "-",
      totalQuantity = 0,
      producedQuantity = null,
      pendingQuantity = 0,
      paperType = null,
      gsm = null,
      product = null,
      category = null,
      artworkInfo = null,
      artWorkNo = "",
      lastActivityAt = null,
      jobSheetId = null,
      batchName = "-",
      batchIndex = null,
      canClosePendingQty = false,
      pendingQtyManuallyClosed = false,
      pendingQtyManuallyClosedReason = "",
      setToZeroReason = null,
      setToZeroReasonUser = null,
      setToZeroReasonText = null,
      setToZeroDisplayReason = null,
      setToZeroAt = null,
      setToZeroBy = null,
      setToZeroPreviousPendingQty = null,
      reportDate = null,
      jobSheetCreatedAt = null,
      jobSheetDate = null,
      jobType = "",
      openingPendingQty = null,
    } = options;

    const awActivity = aw ? (this._toMillis(aw.updatedAt) || this._toMillis(aw.createdAt) || 0) : 0;
    const providedActivity = this._toMillis(lastActivityAt) || 0;
    const orderActivity = this._getOrderActivityTime(order);

    const activityMs = Math.max(providedActivity, awActivity, orderActivity);

    const resolvedArtworkInfo = artworkInfo || (aw ? {
      ...aw,
      artWorkNumber: aw?.artWorkNumber || aw?.salesOrderBookingId?.artWorkNumber || aw?.artWorkNo || "",
    } : { artWorkNumber: "" });

    const resolvedProduct = product || order.product;
    const resolvedProductName = resolvedProduct?.productName || options.productName || order.productName || "";

    return {
      ...order,
      artWorkNo: artWorkNo || aw?.artWorkNo || "",
      jobCardNo: jobCardNo || "-",
      batchNumber: batchNumber || "-",
      totalQuantity,
      orderQty: options.orderQty ?? totalQuantity,
      orderQuantity: options.orderQuantity ?? totalQuantity,
      producedQuantity,
      pendingQuantity,
      paperType: paperType || order.paperType,
      gsm: gsm ?? order.gsm,
      product: resolvedProduct,
      productName: resolvedProductName,
      category: category || order.category,
      artworkInfo: resolvedArtworkInfo,
      lastActivityAt: activityMs > 0 ? new Date(activityMs).toISOString() : null,
      updatedAt: activityMs > 0 ? new Date(activityMs).toISOString() : order.updatedAt,
      reportDate: reportDate || order.date || order.createdAt || null,
      jobSheetId: jobSheetId || null,
      batchName: batchName || "-",
      batchIndex: batchIndex ?? null,
      batchId: options.batchId || null,
      canClosePendingQty: Boolean(canClosePendingQty),
      pendingQtyManuallyClosed: Boolean(pendingQtyManuallyClosed),
      pendingQtyManuallyClosedReason: pendingQtyManuallyClosedReason,
      setToZeroReason,
      setToZeroReasonUser,
      setToZeroReasonText,
      setToZeroDisplayReason: setToZeroDisplayReason || pendingQtyManuallyClosedReason || "",
      setToZeroAt,
      setToZeroBy,
      setToZeroPreviousPendingQty: setToZeroPreviousPendingQty ?? null,
      jobSheetCreatedAt: jobSheetCreatedAt || null,
      jobSheetDate: jobSheetDate || null,
      jobType: jobType || "",
      openingPendingQty: openingPendingQty ?? null,
    };
  }

  _pushPendingQtyRowsFromJobSheetDetail(reportData, order, aw, match, processedJobSheetBatches = null) {
    const { js, detail } = match;
    const batches = Array.isArray(detail?.artWorkBatches) ? detail.artWorkBatches : [];
    const jobCardNo = (js.jobCardNo && String(js.jobCardNo) !== "0") ? js.jobCardNo : "-";
    const jobSheetActivity = this._getJobSheetActivityTime(js);
    const resolvedProduct = (order.product && order.product.productName)
      ? order.product
      : (detail.productName ? { ...order.product, productName: detail.productName } : order.product);
    const resolvedPaperType =
      (order.paperType && (order.paperType.name || order.paperType.paperTypeName))
        ? order.paperType
        : (js.paperType && (js.paperType.name || js.paperType.paperTypeName))
        ? js.paperType
        : (detail.paper ? { name: detail.paper } : (order.paperType || js.paperType));
    const rowExtras = {
      paperType: resolvedPaperType,
      gsm: detail.gsm || order.gsm,
      product: resolvedProduct,
      productName: resolvedProduct?.productName || detail.productName || order.productName || "",
      category: js.category?.name ? { ...order.category, name: js.category.name } : order.category,
      jobSheetCreatedAt: js?.createdAt || null,
      jobSheetDate: js?.date || js?.createdAt || null,
      jobType: detail?.jobType || detail?.artWork || js?.jobType || "",
      artWork: detail?.artWork || "",
      openingPendingQty: detail?.openingPendingQty ?? null,
    };

    const jobSheetId = js?._id ? String(js._id) : null;

    if (batches.length > 0) {
      const totalBatchProd = batches.reduce((sum, b) => sum + Math.max(Number(b.completedProductionQty) || 0, Number(b.productionQty) || 0), 0);
      const detailOrderQty = Number(detail.orderQuantity || 0);

      batches.forEach((batch, idx) => {
        const isManuallyClosed = Boolean(batch.pendingQtyManuallyClosed) || Boolean(detail.pendingQtyManuallyClosed);
        const bId = batch.batchId || batch._id;
        const bName = String(batch.batchName || batch.batchNumber || '').trim().toLowerCase();
        const bOpeningPending = batch.openingPendingQty ?? detail.openingPendingQty ?? null;

        if (processedJobSheetBatches) {
          const dSob = String(detail?.sobNo || order?.sobNo || '').trim().toLowerCase();
          const dAW = String(detail?.artWorkNo || aw?.artWorkNo || '').trim().toLowerCase();
          const batchUniqueKey = `${String(js?._id || '')}_${dSob}_${dAW}_${String(detail?._id || '')}_${bName || String(bId || '') || idx}`;
          if (processedJobSheetBatches.has(batchUniqueKey)) return;
          processedJobSheetBatches.add(batchUniqueKey);
        }

        let fallbackOrderQty = 0;
        if (Array.isArray(order?.batches) && order.batches.length > 0) {
          const matchOrderBatch = order.batches.find(ob => {
            const obId = ob.batchId || ob._id;
            const obName = String(ob.batchName || ob.batchNumber || '').trim().toLowerCase();
            return (bId && obId && String(obId) === String(bId)) || (bName && obName && bName !== '-' && obName === bName);
          });
          if (matchOrderBatch) {
            fallbackOrderQty = Number(matchOrderBatch.qty || matchOrderBatch.orderQty || matchOrderBatch.orderQuantity || 0);
          }
        }
        if (!fallbackOrderQty && Array.isArray(aw?.batches) && aw.batches.length > 0) {
          const matchAwBatch = aw.batches.find(ab => {
            const abId = ab.batchId || ab._id;
            const abName = String(ab.batchName || ab.batchNumber || '').trim().toLowerCase();
            return (bId && abId && String(abId) === String(bId)) || (bName && abName && bName !== '-' && abName === bName);
          });
          if (matchAwBatch) {
            fallbackOrderQty = Number(matchAwBatch.orderQty || matchAwBatch.qty || matchAwBatch.orderQuantity || 0);
          }
        }
        if (!fallbackOrderQty && detailOrderQty > 0) {
          if (batches.length === 1) {
            fallbackOrderQty = detailOrderQty;
          } else if (totalBatchProd === detailOrderQty) {
            fallbackOrderQty = Math.max(Number(batch.completedProductionQty) || 0, Number(batch.productionQty) || 0);
          }
        }

        const { opening, produced, pending } = this._computePendingQtyRowValues(batch, {
          isBatch: true,
          isManuallyClosed,
          fallbackOrderQty,
        });
        reportData.push(this._mapPendingQtyReportRow(order, {
          aw,
          jobCardNo,
          batchNumber: batch.batchName || "-",
          totalQuantity: opening,
          orderQty: opening,
          orderQuantity: opening,
          producedQuantity: produced,
          pendingQuantity: pending,
          lastActivityAt: jobSheetActivity,
          jobSheetId,
          reportDate: order.date || order.createdAt || js.createdAt,
          batchName: batch.batchName || "-",
          batchIndex: idx,
          batchId: batch.batchId || batch._id || null,
          canClosePendingQty: true,
          pendingQtyManuallyClosed: isManuallyClosed,
          pendingQtyManuallyClosedReason: batch.pendingQtyManuallyClosedReason || detail.pendingQtyManuallyClosedReason || "",
          setToZeroReason: batch.setToZeroReason || detail.setToZeroReason || null,
          setToZeroReasonUser: batch.setToZeroReasonUser || detail.setToZeroReasonUser || null,
          setToZeroReasonText: batch.setToZeroReasonText || detail.setToZeroReasonText || null,
          setToZeroDisplayReason: batch.setToZeroDisplayReason || detail.setToZeroDisplayReason || batch.pendingQtyManuallyClosedReason || detail.pendingQtyManuallyClosedReason || "",
          setToZeroAt: batch.setToZeroAt || detail.setToZeroAt || null,
          setToZeroBy: batch.setToZeroBy || detail.setToZeroBy || null,
          setToZeroPreviousPendingQty: batch.setToZeroPreviousPendingQty ?? detail.setToZeroPreviousPendingQty ?? null,
          openingPendingQty: bOpeningPending,
          ...rowExtras,
        }));
      });
      return;
    }

    if (processedJobSheetBatches) {
      const dSob = String(detail?.sobNo || order?.sobNo || '').trim().toLowerCase();
      const dAW = String(detail?.artWorkNo || aw?.artWorkNo || '').trim().toLowerCase();
      const detailUniqueKey = `${String(js?._id || '')}_${dSob}_${dAW}_${String(detail?._id || '')}`;
      if (processedJobSheetBatches.has(detailUniqueKey)) return;
      processedJobSheetBatches.add(detailUniqueKey);
    }

    const { opening, produced, pending } = this._computePendingQtyRowValues(detail, {
      isBatch: false,
    });
    reportData.push(this._mapPendingQtyReportRow(order, {
      aw,
      jobCardNo,
      batchNumber: "-",
      totalQuantity: opening,
      producedQuantity: produced,
      pendingQuantity: pending,
      lastActivityAt: jobSheetActivity,
      jobSheetId,
      reportDate: order.date || order.createdAt || js.createdAt,
      batchName: "-",
      canClosePendingQty: true,
      pendingQtyManuallyClosed: Boolean(detail.pendingQtyManuallyClosed),
      pendingQtyManuallyClosedReason: detail.pendingQtyManuallyClosedReason || "",
      setToZeroReason: detail.setToZeroReason || null,
      setToZeroReasonUser: detail.setToZeroReasonUser || null,
      setToZeroReasonText: detail.setToZeroReasonText || null,
      setToZeroDisplayReason: detail.setToZeroDisplayReason || detail.pendingQtyManuallyClosedReason || "",
      setToZeroAt: detail.setToZeroAt || null,
      setToZeroBy: detail.setToZeroBy || null,
      setToZeroPreviousPendingQty: detail.setToZeroPreviousPendingQty ?? null,
      ...rowExtras,
    }));
  }

  _parsePendingQtyFilterOptions(query = {}) {
    const categoryIds = query.categoryIds
      ? String(query.categoryIds).split(",").map((id) => id.trim()).filter(Boolean)
      : query.categoryId
        ? [String(query.categoryId).trim()]
        : [];
    const paperTypeIds = query.paperTypeIds
      ? String(query.paperTypeIds).split(",").map((id) => id.trim()).filter(Boolean)
      : query.paperTypeId
        ? [String(query.paperTypeId).trim()]
        : [];
    return {
      categoryIds,
      paperTypeIds,
      categoryName: query.categoryName ? String(query.categoryName).trim() : "",
      paperTypeName: query.paperTypeName ? String(query.paperTypeName).trim() : "",
    };
  }

  _applyCategoryPaperToMongoFilter(mongoFilter, filterOptions = {}) {
    const { categoryIds = [], paperTypeIds = [] } = filterOptions;
    if (!categoryIds.length && !paperTypeIds.length) return mongoFilter;

    const and = Array.isArray(mongoFilter.$and) ? [...mongoFilter.$and] : [];
    if (categoryIds.length) and.push({ category: { $in: categoryIds } });
    if (paperTypeIds.length) and.push({ paperType: { $in: paperTypeIds } });
    mongoFilter.$and = and;
    return mongoFilter;
  }

  _rowMatchesCategoryFilter(row, filterOptions = {}) {
    const { categoryIds = [], categoryName = "" } = filterOptions;
    if (!categoryIds.length && !categoryName) return true;

    const rowCatId = String(row.category?._id || row.category || "").trim();
    if (categoryIds.length && categoryIds.includes(rowCatId)) return true;

    if (categoryName) {
      const target = categoryName.toLowerCase();
      const rowName = String(row.category?.name || "").toLowerCase();
      if (rowName === target) return true;
      if (rowName.split(",").some((part) => part.trim() === target)) return true;
    }

    return false;
  }

  _rowMatchesPaperTypeFilter(row, filterOptions = {}) {
    const { paperTypeIds = [], paperTypeName = "" } = filterOptions;
    if (!paperTypeIds.length && !paperTypeName) return true;

    const rowPaperId = String(row.paperType?._id || row.paperType || "").trim();
    if (paperTypeIds.length && paperTypeIds.includes(rowPaperId)) return true;

    const paperValues = [
      row.paperType?.name,
      row.paperType?.paperTypeName,
      typeof row.paperType === "string" ? row.paperType : null,
      row.paper?.name,
    ]
      .filter(Boolean)
      .map((v) => String(v).toLowerCase().trim());

    if (paperTypeName) {
      const target = paperTypeName.toLowerCase();
      if (paperValues.some((v) => v === target || v.includes(target))) return true;
    }

    return false;
  }

  _filterPendingQtyGroupedRows(rows, filterOptions = {}) {
    const hasCategory =
      filterOptions.categoryIds?.length > 0 || !!filterOptions.categoryName;
    const hasPaper =
      filterOptions.paperTypeIds?.length > 0 || !!filterOptions.paperTypeName;
    if (!hasCategory && !hasPaper) return rows;

    return rows.filter(
      (row) =>
        this._rowMatchesCategoryFilter(row, filterOptions) &&
        this._rowMatchesPaperTypeFilter(row, filterOptions)
    );
  }

  _getPendingQtyResolutionKey(row = {}) {
    const sobNo = String(row.sobNo || "").trim().toLowerCase();
    const artworkNo = String(
      row.artworkInfo?.artWorkNumber ||
      row.artWorkNumber ||
      row.artWorkNo ||
      ""
    ).trim().toLowerCase();
    const productName = String(row.product?.productName || row.productName || "").trim().toLowerCase();
    const jobCardNo = String(row.jobCardNo || "-").trim().toLowerCase();
    const rawBatchName = String(row.batchName || row.batchNumber || "").trim().toLowerCase();
    const batchIndexValue = row.batchIndex;
    const hasStableBatchIndex = batchIndexValue !== null && batchIndexValue !== undefined && batchIndexValue !== "";

    // Scenario 1: named batch (e.g. "B-03") -> name IS the identity,
    // regardless of batchId (batchId differs per job-sheet copy).
    // Scenario 2: unnamed/manual batch -> fall back to batchId/index/qty.
    const batchKey = (rawBatchName && rawBatchName !== "-")
      ? `name_${rawBatchName}`
      : (row.batchId
        ? `id_${String(row.batchId)}`
        : (hasStableBatchIndex
          ? `idx_${String(batchIndexValue)}`
          : `no_batch`));

    return [sobNo, artworkNo, productName, jobCardNo, batchKey].join("::");
  }

  _compareJobSheetChronology(a, b) {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;

    // 1. "New Job" should always come before "Repeat Job"
    const aType = String(a.jobType || a.artWork || "").trim().toLowerCase();
    const bType = String(b.jobType || b.artWork || "").trim().toLowerCase();
    const aIsNew = aType.includes("new");
    const bIsNew = bType.includes("new");
    const aIsRepeat = aType.includes("repeat");
    const bIsRepeat = bType.includes("repeat");

    if (aIsNew && !bIsNew) return -1;
    if (!aIsNew && bIsNew) return 1;
    if (aIsRepeat && !bIsRepeat) return 1;
    if (!aIsRepeat && bIsRepeat) return -1;

    // 2. Initial job (without openingPendingQty) comes before pending fulfillment job (with openingPendingQty)
    const aOpening = Number(a.openingPendingQty || 0);
    const bOpening = Number(b.openingPendingQty || 0);
    if (aOpening === 0 && bOpening > 0) return -1;
    if (aOpening > 0 && bOpening === 0) return 1;
    if (aOpening > 0 && bOpening > 0 && aOpening !== bOpening) {
      return bOpening - aOpening; // higher opening pending was created earlier in the pending cycle
    }

    // 3. Job Sheet creation timestamp (oldest first)
    const timeA = this._toMillis(a.jobSheetCreatedAt || a.jobSheetDate || a.lastActivityAt || a.createdAt || a.reportDate);
    const timeB = this._toMillis(b.jobSheetCreatedAt || b.jobSheetDate || b.lastActivityAt || b.createdAt || b.reportDate);
    if (timeA !== timeB) return timeA - timeB;

    // 4. If timestamps match, try numeric comparison of job card numbers
    const numA = parseInt(String(a.jobCardNo || "").replace(/\D/g, ""), 10);
    const numB = parseInt(String(b.jobCardNo || "").replace(/\D/g, ""), 10);
    if (!isNaN(numA) && !isNaN(numB) && numA !== numB) {
      return numA - numB;
    }

    return String(a.jobCardNo || "").localeCompare(String(b.jobCardNo || ""));
  }

  _removeRowsResolvedByLaterZero(rows = []) {
    if (!Array.isArray(rows) || rows.length === 0) return [];

    const groups = new Map();

    rows.forEach((row) => {
      const sobNo = String(row.sobNo || "").trim().toLowerCase();
      const artworkNo = String(
        row.artworkInfo?.artWorkNumber ||
        row.artWorkNumber ||
        row.artWorkNo ||
        ""
      ).trim().toLowerCase();
      const productName = String(row.productName || row.product?.productName || "").trim().toLowerCase();

      const rawBatchName = String(row.batchName || row.batchNumber || "").trim().toLowerCase();
      const bKey = (rawBatchName && rawBatchName !== "-")
        ? `name_${rawBatchName}`
        : (row.batchIndex !== null && row.batchIndex !== undefined && row.batchIndex !== ""
          ? `idx_${String(row.batchIndex)}`
          : `no_batch`);
      
      const groupKey = [sobNo, artworkNo, productName, bKey].join("::");

      if (!groups.has(groupKey)) {
        groups.set(groupKey, []);
      }
      groups.get(groupKey).push(row);
    });

    const finalRows = [];

    groups.forEach((groupRows) => {
      const sorted = groupRows.map(row => ({
        row,
        time: this._toMillis(row.jobSheetCreatedAt || row.jobSheetDate || row.lastActivityAt || row.createdAt || row.reportDate || row.updatedAt) || 0,
        jobCardNo: String(row.jobCardNo || "")
      })).sort((a, b) => this._compareJobSheetChronology(a.row, b.row));

      let maxResolutionTime = -1;
      let hasManualClose = false;
      let manualCloseInfo = null;

      sorted.forEach((item) => {
        const pendingValue = Number(item.row.pendingQuantity || 0);
        const isResolved =
          pendingValue <= 0 || // Option 2: Exceed (<0) or exactly 0 resolves all past entries
          item.row.pendingQtyManuallyClosed === true;

        if (item.row.pendingQtyManuallyClosed) {
          hasManualClose = true;
          manualCloseInfo = item.row;
        }

        if (isResolved && item.time > maxResolutionTime) {
          maxResolutionTime = item.time;
        }
      });

      sorted.forEach((item, idx) => {
        // If this batch/order group was manually closed (e.g. latest entry set to 0),
        // resolve and close all previous entries in the group as well.
        if (hasManualClose && manualCloseInfo) {
          if (!item.row.pendingQtyManuallyClosed) {
            item.row.pendingQtyManuallyClosed = true;
            item.row.pendingQtyManuallyClosedReason = manualCloseInfo.pendingQtyManuallyClosedReason || manualCloseInfo.setToZeroDisplayReason || "Order manually closed";
            item.row.setToZeroReason = manualCloseInfo.setToZeroReason;
            item.row.setToZeroReasonUser = manualCloseInfo.setToZeroReasonUser;
            item.row.setToZeroReasonText = manualCloseInfo.setToZeroReasonText;
            item.row.setToZeroDisplayReason = manualCloseInfo.setToZeroDisplayReason;
            item.row.setToZeroAt = manualCloseInfo.setToZeroAt;
            item.row.setToZeroBy = manualCloseInfo.setToZeroBy;
            item.row.setToZeroPreviousPendingQty = item.row.pendingQuantity;
          }
          item.row.pendingQuantity = 0;
        }

        // Only the latest entry for this batch should show the "Set to 0" button
        const isLatest = (idx === sorted.length - 1);
        if (!isLatest) {
          item.row.canClosePendingQty = false;
        }

        finalRows.push(item.row);
      });
    });

    return finalRows;
  }

  _groupPendingQtyReportByProduct(rows, showClosedHistory = false) {
    if (!Array.isArray(rows) || rows.length === 0) return [];

    const rowsForView = this._removeRowsResolvedByLaterZero(rows);

    // Filter out manually closed rows immediately
    const openRows = rowsForView.filter(row => {
      // 1. Check history vs active view
      if (showClosedHistory) {
        if (!row.pendingQtyManuallyClosed) {
          return false;
        }
      } else {
        if (row.pendingQtyManuallyClosed) {
          return false;
        }
      }
      return true;
    });

    if (openRows.length === 0) return [];

    const resolvedBatches = openRows;

    // 2. Group by Order
    const orderGroups = new Map();
    resolvedBatches.forEach(row => {
      const pName = String(row.productName || row.product?.productName || 'unknown').trim().toLowerCase();
      const pPo = String(row.poNo || 'unknown').trim().toLowerCase();
      const pSob = String(row.sobNo || 'unknown').trim().toLowerCase();
      const orderKey = `${pName}_${pPo}_${pSob}`;

      if (!orderGroups.has(orderKey)) {
        orderGroups.set(orderKey, []);
      }
      orderGroups.get(orderKey).push(row);
    });

    const finalRows = [];
    orderGroups.forEach((batches) => {
      if (batches.length === 1) {
        const row = batches[0];
        const pendingQty = Number(row.pendingQuantity || 0);
        if (showClosedHistory || pendingQty !== 0) {
          finalRows.push({ ...row, isOrderGrouped: false });
        }
      } else {
        // Sort batches in chronological order (oldest first)
        batches.sort((a, b) => this._compareJobSheetChronology(a, b));

        const first = batches[0];

        let totalOldPendingQuantity = 0;
        let hasAnyOldPending = false;

        let masterOrderTotal = 0;
        batches.forEach((b) => {
          const q = Number(
            b.sobTotalQuantity ||
            b.artworkInfo?.totalQuantity ||
            b.artworkInfo?.orderQuantity ||
            b.orderTotal ||
            b.orderQuantity ||
            b.orderQty ||
            b.totalQuantity ||
            0
          );
          if (q > masterOrderTotal) masterOrderTotal = q;
        });

        // Group sub-batches by batch name (e.g. "Batch-01", "Batch-02", or "-" for single batch/no batch)
        const subBatchGroups = new Map();
        batches.forEach((b) => {
          const bName = String(b.batchName || b.batchNumber || "-").trim().toLowerCase();
          if (!subBatchGroups.has(bName)) {
            subBatchGroups.set(bName, []);
          }
          subBatchGroups.get(bName).push(b);
        });

        let displayTotalQty = 0;
        let displayProdQty = 0;
        const visibleChildBatches = [];

        subBatchGroups.forEach((subBatches) => {
          subBatches.sort((a, b) => this._compareJobSheetChronology(a, b));
          const firstInSub = subBatches[0];
          let subInitialQty = Number(
            firstInSub.orderQty ||
            firstInSub.orderQuantity ||
            firstInSub.totalQuantity ||
            (subBatchGroups.size === 1 ? masterOrderTotal : 0) ||
            0
          );
          if (subBatchGroups.size === 1 && masterOrderTotal > 0 && subInitialQty === 0) {
            subInitialQty = masterOrderTotal;
          }
          displayTotalQty += subInitialQty;

          let currentBalance = subInitialQty;
          subBatches.forEach((b, bIdx) => {
            const startingBalance = currentBalance;
            b.totalQuantity = Math.max(0, startingBalance);
            const prod = Number(b.producedQuantity || 0);
            displayProdQty += prod;

            const naturalPending = startingBalance - prod;
            currentBalance = naturalPending;

            if (b.pendingQtyManuallyClosed) {
              b.pendingQuantity = 0;
              b.setToZeroPreviousPendingQty = naturalPending;
              hasAnyOldPending = true;
            } else {
              b.pendingQuantity = naturalPending;
              if (b.setToZeroPreviousPendingQty != null) {
                hasAnyOldPending = true;
              }
            }

            // Only the very last/latest job card entry in this batch group can show "Set to 0"
            const isLatestInBatch = (bIdx === subBatches.length - 1);
            if (!isLatestInBatch) {
              b.canClosePendingQty = false;
            }
          });

          // Evaluate this batch group independently
          const lastEntry = subBatches[subBatches.length - 1];
          const isBatchCompleted = currentBalance === 0 || Boolean(lastEntry?.pendingQtyManuallyClosed);

          if (showClosedHistory) {
            subBatches.forEach((b) => {
              if (b.pendingQtyManuallyClosed) {
                visibleChildBatches.push(b);
              }
            });
          } else {
            // Active pending view (Option A):
            // If the batch's Pending Qty reaches exactly 0 (or is manually closed), that batch should no longer appear in the Pending Qty Report.
            // Neither old/previous Job Sheet entries nor the completed 0 entry should be shown for this completed batch.
            // If the batch is still pending (> 0) OR exceeded (< 0), keep the active entries in the report.
            if (!isBatchCompleted && currentBalance !== 0) {
              subBatches.forEach((b) => {
                if (Number(b.pendingQuantity || 0) !== 0) {
                  visibleChildBatches.push(b);
                }
              });
            }
          }
        });

        // Ensure visible child batches maintain chronological order
        visibleChildBatches.sort((a, b) => this._compareJobSheetChronology(a, b));

        if (displayTotalQty === 0) {
          displayTotalQty = masterOrderTotal > 0 ? masterOrderTotal : Number(first.totalQuantity || 0);
        }

        const naturalOrderPending = displayTotalQty - displayProdQty;
        const isOrderFullyClosed = showClosedHistory || (visibleChildBatches.length > 0 && visibleChildBatches.every(b => b.pendingQtyManuallyClosed));
        const pendingQuantity = isOrderFullyClosed ? 0 : naturalOrderPending;

        // Rule: Filter out all records having Pending Qty = 0.
        // Parent rows with Pending Qty 0 should not be displayed (unless in closed history view).
        if (!showClosedHistory && Number(pendingQuantity || 0) === 0) {
          return;
        }

        // Rule: Child/job-card rows with Pending Qty 0 should also not be displayed.
        if (!showClosedHistory && visibleChildBatches.length === 0) {
          return;
        }

        let maxActivityAt = 0;
        batches.forEach((b) => {
          const t = this._toMillis(b.lastActivityAt);
          if (t > maxActivityAt) maxActivityAt = t;
        });

        const latestClosedReason = visibleChildBatches.find(b => b.setToZeroDisplayReason || b.pendingQtyManuallyClosedReason)?.setToZeroDisplayReason
          || visibleChildBatches.find(b => b.setToZeroDisplayReason || b.pendingQtyManuallyClosedReason)?.pendingQtyManuallyClosedReason
          || first.setToZeroDisplayReason
          || first.pendingQtyManuallyClosedReason
          || "-";

        finalRows.push({
          ...first,
          _id: `group_${first.productName || first.product?.productName}_${first.poNo}_${first.sobNo}`,
          isOrderGrouped: true,
          batchName: "-",
          batchNumber: "-",
          jobCardNo: "-",
          totalQuantity: displayTotalQty,
          producedQuantity: displayProdQty,
          pendingQuantity: pendingQuantity,
          pendingQtyTotal: pendingQuantity > 0 ? pendingQuantity : 0,
          exceedQtyTotal: pendingQuantity < 0 ? Math.abs(pendingQuantity) : 0,
          lastActivityAt: maxActivityAt > 0 ? new Date(maxActivityAt).toISOString() : first.lastActivityAt,
          updatedAt: maxActivityAt > 0 ? new Date(maxActivityAt).toISOString() : first.updatedAt,
          setToZeroDisplayReason: latestClosedReason,
          pendingQtyManuallyClosedReason: latestClosedReason,
          setToZeroPreviousPendingQty: isOrderFullyClosed ? naturalOrderPending : (hasAnyOldPending ? totalOldPendingQuantity : null),
          batches: visibleChildBatches
        });
      }
    });

    // Rule: Whole product must be completely removed if Pending Qty is 0 (not in showClosedHistory)
    let filteredFinalRows = finalRows;
    if (!showClosedHistory) {
      filteredFinalRows = filteredFinalRows.filter((r) => {
        const pQty = Number(r.pendingQuantity || 0);
        if (r.isOrderGrouped) {
          const pTotal = Number(r.pendingQtyTotal || 0);
          const eTotal = Number(r.exceedQtyTotal || 0);
          return (pTotal > 0 || eTotal > 0) && pQty !== 0 && Array.isArray(r.batches) && r.batches.length > 0;
        }
        return pQty !== 0;
      });
    }

    return filteredFinalRows
      .sort((a, b) => {
        const byRecent = this._toMillis(b.lastActivityAt) - this._toMillis(a.lastActivityAt);
        if (byRecent !== 0) return byRecent;
        return String(a.productName || "").localeCompare(String(b.productName || ""));
      });
  }

  _pushPendingQtyRowsWithoutJobSheet(reportData, order, aw, masterTotal, excludeBatchKeys = new Set()) {
    const isTargetOrder = String(order?.sobNo || '').trim().toLowerCase() === 'sob-298';
    if (isTargetOrder) {
      console.log('=== _pushPendingQtyRowsWithoutJobSheet (SOB-298) ===');
      console.log('order.sobNo:', order.sobNo);
      console.log('aw.artWorkNo:', aw?.artWorkNo);
      console.log('order.batches:', order?.batches);
      console.log('aw.batches:', aw?.batches);
      console.log('excludeBatchKeys:', Array.from(excludeBatchKeys));
      console.log('masterTotal:', masterTotal);
    }
    const orderActivity = this._getOrderActivityTime(order);
    const batches = Array.isArray(order?.batches) && order.batches.length > 0
      ? order.batches
      : (Array.isArray(aw?.batches) ? aw.batches : []);
    if (isTargetOrder) {
      console.log('using batches:', batches);
    }
    if (batches.length > 0) {
      batches.forEach((batch, index) => {
        const batchKey = this._getBatchKey(batch, index);
        const bId = batch.batchId || batch._id;
        const bName = String(batch.batchName || batch.batchNumber || '').trim().toLowerCase();
        const isExcluded =
          excludeBatchKeys.has(String(index)) ||
          excludeBatchKeys.has(`idx_${index}`) ||
          (bId && excludeBatchKeys.has(String(bId))) ||
          (bName && bName !== '-' && (excludeBatchKeys.has(bName) || excludeBatchKeys.has(`name_${bName}`))) ||
          excludeBatchKeys.has(batchKey);

        if (isTargetOrder) {
          console.log(`batch[${index}]:`, batch, 'batchKey:', batchKey, 'bId:', bId, 'isExcluded:', isExcluded);
        }
        if (isExcluded) return;

        const qty = Number(batch.qty || batch.orderQty || batch.orderQuantity || 0);
        const rowQty = qty > 0 ? qty : (batches.length === 1 ? masterTotal : 0);
        if (isTargetOrder) {
          console.log(`adding row for batch[${index}]: qty=${qty}, rowQty=${rowQty}`);
        }
        if (rowQty <= 0) return;
        const newRow = this._mapPendingQtyReportRow(order, {
          aw,
          batchNumber: batch.batchName || "-",
          batchName: batch.batchName || "-",
          batchIndex: index,
          batchId: batch.batchId || batch._id || null,
          totalQuantity: rowQty,
          producedQuantity: 0,
          pendingQuantity: rowQty,
          lastActivityAt: orderActivity,
          reportDate: order.date || order.createdAt,
        });
        if (isTargetOrder) {
          console.log(`Added new row for batch[${index}]:`, newRow);
        }
        reportData.push(newRow);
      });
      if (isTargetOrder) {
        console.log('reportData now has', reportData.length, 'entries');
      }
      return;
    }

    reportData.push(this._mapPendingQtyReportRow(order, {
      aw,
      artWorkNo: aw?.artWorkNo || "",
      totalQuantity: masterTotal,
      producedQuantity: 0,
      pendingQuantity: masterTotal,
      lastActivityAt: orderActivity,
      reportDate: order.date || order.createdAt,
    }));
  }

  /**
   * Pending Quantity Report - Paginated JSON for listing
   * Creates SEPARATE rows for each job sheet that matches an artwork
   */
  async _fetchAndBuildPendingQtyRawData(query = {}) {
    if (!this._pendingCacheMap) {
      this._pendingCacheMap = new Map();
    }
    const cacheKey = JSON.stringify({
      filter: query.filter,
      fromDate: query.fromDate,
      toDate: query.toDate,
      categoryIds: query.categoryIds,
      paperTypeIds: query.paperTypeIds,
      showClosedHistory: query.showClosedHistory
    });
    const now = Date.now();
    const PENDING_TTL_MS = 300 * 1000;
    const cached = this._pendingCacheMap.get(cacheKey);

    // 1. If fresh cache exists, return immediately (<1ms)
    if (cached && !query.forceFresh && (now - cached.timestamp < PENDING_TTL_MS) && !cached.isStale) {
      return cached.data;
    }

    // 2. Stale-While-Revalidate: If stale cache exists, return immediately so user waits 0ms,
    // while triggering an async non-blocking background refresh.
    if (cached && cached.isStale && !query.forceFresh) {
      if (!this._pendingRebuildInFlight) {
        this._pendingRebuildInFlight = true;
        setImmediate(() => {
          this._fetchAndBuildPendingQtyRawData({ ...query, forceFresh: true })
            .catch(err => console.error("SWR Background refresh error:", err))
            .finally(() => { this._pendingRebuildInFlight = false; });
        });
      }
      return cached.data;
    }

    // 3. Deduplication: If a fetch is already in-flight, await the same promise instead of double-querying Atlas
    if (this._pendingInFlightPromise && !query.forceFresh) {
      return await this._pendingInFlightPromise;
    }

    const runParallelFetch = async () => {
      const fetchStartTime = performance.now();

      let { filter, fromDate, toDate } = query;
      fromDate = Array.isArray(fromDate) ? fromDate[0] : fromDate;
      toDate = Array.isArray(toDate) ? toDate[0] : toDate;
      const categoryPaperFilters = this._parsePendingQtyFilterOptions(query);

      let mongoFilter = { status: { $ne: 2 } };

      if (filter) {
        try {
          const parsedFilter = typeof filter === "string" ? JSON.parse(decodeURIComponent(filter)) : filter;
          if (parsedFilter.$and && Array.isArray(parsedFilter.$and)) {
            const validAnd = parsedFilter.$and.filter(f => Object.keys(f).length > 0);
            if (validAnd.length > 0) mongoFilter.$and = validAnd;
          } else if (parsedFilter && typeof parsedFilter === "object" && Object.keys(parsedFilter).length > 0) {
            mongoFilter = { ...mongoFilter, ...parsedFilter };
          }
        } catch (e) {
          console.error("Filter parse error:", e.message);
        }
      }

      this._applyCategoryPaperToMongoFilter(mongoFilter, categoryPaperFilters);

      const parallelStart = performance.now();
      const [
        { clientMap, productMap, categoryMap, paperTypeMap },
        orders,
        allJobSheets,
        allArtworks
      ] = await Promise.all([
        this._getMasterDataMaps(),
        SalesOrderBooking.find(mongoFilter)
          .select("sobNo orderNo date poNo client product category paperType gsm totalQuantity batches status createdAt updatedAt")
          .sort({ updatedAt: -1 })
          .lean(),
        JobSheetPreparation.find({ status: { $ne: 2 } })
          .select("jobCardNo date category paperType status createdAt updatedAt artWorkDetails._id artWorkDetails.artWorkId artWorkDetails.productId artWorkDetails.sobNo artWorkDetails.artWorkNo artWorkDetails.productName artWorkDetails.clientName artWorkDetails.paper artWorkDetails.gsm artWorkDetails.jobType artWorkDetails.artWork artWorkDetails.openingPendingQty artWorkDetails.orderQuantity artWorkDetails.productionQty artWorkDetails.completedProductionQty artWorkDetails.pendingQty artWorkDetails.pendingQtyManuallyClosed artWorkDetails.pendingQtyManuallyClosedReason artWorkDetails.setToZeroReason artWorkDetails.setToZeroDisplayReason artWorkDetails.setToZeroPreviousPendingQty artWorkDetails.artWorkBatches")
          .lean(),
        ArtWork.find({ status: { $ne: 2 } })
          .select("salesOrderBookingId sobNo artWorkNo artWorkNumber totalQuantity product batches createdAt updatedAt")
          .lean()
      ]);

      if (!orders || orders.length === 0) {
        const res = { reportData: [], categoryPaperFilters };
        this._pendingCache = res;
        this._pendingCacheKey = cacheKey;
        this._pendingCacheTime = Date.now();
        return res;
      }

      const step3Start = performance.now();
      orders.forEach(o => {
        if (o.client) o.client = clientMap.get(String(o.client?._id || o.client)) || o.client;
        if (o.product) o.product = productMap.get(String(o.product?._id || o.product)) || o.product;
        if (o.category) o.category = categoryMap.get(String(o.category?._id || o.category)) || o.category;
        if (o.paperType) o.paperType = paperTypeMap.get(String(o.paperType?._id || o.paperType)) || o.paperType;
      });

      allArtworks.forEach(aw => {
        if (aw.product) aw.product = productMap.get(String(aw.product?._id || aw.product)) || aw.product;
      });

    allJobSheets.forEach(js => {
      if (js.paperType) js.paperType = paperTypeMap.get(String(js.paperType?._id || js.paperType)) || js.paperType;
      if (js.category) js.category = categoryMap.get(String(js.category?._id || js.category)) || js.category;
    });
    const sobIdMap = new Map(orders.map(o => [String(o._id), o]));
    allArtworks.forEach(aw => {
      if (aw.salesOrderBookingId) {
        const sobId = String(aw.salesOrderBookingId?._id || aw.salesOrderBookingId);
        const sobDoc = sobIdMap.get(sobId);
        if (sobDoc) {
          aw.salesOrderBookingId = {
            _id: sobDoc._id,
            artWorkNumber: sobDoc.artWorkNumber,
            sobNo: sobDoc.sobNo,
          };
        }
      }
    });

    // 1. Index JobSheets into O(1) Map lookups
    const jobSheetsBySob = new Map();
    const jobSheetsByAwNo = new Map();
    allJobSheets.forEach(js => {
      (js.artWorkDetails || []).forEach(d => {
        const dSob = String(d.sobNo || "").trim().toLowerCase();
        if (dSob && dSob !== "-") {
          if (!jobSheetsBySob.has(dSob)) jobSheetsBySob.set(dSob, []);
          jobSheetsBySob.get(dSob).push({ js, detail: d });
        }
        const dAW = String(d.artWorkNo || "").trim().toLowerCase();
        if (dAW) {
          if (!jobSheetsByAwNo.has(dAW)) jobSheetsByAwNo.set(dAW, []);
          jobSheetsByAwNo.get(dAW).push({ js, detail: d });
        }
      });
    });

    // 2. Index ArtWorks into O(1) Map lookups
    const artworkGroupById = new Map();
    const artworkGroupBySobNo = new Map();
    allArtworks.forEach(aw => {
      if (aw.salesOrderBookingId) {
        const sobId = (aw.salesOrderBookingId._id || aw.salesOrderBookingId).toString();
        if (!artworkGroupById.has(sobId)) artworkGroupById.set(sobId, []);
        artworkGroupById.get(sobId).push(aw);
      }
      if (aw.sobNo) {
        const sno = String(aw.sobNo).trim().toLowerCase();
        if (!artworkGroupBySobNo.has(sno)) artworkGroupBySobNo.set(sno, []);
        artworkGroupBySobNo.get(sno).push(aw);
      }
    });

    const self = this;
    const getArtworks = (order) => {
      const byId = artworkGroupById.get(order._id.toString());
      const rawList = (byId && byId.length > 0)
        ? byId
        : (artworkGroupBySobNo.get(String(order.sobNo || "").trim().toLowerCase()) || []);

      if (!Array.isArray(rawList) || rawList.length <= 1) return rawList || [];

      // Deduplicate artworks by normalized artwork number/id so multiple revisions don't loop repeatedly
      const uniqueAwMap = new Map();
      rawList.forEach(aw => {
        const key = String(aw.artWorkNo || aw.artWorkNumber || aw._id || '').trim().toLowerCase();
        if (!key) {
          uniqueAwMap.set(String(aw._id), aw);
        } else if (!uniqueAwMap.has(key)) {
          uniqueAwMap.set(key, aw);
        } else {
          const existing = uniqueAwMap.get(key);
          const timeExisting = self._toMillis(existing.updatedAt || existing.createdAt);
          const timeNew = self._toMillis(aw.updatedAt || aw.createdAt);
          if (timeNew > timeExisting) {
            uniqueAwMap.set(key, aw);
          }
        }
      });
      return Array.from(uniqueAwMap.values());
    };

    // 3. Process orders with O(1) Map lookups instead of N*M*K*L nested array scans
    const reportData = [];
    const processedJobSheetBatches = new Set();

    orders.forEach(o => {
      const normalizedSobNo = String(o.sobNo || "").trim().toLowerCase();
      const artworks = getArtworks(o);
      const orderClient = String(o.client?.clientName || "").trim().toLowerCase();

      const getMatchingJobSheetDetails = (aw) => {
        const awNo = String(aw?.artWorkNo || "").trim().toLowerCase();
        const awProductName = String(aw?.product?.productName || aw?.productName || "").trim().toLowerCase();

        const candidates = jobSheetsBySob.get(normalizedSobNo) || (awNo ? jobSheetsByAwNo.get(awNo) : []) || [];
        const matches = [];

        candidates.forEach(({ js, detail }) => {
          const dClient = String(detail.clientName || "").trim().toLowerCase();
          if (dClient && orderClient && dClient !== orderClient) return;

          const dSob = String(detail.sobNo || "").trim().toLowerCase();
          const dAW = String(detail.artWorkNo || "").trim().toLowerCase();
          const dProd = String(detail.productName || "").trim().toLowerCase();

          let sobMatches = (dSob === normalizedSobNo);
          if (!sobMatches && dSob === "-" && awNo && dAW === awNo) {
            if (!dClient || dClient === orderClient || artworks.length === 1) {
              sobMatches = true;
            }
          }
          if (!sobMatches) return;

          let isMatch = false;
          if (awNo && dAW && dAW === awNo) isMatch = true;
          else if (awProductName && dProd && awProductName === dProd) isMatch = true;
          else if (artworks.length <= 1 && (!dAW || dAW === "-")) isMatch = true;

          if (isMatch) matches.push({ js, detail, createdAt: js.createdAt });
        });

        return matches;
      };

      const processArtwork = (aw) => {
        const awNo = String(aw?.artWorkNo || "").trim().toLowerCase();
        const masterTotal = Number(aw?.totalQuantity || o.totalQuantity || 0);

        const artworkJSMatches = getMatchingJobSheetDetails(aw);

        if (artworkJSMatches.length > 0) {
          artworkJSMatches.sort((a, b) => {
            const timeA = self._getJobSheetActivityTime(a.js);
            const timeB = self._getJobSheetActivityTime(b.js);
            return timeB - timeA;
          });

          const jobSheetBatchKeys = new Set();
          const rowsBefore = reportData.length;

          artworkJSMatches.forEach((m) => {
            const jsBatches = Array.isArray(m.detail?.artWorkBatches) ? m.detail.artWorkBatches : [];
            if (jsBatches.length > 0) {
              jsBatches.forEach((b, batchIndex) => {
                const bId = b.batchId || b._id;
                const bName = String(b.batchName || b.batchNumber || '').trim().toLowerCase();
                if (bName && bName !== '-') {
                  jobSheetBatchKeys.add(bName);
                  jobSheetBatchKeys.add(`name_${bName}`);
                }
                if (bId) {
                  jobSheetBatchKeys.add(String(bId));
                }
                if (Array.isArray(aw?.batches)) {
                  const matchIdx = aw.batches.findIndex(ab => {
                    const abId = ab.batchId || ab._id;
                    const abName = String(ab.batchName || ab.batchNumber || '').trim().toLowerCase();
                    return (bId && abId && String(abId) === String(bId)) || (bName && abName && bName !== '-' && abName === bName);
                  });
                  if (matchIdx !== -1) {
                    jobSheetBatchKeys.add(`idx_${matchIdx}`);
                    jobSheetBatchKeys.add(String(matchIdx));
                  }
                }
                if (Array.isArray(o?.batches)) {
                  const matchIdx = o.batches.findIndex(ob => {
                    const obId = ob.batchId || ob._id;
                    const obName = String(ob.batchName || ob.batchNumber || '').trim().toLowerCase();
                    return (bId && obId && String(obId) === String(bId)) || (bName && obName && bName !== '-' && obName === bName);
                  });
                  if (matchIdx !== -1) {
                    jobSheetBatchKeys.add(`idx_${matchIdx}`);
                    jobSheetBatchKeys.add(String(matchIdx));
                  }
                }
                const key = self._getBatchKey(b, batchIndex);
                jobSheetBatchKeys.add(key);
              });
              self._pushPendingQtyRowsFromJobSheetDetail(reportData, o, aw, m, processedJobSheetBatches);
            } else {
              jobSheetBatchKeys.add("-");
              self._pushPendingQtyRowsFromJobSheetDetail(reportData, o, aw, m, processedJobSheetBatches);
            }
          });

          if (
            (Array.isArray(aw?.batches) && aw.batches.length > 0) ||
            (Array.isArray(o?.batches) && o.batches.length > 0)
          ) {
            self._pushPendingQtyRowsWithoutJobSheet(reportData, o, aw, masterTotal, jobSheetBatchKeys);
          } else if (reportData.length === rowsBefore && masterTotal > 0) {
            self._pushPendingQtyRowsWithoutJobSheet(reportData, o, aw, masterTotal);
          }
        } else {
          let globalProduced = 0;
          const candidates = jobSheetsBySob.get(normalizedSobNo) || [];
          candidates.forEach(({ detail }) => {
            const dAW = String(detail.artWorkNo || "").trim().toLowerCase();
            if (awNo && dAW === awNo) {
              globalProduced += self._sumProduction(detail);
            }
          });
          const globalPending = masterTotal - globalProduced;
          if (globalPending === 0 && masterTotal > 0) return;
          self._pushPendingQtyRowsWithoutJobSheet(reportData, o, aw, globalPending > 0 ? globalPending : masterTotal);
        }
      };

      if (artworks.length > 0) {
        artworks.forEach(aw => processArtwork(aw));
      } else {
        const orderTotal = Number(o.totalQuantity || 0);
        if (orderTotal > 0) {
          let foundMatch = false;
          const candidates = jobSheetsBySob.get(normalizedSobNo) || [];
          candidates.forEach(({ js, detail }) => {
            const rowsBefore = reportData.length;
            self._pushPendingQtyRowsFromJobSheetDetail(reportData, o, null, { js, detail }, processedJobSheetBatches);
            if (reportData.length > rowsBefore) foundMatch = true;
          });

          if (!foundMatch) {
            if (Array.isArray(o.batches) && o.batches.length > 0) {
              o.batches.forEach((batch) => {
                const qty = Number(batch.qty || batch.orderQty || batch.orderQuantity || 0);
                const rowQty = qty > 0 ? qty : (o.batches.length === 1 ? orderTotal : 0);
                if (rowQty <= 0) return;
                reportData.push(self._mapPendingQtyReportRow(o, {
                  batchNumber: batch.batchName || batch.batchNumber || "-",
                  batchName: batch.batchName || batch.batchNumber || "-",
                  totalQuantity: rowQty,
                  producedQuantity: 0,
                  pendingQuantity: rowQty,
                  reportDate: o.date || o.createdAt,
                }));
              });
            } else {
              reportData.push(self._mapPendingQtyReportRow(o, {
                totalQuantity: orderTotal,
                producedQuantity: 0,
                pendingQuantity: orderTotal,
                reportDate: o.date || o.createdAt,
              }));
            }
          }
        }
      }
    });

      const step3Duration = performance.now() - step3Start;
      const totalFetchDuration = performance.now() - fetchStartTime;
      console.log(`  [Step 3] Map Indexing & Orders Processing Loop: ${step3Duration.toFixed(2)} ms (Generated ${reportData.length} raw reportData rows)`);
      console.log(`  [Summary _fetchAndBuildPendingQtyRawData]: Total ${totalFetchDuration.toFixed(2)} ms (${(totalFetchDuration / 1000).toFixed(2)} s)`);

      const groupedData = this._groupPendingQtyReportByProduct(reportData, false);
      const res = { reportData, categoryPaperFilters, groupedData };
      if (!this._pendingCacheMap) {
        this._pendingCacheMap = new Map();
      }
      this._pendingCacheMap.set(cacheKey, {
        data: res,
        timestamp: Date.now(),
        isStale: false
      });
      this._pendingCache = res;
      this._pendingCacheKey = cacheKey;
      this._pendingCacheTime = Date.now();
      return res;
    };

    this._pendingInFlightPromise = runParallelFetch();
    try {
      const result = await this._pendingInFlightPromise;
      return result;
    } finally {
      this._pendingInFlightPromise = null;
    }
  }

  clearPendingCache() {
    // SWR (Stale-While-Revalidate): Mark cached entries as stale so active users get instant response (<10ms)
    // while we refresh fresh data in the background without freezing the UI.
    if (this._pendingCacheMap && this._pendingCacheMap.size > 0) {
      for (const [key, val] of this._pendingCacheMap.entries()) {
        val.isStale = true;
      }
    }
    // Asynchronously refresh active view in background
    if (!this._pendingRebuildInFlight) {
      this._pendingRebuildInFlight = true;
      setImmediate(() => {
        this._fetchAndBuildPendingQtyRawData({ forceFresh: true })
          .catch(err => console.error("Background pending cache refresh error:", err))
          .finally(() => { this._pendingRebuildInFlight = false; });
      });
    }
  }

  async prewarmPendingQtyCache() {
    try {
      console.log("[PENDING-QTY-SERVICE] 🚀 Pre-warming Pending Qty Report cache in background...");
      await this._fetchAndBuildPendingQtyRawData({ forceFresh: true });
      console.log("[PENDING-QTY-SERVICE] ✅ Pending Qty Report cache successfully pre-warmed!");
    } catch (err) {
      console.error("[PENDING-QTY-SERVICE] ❌ Failed to pre-warm pending qty cache:", err.message);
    }
  }

  async _getMasterDataMaps() {
    const NOW = Date.now();
    const MASTER_TTL = 60 * 60 * 1000;
    if (
      this._masterDataCache &&
      this._masterDataCacheTime &&
      (NOW - this._masterDataCacheTime < MASTER_TTL)
    ) {
      return this._masterDataCache;
    }
    const mongoose = require('mongoose');
    const ClientModel = mongoose.model('Client');
    const ProductModel = mongoose.model('Product');
    const CategoryModel = mongoose.model('Category');
    const PaperTypeModel = mongoose.model('PaperType');
    const [clientsList, productsList, categoriesList, paperTypesList] = await Promise.all([
      ClientModel.find({ status: { $ne: 2 } }).select('clientName name').lean(),
      ProductModel.find({ status: { $ne: 2 } }).select('productName').lean(),
      CategoryModel.find({ status: { $ne: 2 } }).select('name').lean(),
      PaperTypeModel.find({ status: { $ne: 2 } }).select('name paperTypeName').lean(),
    ]);
    const result = {
      clientMap: new Map(clientsList.map(c => [String(c._id), c])),
      productMap: new Map(productsList.map(p => [String(p._id), p])),
      categoryMap: new Map(categoriesList.map(c => [String(c._id), c])),
      paperTypeMap: new Map(paperTypesList.map(pt => [String(pt._id), pt])),
    };
    this._masterDataCache = result;
    this._masterDataCacheTime = NOW;
    return result;
  }

  clearMasterDataCache() {
    this._masterDataCache = null;
    this._masterDataCacheTime = 0;
  }

  /**
   * Pending Quantity Report - Paginated JSON for listing
   * Creates SEPARATE rows for each job sheet that matches an artwork
   */
  async getPendingQtyList(query = {}) {
    let { page = 1, limit = 10, search, searchFields, fromDate, toDate } = query;
    fromDate = Array.isArray(fromDate) ? fromDate[0] : fromDate;
    toDate = Array.isArray(toDate) ? toDate[0] : toDate;

    let searchVal = search;
    let searchFieldList = [];
    if (search && searchFields) {
      try {
        searchFieldList = typeof searchFields === "string" ? JSON.parse(searchFields) : searchFields;
      } catch (e1) {
        try {
          searchFieldList = JSON.parse(decodeURIComponent(searchFields));
        } catch (e2) {
          console.error("Search parse error:", e2.message);
        }
      }
      if (!Array.isArray(searchFieldList)) {
        searchFieldList = [];
      }
    }

    const { reportData, categoryPaperFilters, groupedData } = await this._fetchAndBuildPendingQtyRawData(query);

    if (!reportData || reportData.length === 0) {
      return {
        data: [],
        total: 0,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: 0
      };
    }

    const groupStart = performance.now();
    const showClosedHistory = query.showClosedHistory === 'true';

    let groupedReportData = (!showClosedHistory && groupedData)
      ? groupedData
      : this._groupPendingQtyReportByProduct(reportData, showClosedHistory);

    groupedReportData = this._filterPendingQtyGroupedRows(
      groupedReportData,
      categoryPaperFilters
    );

    // Apply Date Filtering by lastActivityAt
    if (fromDate || toDate) {
      let fromMs = 0;
      if (fromDate) {
        const d = new Date(fromDate + "T00:00:00.000Z");
        d.setUTCMinutes(d.getUTCMinutes() - 330);
        fromMs = d.getTime();
      }
      let toMs = Infinity;
      if (toDate) {
        const d = new Date(toDate + "T23:59:59.999Z");
        d.setUTCMinutes(d.getUTCMinutes() - 330);
        toMs = d.getTime();
      }
      groupedReportData = groupedReportData.filter(row => {
        const rowTime = new Date(row.reportDate || row.date || row.createdAt).getTime();
        return rowTime >= fromMs && rowTime <= toMs;
      });
    }

    // Apply Search Filtering
    let filteredData = groupedReportData;
    if (searchVal && String(searchVal).trim()) {
      const cleanSearch = String(searchVal).trim();
      const escapedSearch = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escapedSearch, "i");

      const checkFieldMatch = (obj, fieldPath) => {
        if (!obj) return false;
        if (fieldPath === "productNamesText") {
          const pName = obj.productName || obj.product?.productName;
          return pName && regex.test(String(pName));
        }
        const val = fieldPath.split(".").reduce((curr, key) => (curr && curr[key] !== undefined ? curr[key] : null), obj);
        return val != null && val !== "-" && regex.test(String(val));
      };

      const getRowSearchStrings = (row) => {
        if (!row) return [];
        const strings = [];
        if (row.sobNo) strings.push(String(row.sobNo));
        if (row.orderNo) strings.push(String(row.orderNo));
        if (row.poNo) strings.push(String(row.poNo));
        if (row.jobCardNo && row.jobCardNo !== "-") strings.push(String(row.jobCardNo));
        if (row.batchNumber && row.batchNumber !== "-") strings.push(String(row.batchNumber));
        if (row.batchName && row.batchName !== "-") strings.push(String(row.batchName));
        if (row.productName) strings.push(String(row.productName));
        if (row.product?.productName) strings.push(String(row.product.productName));
        if (typeof row.product === "string") strings.push(row.product);
        if (row.artworkInfo?.product?.productName) strings.push(String(row.artworkInfo.product.productName));
        if (row.artWorkNo) strings.push(String(row.artWorkNo));
        if (row.artWorkNumber) strings.push(String(row.artWorkNumber));
        if (row.artworkInfo?.artWorkNumber) strings.push(String(row.artworkInfo.artWorkNumber));
        if (row.artworkInfo?.artWorkNo) strings.push(String(row.artworkInfo.artWorkNo));
        if (row.artworkInfo?.salesOrderBookingId?.artWorkNumber) strings.push(String(row.artworkInfo.salesOrderBookingId.artWorkNumber));
        if (row.client?.clientName) strings.push(String(row.client.clientName));
        if (row.clientName) strings.push(String(row.clientName));
        if (typeof row.client === "string") strings.push(row.client);
        if (row.artworkInfo?.salesOrderBookingId?.client?.clientName) strings.push(String(row.artworkInfo.salesOrderBookingId.client.clientName));
        if (row.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName) strings.push(String(row.artworkInfo.salesOrderBookingId.orderReceivedId.client.clientName));
        if (row.category?.name) strings.push(String(row.category.name));
        if (typeof row.category === "string") strings.push(row.category);
        if (row.paperType?.name) strings.push(String(row.paperType.name));
        if (row.paperType?.paperTypeName) strings.push(String(row.paperType.paperTypeName));
        if (typeof row.paperType === "string") strings.push(row.paperType);
        if (row.paper?.name) strings.push(String(row.paper.name));
        if (typeof row.paper === "string") strings.push(row.paper);
        return strings;
      };

      filteredData = groupedReportData.filter((item) => {
        // 1. Check parent row via explicit searchFieldList
        if (searchFieldList.length > 0) {
          const directMatch = searchFieldList.some((field) => checkFieldMatch(item, field));
          if (directMatch) return true;
        }

        // 2. Check parent row across all known candidate strings
        const parentStrings = getRowSearchStrings(item);
        if (parentStrings.some((s) => regex.test(s))) return true;

        // 3. If item is grouped and has child batches, check all child batches
        if (Array.isArray(item.batches) && item.batches.length > 0) {
          return item.batches.some((batch) => {
            if (searchFieldList.length > 0) {
              const batchFieldMatch = searchFieldList.some((field) => checkFieldMatch(batch, field));
              if (batchFieldMatch) return true;
            }
            const batchStrings = getRowSearchStrings(batch);
            return batchStrings.some((s) => regex.test(s));
          });
        }

        return false;
      });
    }

    // Paginate result
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const total = filteredData.length;
    const skip = (pageNum - 1) * limitNum;
    const paginatedData = filteredData.slice(skip, skip + limitNum);

    // Trim payload to only fields consumed by Frontend UI
    const trimmedData = paginatedData.map(row => ({
      _id: row._id,
      date: row.date || row.reportDate,
      reportDate: row.reportDate || row.date,
      createdAt: row.createdAt,
      productName: row.productName || row.product?.productName || "-",
      poNo: row.poNo || "-",
      artWorkNo: row.artWorkNo || row.artworkInfo?.artWorkNumber || "-",
      artWorkNumber: row.artWorkNumber || row.artWorkNo || row.artworkInfo?.artWorkNumber || "-",
      artworkInfo: row.artworkInfo ? {
        artWorkNumber: row.artworkInfo.artWorkNumber || row.artWorkNo || "-",
        artWorkNo: row.artworkInfo.artWorkNo || row.artWorkNo || "-"
      } : { artWorkNumber: row.artWorkNo || "-" },
      sobNo: row.sobNo || "-",
      batchNumber: row.batchNumber || "-",
      batchName: row.batchName || "-",
      client: row.client ? { clientName: row.client.clientName || row.clientName || "-" } : row.client,
      clientName: row.clientName || row.client?.clientName || "-",
      category: row.category ? { name: row.category.name || row.categoryName || "-" } : row.category,
      categoryName: row.categoryName || row.category?.name || "-",
      paperType: row.paperType ? { name: row.paperType.name || row.paperTypeName || "-" } : row.paperType,
      paperTypeName: row.paperTypeName || row.paperType?.name || row.paperType?.paperTypeName || "-",
      jobCardNo: row.jobCardNo || "-",
      totalQuantity: row.totalQuantity || 0,
      orderQty: row.orderQty ?? row.totalQuantity ?? 0,
      producedQuantity: row.producedQuantity ?? 0,
      pendingQuantity: row.pendingQuantity ?? 0,
      pendingQtyTotal: row.pendingQtyTotal ?? (row.pendingQuantity > 0 ? row.pendingQuantity : 0),
      exceedQtyTotal: row.exceedQtyTotal ?? (row.pendingQuantity < 0 ? Math.abs(row.pendingQuantity) : 0),
      isOrderGrouped: Boolean(row.isOrderGrouped),
      canClosePendingQty: Boolean(row.canClosePendingQty),
      pendingQtyManuallyClosed: Boolean(row.pendingQtyManuallyClosed),
      pendingQtyManuallyClosedReason: row.pendingQtyManuallyClosedReason || "",
      setToZeroReason: row.setToZeroReason || null,
      setToZeroDisplayReason: row.setToZeroDisplayReason || "",
      setToZeroPreviousPendingQty: row.setToZeroPreviousPendingQty ?? null,
      jobSheetId: row.jobSheetId || null,
      batches: (row.batches || []).map(b => ({
        _id: b._id,
        date: b.date || b.reportDate || b.jobSheetDate,
        reportDate: b.reportDate || b.date,
        productName: b.productName || b.product?.productName || "-",
        poNo: b.poNo || "-",
        artWorkNo: b.artWorkNo || b.artworkInfo?.artWorkNumber || "-",
        artWorkNumber: b.artWorkNumber || b.artWorkNo || b.artworkInfo?.artWorkNumber || "-",
        artworkInfo: b.artworkInfo ? {
          artWorkNumber: b.artworkInfo.artWorkNumber || b.artWorkNo || "-"
        } : { artWorkNumber: b.artWorkNo || "-" },
        sobNo: b.sobNo || "-",
        batchNumber: b.batchNumber || b.batchName || "-",
        batchName: b.batchName || b.batchNumber || "-",
        client: b.client ? { clientName: b.client.clientName || b.clientName || "-" } : b.client,
        clientName: b.clientName || b.client?.clientName || "-",
        category: b.category ? { name: b.category.name || b.categoryName || "-" } : b.category,
        categoryName: b.categoryName || b.category?.name || "-",
        paperType: b.paperType ? { name: b.paperType.name || b.paperTypeName || "-" } : b.paperType,
        paperTypeName: b.paperTypeName || b.paperType?.name || b.paperType?.paperTypeName || "-",
        jobCardNo: b.jobCardNo || "-",
        totalQuantity: b.totalQuantity || 0,
        orderQty: b.orderQty ?? b.totalQuantity ?? 0,
        producedQuantity: b.producedQuantity ?? 0,
        pendingQuantity: b.pendingQuantity ?? 0,
        canClosePendingQty: Boolean(b.canClosePendingQty),
        pendingQtyManuallyClosed: Boolean(b.pendingQtyManuallyClosed),
        pendingQtyManuallyClosedReason: b.pendingQtyManuallyClosedReason || "",
        setToZeroReason: b.setToZeroReason || null,
        setToZeroDisplayReason: b.setToZeroDisplayReason || "",
        setToZeroPreviousPendingQty: b.setToZeroPreviousPendingQty ?? null,
        jobSheetId: b.jobSheetId || null,
      }))
    }));

    return {
      data: trimmedData,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    };
  }

  /**
   * Pending Quantity Report - Excel Download
   * Creates SEPARATE rows for each job sheet that matches an artwork
   */
  async generatePendingQtyReport(res, fromDate, toDate, filterOptions = {}) {
    const cleanFromDate = Array.isArray(fromDate) ? fromDate[0] : fromDate;
    const cleanToDate = Array.isArray(toDate) ? toDate[0] : toDate;

    const { reportData, categoryPaperFilters } = await this._fetchAndBuildPendingQtyRawData({
      ...filterOptions,
      fromDate: cleanFromDate,
      toDate: cleanToDate,
    });

    if (!reportData || reportData.length === 0) {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Pending Quantity Report');
      worksheet.addRow(['No orders found for the selected period.']);
      return this._writeWorkbook(res, workbook, 'PendingQtyReport.xlsx');
    }

    const showClosedHistory = Boolean(filterOptions?.showClosedHistory);
    let groupedReportData = this._groupPendingQtyReportByProduct(reportData, showClosedHistory);
    groupedReportData = this._filterPendingQtyGroupedRows(
      groupedReportData,
      categoryPaperFilters
    );

    // Apply Date Filtering by lastActivityAt
    if (cleanFromDate || cleanToDate) {
      let fromMs = 0;
      if (cleanFromDate) {
        const d = new Date(cleanFromDate + "T00:00:00.000Z");
        d.setUTCMinutes(d.getUTCMinutes() - 330);
        fromMs = d.getTime();
      }
      let toMs = Infinity;
      if (cleanToDate) {
        const d = new Date(cleanToDate + "T23:59:59.999Z");
        d.setUTCMinutes(d.getUTCMinutes() - 330);
        toMs = d.getTime();
      }
      groupedReportData = groupedReportData.filter(row => {
        const rowTime = new Date(row.reportDate || row.date || row.createdAt).getTime();
        return rowTime >= fromMs && rowTime <= toMs;
      });
    }

    // Create Excel
    const workbook = new ExcelJS.Workbook();
    const worksheetName = showClosedHistory ? 'Pending Qty History Report' : 'Pending Qty Report';
    const worksheet = workbook.addWorksheet(worksheetName);

    const baseColumns = [
      { header: "Date", key: "date", width: 15 },
      { header: "Product Name", key: "productName", width: 40 },
      { header: "PO NO.", key: "poNo", width: 15 },
      { header: "Artwork No", key: "artWorkNo", width: 20 },
      { header: "SOB ID", key: "sobNo", width: 25 },
      { header: "Batch No.", key: "batchNumber", width: 18 },
      { header: "Client", key: "clientName", width: 30 },
      { header: "Category", key: "category", width: 15 },
      { header: "Paper Type", key: "paper", width: 20 },
      { header: "Job Card No.", key: "jobCardNo", width: 20 },
      { header: "Order Qty", key: "totalQuantity", width: 12 },
      { header: "Prod. Qty", key: "producedQuantity", width: 15 },
      { header: "Pending Qty", key: "pendingQuantity", width: 18 },
    ];
    const historyColumns = showClosedHistory
      ? [
        { header: "OLD PENDING QTY", key: "oldPendingQty", width: 18 },
        { header: "CLOSED REASON", key: "closedReason", width: 30 },
      ]
      : [];
    worksheet.columns = [...baseColumns, ...historyColumns];

    groupedReportData.forEach((group) => {
      if (group.isOrderGrouped && group.batches && group.batches.length > 0) {
        // 1. Output the Parent Row
        const parentPending = Number(group.pendingQuantity ?? 0);

        worksheet.addRow({
          date: group.reportDate ? new Date(group.reportDate).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : "-",
          productName: group.productName || group.product?.productName || "-",
          poNo: group.poNo || "-",
          artWorkNo: group.artworkInfo?.artWorkNumber || group.artWorkNumber || "-",
          sobNo: group.sobNo || "-",
          batchNumber: group.batchNumber || group.batchName || "-",
          clientName: group.client?.clientName || group.artworkInfo?.salesOrderBookingId?.client?.clientName || group.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName || "-",
          category: group.category?.name || group.category || "-",
          paper: (typeof group.paperType === 'object' && group.paperType !== null) ? group.paperType.name || group.paperType.paperTypeName : group.paperType || "-",
          jobCardNo: group.jobCardNo || "-",
          totalQuantity: group.totalQuantity || 0,
          producedQuantity: group.producedQuantity || 0,
          pendingQuantity: parentPending > 0 ? `-${parentPending}` : parentPending < 0 ? `+${Math.abs(parentPending)}` : "0",
          ...(showClosedHistory && {
            oldPendingQty: group.setToZeroPreviousPendingQty != null ? (Number(group.setToZeroPreviousPendingQty) > 0 ? `-${group.setToZeroPreviousPendingQty}` : Number(group.setToZeroPreviousPendingQty) < 0 ? `+${Math.abs(group.setToZeroPreviousPendingQty)}` : "0") : "-",
            closedReason: group.setToZeroDisplayReason || group.pendingQtyManuallyClosedReason || "-",
          }),
        });

        // 2. Output the Child Rows
        group.batches.forEach((batch, index) => {
          const pendingValue = Number(batch.pendingQuantity ?? 0);

          worksheet.addRow({
            date: batch.reportDate ? new Date(batch.reportDate).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : (group.reportDate ? new Date(group.reportDate).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : "-"),
            productName: batch.productName || batch.product?.productName || group.productName || group.product?.productName || "-",
            poNo: batch.poNo || "-",
            artWorkNo: batch.artworkInfo?.artWorkNumber || batch.artWorkNumber || "-",
            sobNo: batch.sobNo || "-",
            batchNumber: batch.batchNumber || batch.batchName || "-",
            clientName: batch.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName || "-",
            category: batch.category?.name || batch.category || "-",
            paper: (typeof batch.paperType === 'object' && batch.paperType !== null) ? batch.paperType.name || batch.paperType.paperTypeName : batch.paperType || "-",
            jobCardNo: batch.jobCardNo || "-",
            totalQuantity: batch.totalQuantity || 0,
            producedQuantity: batch.producedQuantity || 0,
            pendingQuantity: pendingValue > 0 ? `-${pendingValue}` : pendingValue < 0 ? `+${Math.abs(pendingValue)}` : "0",
            ...(showClosedHistory && {
              oldPendingQty: batch.setToZeroPreviousPendingQty != null ? (Number(batch.setToZeroPreviousPendingQty) > 0 ? `-${batch.setToZeroPreviousPendingQty}` : Number(batch.setToZeroPreviousPendingQty) < 0 ? `+${Math.abs(batch.setToZeroPreviousPendingQty)}` : "0") : "-",
              closedReason: batch.setToZeroDisplayReason || batch.pendingQtyManuallyClosedReason || "-",
            }),
          });
        });
      } else {
        const batch = group;
        const pendingValue = Number(batch.pendingQuantity ?? 0);

        worksheet.addRow({
          date: batch.reportDate ? new Date(batch.reportDate).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : "-",
          productName: batch.productName || batch.product?.productName || "-",
          poNo: batch.poNo || "-",
          artWorkNo: batch.artworkInfo?.artWorkNumber || batch.artWorkNumber || "-",
          sobNo: batch.sobNo || "-",
          batchNumber: batch.batchNumber || batch.batchName || "-",
          clientName: batch.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.client?.clientName || batch.artworkInfo?.salesOrderBookingId?.orderReceivedId?.client?.clientName || "-",
          category: batch.category?.name || batch.category || "-",
          paper: (typeof batch.paperType === 'object' && batch.paperType !== null) ? batch.paperType.name || batch.paperType.paperTypeName : batch.paperType || "-",
          jobCardNo: batch.jobCardNo || "-",
          totalQuantity: batch.totalQuantity || 0,
          producedQuantity: batch.producedQuantity || 0,
          pendingQuantity: pendingValue > 0 ? `-${pendingValue}` : pendingValue < 0 ? `+${Math.abs(pendingValue)}` : "0",
          ...(showClosedHistory && {
            oldPendingQty: batch.setToZeroPreviousPendingQty != null ? (Number(batch.setToZeroPreviousPendingQty) > 0 ? `-${batch.setToZeroPreviousPendingQty}` : Number(batch.setToZeroPreviousPendingQty) < 0 ? `+${Math.abs(batch.setToZeroPreviousPendingQty)}` : "0") : "-",
            closedReason: batch.setToZeroDisplayReason || batch.pendingQtyManuallyClosedReason || "-",
          }),
        });
      }
    });

    const filename = showClosedHistory ? 'PendingQtyHistoryReport.xlsx' : 'PendingQtyReport.xlsx';
    return this._writeWorkbook(res, workbook, filename);
  }

  /**
   * Helper: Write workbook to response
   */
  /**
   * Super Admin: set pending quantity to 0 manually for a job sheet row.
   * Only updates pendingQtyManuallyClosed. Production quantity remains unchanged.
   */
  async setPendingQtyToZero(data, userId) {
    const {
      jobSheetId, sobNo, artWorkNo, batchName,
      setToZeroReason, setToZeroReasonUser,
      setToZeroReasonText, setToZeroDisplayReason
    } = data;

    if (!jobSheetId) throw new Error('Job sheet ID is required.');

    // ✅ Reason validation
    if (!setToZeroReason || setToZeroReason.trim() === '') {
      const { ApiError } = require('../../../core/utils');
      throw ApiError.badRequest('Please select a reason.');
    }
    if (setToZeroReason === 'Over Quantity Printed Mistake' && !setToZeroReasonUser) {
      const { ApiError } = require('../../../core/utils');
      throw ApiError.badRequest('Please select a user.');
    }
    if (setToZeroReason === 'Other' && (!setToZeroReasonText || setToZeroReasonText.trim() === '')) {
      const { ApiError } = require('../../../core/utils');
      throw ApiError.badRequest('Please enter a reason.');
    }

    const sobClean = String(sobNo || '').trim();
    const query = { status: { $ne: 2 } };
    if (sobClean && sobClean !== '-') {
      query.$or = [
        { _id: jobSheetId },
        { "artWorkDetails.sobNo": { $regex: new RegExp(`^${sobClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } }
      ];
    } else {
      query._id = jobSheetId;
    }

    const jobSheets = await JobSheetPreparation.find(query);
    if (!jobSheets || jobSheets.length === 0) throw new Error('Job sheet not found.');

    let anyUpdated = false;
    const reasonFields = {
      setToZeroReason,
      setToZeroReasonUser: setToZeroReasonUser || null,
      setToZeroReasonText: setToZeroReasonText || null,
      setToZeroDisplayReason: setToZeroDisplayReason || setToZeroReason,
      setToZeroAt: new Date(),
      setToZeroBy: userId || null,
      pendingQtyManuallyClosed: true,
      pendingQtyManuallyClosedReason: setToZeroDisplayReason || setToZeroReason,
      setToZeroPreviousPendingQty: data.previousPendingQty ?? null,
    };

    for (const jobSheet of jobSheets) {
      let jsUpdated = false;
      jobSheet.artWorkDetails.forEach((detail) => {
        const dSob = String(detail.sobNo || '').trim().toLowerCase();
        const pSob = String(sobNo || '').trim().toLowerCase();
        const dAW = String(detail.artWorkNo || '').trim().toLowerCase();
        const pAW = String(artWorkNo || '').trim().toLowerCase();

        let match = false;
        if (dSob === pSob && dAW === pAW) {
          match = true;
        } else if (dSob === pSob && dSob !== '-' && dSob !== '') {
          match = true; // Strong match on SOB No
        } else if ((pSob === '-' || dSob === '') && dAW === pAW && dAW !== '') {
          match = true; // Match on Artwork No if SOB is missing
        } else if (String(jobSheet._id) === String(jobSheetId) && jobSheet.artWorkDetails.length === 1) {
          match = true; // Only one detail on target jobSheet
        }

        if (match) {
          if (batchName && batchName !== '-') {
            const bName = String(batchName).trim().toLowerCase();
            if (detail.artWorkBatches && Array.isArray(detail.artWorkBatches)) {
              detail.artWorkBatches.forEach((batch) => {
                const currentBName = String(batch.batchName || batch.batchNumber || '-').trim().toLowerCase();
                if (currentBName === bName) {
                  Object.assign(batch, reasonFields);
                  jsUpdated = true;
                  anyUpdated = true;
                }
              });
            }
          } else {
            Object.assign(detail, reasonFields);
            if (detail.artWorkBatches && Array.isArray(detail.artWorkBatches)) {
              detail.artWorkBatches.forEach((batch) => {
                Object.assign(batch, reasonFields);
              });
            }
            jsUpdated = true;
            anyUpdated = true;
          }
        }
      });

      if (jsUpdated) {
        await jobSheet.save();
      }
    }

    if (!anyUpdated) {
      const { ApiError } = require('../../../core/utils');
      throw ApiError.badRequest('Matching row not found in the job sheet.');
    }

    this.clearPendingCache();
    const clearRouteCache = require('../../../core/middlewares/cache.middleware').clearCacheByPattern;
    if (clearRouteCache && typeof clearRouteCache === 'function') {
      try {
        clearRouteCache('/report-pending-qty');
      } catch (_) {}
    }
    return { status: true, message: 'Pending quantity successfully set to 0.' };
  }

  async _writeWorkbook(res, workbook, filename) {
    // Post-process workbook cells to replace empty values with "-"
    workbook.eachSheet((worksheet) => {
      worksheet.eachRow((row, rowNumber) => {
        // Skip header row
        if (rowNumber === 1) return;

        row.eachCell({ includeEmpty: true }, (cell) => {
          const val = cell.value;
          if (val === null || val === undefined || val === '') {
            cell.value = '-';
          } else if (typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed === '' || trimmed === '-') {
              cell.value = '-';
            }
          }
        });
      });
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    await workbook.xlsx.write(res);
    res.end();
  }

  /**
   * Product-wise Progress Report
   * Sourced directly from active pending records across the 5 production stages:
   * Stage 1: Order Received (pending)
   * Stage 2: SOB (pending)
   * Stage 3: Artwork (pending)
   * Stage 4: Job Sheet (pending)
   * Stage 5: Job Card (pending)
   */
  /**
   * Internal builder: Rebuilds Product-wise progress pipeline cache
   */
  async _rebuildProductWiseProgress() {
    try {
      const now = Date.now();
      let allProducts = [];
    // 1. Fetch pending records from all 6 pipeline stages in parallel
    const [
      pendingOrderReceived,
      pendingSob,
      pendingArtwork,
      pendingJobSheet,
      pendingJobCard,
      completedJobSheetsWithoutJobCard,
      pendingDispatch,
      completedMonthCount,
      approvedArtworks,
      allExistingJobSheets,
      allExistingJobCards,
      completedJobCards,
    ] = await Promise.all([
          // Stage 1: Order Received (pending)
          OrderReceived.find({
            status: 1,
            orderReceivedStatus: { $in: ['pending', 'Pending'] },
          })
            .select('_id orderNo etc createdAt date updatedAt paperType gsm product products client orderMode totalQuantity batches artWorkNumber poNo expectedDeliveryDate deliveryDate orderReceivedStatus')
            .populate('client', 'clientName')
            .populate('product', 'productName productCode itemCode')
            .populate('products', 'productName productCode itemCode')
            .populate('batches.productId', 'productName productCode itemCode')
            .populate('orderMode', 'name')
            .populate('paperType', 'name')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 2: SOB (pending)
          SalesOrderBooking.find({
            status: 1,
            salesOrderBookingStatus: { $nin: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'] },
          })
            .select('_id orderReceivedId sobNo orderNo poNo orderMode paperType gsm product products client totalQuantity batches artWorkNumber createdAt updatedAt date salesOrderBookingStatus completedAt')
            .populate('client', 'clientName')
            .populate('product', 'productName productCode itemCode')
            .populate('products', 'productName productCode itemCode')
            .populate('batches.productId', 'productName productCode itemCode')
            .populate('orderMode', 'name')
            .populate('paperType', 'name')
            .populate('orderReceivedId', 'orderNo poNo etc createdAt date')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 3: Artwork (all active artworks except Approved)
          ArtWork.find({
            status: 1,
            artWorkStatus: {
              $nin: ['approved', 'Approved'],
            },
          })
            .select('_id sobNo orderNo artWorkNo artWorkNumber artWorkStatus client product orderMode poNo totalQuantity designerName actualDesignerName sendForApproval versions correctionInformation createdAt updatedAt date')
            .populate('client', 'clientName')
            .populate('product', 'productName productCode itemCode')
            .populate('orderMode', 'name')
            .populate('salesOrderBookingId', 'sobNo salesOrderBookingStatus status')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 4: Job Sheet (pending)
          JobSheetPreparation.find({
            status: 1,
            jobSheetStatus: { $nin: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'] },
          })
            .select('_id jobCardNo artWorkDetails sobNo orderNo poNo paperType gsm jobSheetStatus date createdAt updatedAt')
            .populate('paperType', 'name')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 5: Job Card (pending)
          JobCardGenerate.find({
            status: 1,
            jobCardStatus: {
              $nin: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'],
            },
          })
            .select('_id jobCardNo artWorkDetails orderNo poNo paperType gsm sheetQuantity jobCardStatus date createdAt updatedAt')
            .populate('paperType', 'name')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 5b: Completed Job Sheets where Job Card is not yet generated
          JobSheetPreparation.find({
            status: 1,
            jobSheetStatus: { $in: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'] },
            jobCardFlag: { $nin: ['true', 'done', 'completed', true, 'True', 'Done', 'Completed', 'TRUE', 'DONE', 'COMPLETED'] },
          })
            .select('_id jobCardNo artWorkDetails sobNo orderNo poNo paperType gsm jobSheetStatus jobCardFlag completedAt date createdAt updatedAt')
            .populate('paperType', 'name')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // Stage 6: Dispatch (open / pending)
          Dispatch.find({
            $or: [{ status: 1 }, { status: '1' }, { status: true }],
            isDeleted: { $ne: true },
            dispatchStatus: { $nin: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed', 'closed', 'Closed'] },
          })
            .select('_id challanNo challanDate client poNo shipToAddress lines dispatchStatus createdAt updatedAt')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean()
            .catch(() => []),

          // Completed Month Count
          OrderReceived.countDocuments({
            status: 1,
            orderReceivedStatus: { $in: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'] },
            updatedAt: { $gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) },
          }).catch(() => 0),

          // Stage 3b: Approved Artworks (for detecting approved artworks without a Job Sheet)
          ArtWork.find({
            status: 1,
            artWorkStatus: { $in: ['approved', 'Approved'] },
          })
            .select('_id sobNo orderNo artWorkNo artWorkNumber artWorkStatus client product orderMode poNo totalQuantity designerName actualDesignerName sendForApproval versions correctionInformation completedAt createdAt updatedAt date')
            .populate('client', 'clientName')
            .populate('product', 'productName productCode itemCode')
            .populate('orderMode', 'name')
            .populate('salesOrderBookingId', 'sobNo salesOrderBookingStatus status')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean(),

          // All active Job Sheets (to filter out approved artworks that already have a Job Sheet)
          JobSheetPreparation.find({
            status: { $ne: 2 },
          })
            .select('_id jobCardNo sobNo artWorkDetails.artWorkId artWorkDetails.sobNo')
            .lean(),

          // All active Job Cards (to filter out approved artworks that already moved to Job Card)
          JobCardGenerate.find({
            status: { $ne: 2 },
          })
            .select('_id jobCardNo artWorkDetails.artWorkId artWorkDetails.sobNo')
            .lean(),

          // Stage 6b: Completed Job Cards (for Stage 6 Dispatch Pending)
          JobCardGenerate.find({
            status: 1,
            jobCardStatus: { $in: ['complete', 'completed', 'done', 'Done', 'Complete', 'Completed'] },
          })
            .select('_id jobCardNo artWorkDetails orderNo poNo paperType gsm sheetQuantity jobCardStatus completedAt date createdAt updatedAt')
            .populate('paperType', 'name')
            .sort({ updatedAt: -1, createdAt: -1 })
            .lean()
            .catch(() => []),
        ]);

        const ungeneratedJobSheets = (completedJobSheetsWithoutJobCard || []).filter((js) => {
          const val = String(js.jobCardFlag || '').trim().toLowerCase();
          return js.jobCardFlag !== true && val !== 'true' && val !== 'done' && val !== 'completed';
        });

        // Build sets of artwork IDs and SOB numbers that already exist in any Job Sheet or Job Card
        const allExistingJsArtworkIdSet = new Set();
        const allExistingJsSobSet = new Set();

        (allExistingJobSheets || []).forEach((js) => {
          if (js.sobNo && js.sobNo !== '-') {
            allExistingJsSobSet.add(String(js.sobNo).trim().toLowerCase());
          }
          (js.artWorkDetails || []).forEach((d) => {
            if (d.artWorkId) {
              const awId = String(d.artWorkId?._id || d.artWorkId).trim();
              if (awId) allExistingJsArtworkIdSet.add(awId);
            }
            if (d.sobNo && d.sobNo !== '-') {
              allExistingJsSobSet.add(String(d.sobNo).trim().toLowerCase());
            }
          });
        });

        (allExistingJobCards || []).forEach((jc) => {
          (jc.artWorkDetails || []).forEach((d) => {
            if (d.artWorkId) {
              const awId = String(d.artWorkId?._id || d.artWorkId).trim();
              if (awId) allExistingJsArtworkIdSet.add(awId);
            }
            if (d.sobNo && d.sobNo !== '-') {
              allExistingJsSobSet.add(String(d.sobNo).trim().toLowerCase());
            }
          });
        });

        // Filter approved artworks that do NOT have a Job Sheet or Job Card yet
        const ungeneratedJobSheetArtworks = (approvedArtworks || []).filter((aw) => {
          const awId = String(aw._id).trim();
          if (allExistingJsArtworkIdSet.has(awId)) return false;
          if (aw.sobNo && aw.sobNo !== '-') {
            const cleanSob = String(aw.sobNo).trim().toLowerCase();
            if (allExistingJsSobSet.has(cleanSob)) return false;
          }
          return true;
        });

        // Helper: format paper spec cleanly (e.g. "300 GSM Art Card" or "Art Card")
        const buildPaperSpec = (paperTypeName, gsm) => {
          const pt = (paperTypeName && typeof paperTypeName === 'string') ? paperTypeName.trim() : null;
          const g = Number(gsm) > 0 ? Number(gsm) : null;
          if (g && pt) return `${g} GSM ${pt}`;
          if (pt) return pt;
          if (g) return `${g} GSM`;
          return null;
        };

        // Map paper specifications from Stage 1 Order Received
        const orderPaperSpecMap = new Map();
        const sobPaperSpecMap = new Map();

        const orderNoByIdMap = new Map();
        const orderEtcByIdMap = new Map();
        const orderPlacedDateByIdMap = new Map();
        const orderPlacedDateByOrderNoMap = new Map();
        const orderEtcByOrderNoMap = new Map();
        const sobOfficialProductMap = new Map();
        const sobClientMap = new Map();
        const sobEtcMap = new Map();
        const sobOrderPlacedDateMap = new Map();
        (pendingOrderReceived || []).forEach((o) => {
          if (o._id) {
            const ordDate = o.date || o.createdAt;
            if (o.orderNo) {
              orderNoByIdMap.set(String(o._id), o.orderNo);
              orderPlacedDateByOrderNoMap.set(String(o.orderNo).trim().toLowerCase(), ordDate);
              if (Number(o.etc) > 0) orderEtcByOrderNoMap.set(String(o.orderNo).trim().toLowerCase(), Number(o.etc));
            }
            if (Number(o.etc) > 0) orderEtcByIdMap.set(String(o._id), Number(o.etc));
            if (ordDate) orderPlacedDateByIdMap.set(String(o._id), ordDate);
          }
          const ptName = o.paperType?.name || (typeof o.paperType === 'string' && !mongoose.Types.ObjectId.isValid(o.paperType) ? o.paperType : null);
          const spec = buildPaperSpec(ptName, o.gsm);
          if (ptName || spec) {
            orderPaperSpecMap.set(String(o._id), {
              paperType: ptName || '-',
              paperSpec: spec || ptName || '-',
            });
          }
        });

        // Lookup any SOB numbers and orderModes already generated for pending Order Received
        const pendingOrderIds = (pendingOrderReceived || []).map((o) => o._id).filter(Boolean);
        const orderSobMap = new Map();
        const sobOrderNoMap = new Map();
        const sobOrderModeMap = new Map();
        const sobDesignerMap = new Map();
        const sobSignatureMap = new Map();
        const sobJobSheetMap = new Map();
        const sobJobCardMap = new Map();
        const sobDateMap = new Map();
        const artworkDateMap = new Map();
        const jobSheetDateMap = new Map();
        const jobCardDateMap = new Map();
        const sobStatusMap = new Map();

        const sobCompletedDateMap = new Map();
        const jobSheetCompletedDateMap = new Map();

        const sobDocIdMap = new Map();
        const sobOrderReceivedIdMap = new Map();
        const orderSobIdMap = new Map();
        const artworkDocIdMap = new Map();
        const jobSheetDocIdMap = new Map();
        const jobCardDocIdMap = new Map();

        // 1. Collect candidate identifiers synchronously across initial stage data
        const candidateUserIds = new Set();
        const collectUserId = (raw) => {
          if (!raw) return;
          const str = String(raw._id || raw).trim();
          if (mongoose.Types.ObjectId.isValid(str) && /^[0-9a-fA-F]{24}$/.test(str)) {
            candidateUserIds.add(str);
          }
        };

        (pendingArtwork || []).forEach((aw) => {
          collectUserId(aw.sendForApproval?.designerName);
          collectUserId(aw.designerName);
          collectUserId(aw.actualDesignerName);
          if (Array.isArray(aw.versions)) {
            aw.versions.forEach((v) => collectUserId(v?.designerName));
          }
        });
        (ungeneratedJobSheetArtworks || []).forEach((aw) => {
          collectUserId(aw.sendForApproval?.designerName);
          collectUserId(aw.designerName);
          collectUserId(aw.actualDesignerName);
          if (Array.isArray(aw.versions)) {
            aw.versions.forEach((v) => collectUserId(v?.designerName));
          }
        });

        const candidateProductIds = new Set();
        const candidateProductNames = new Set();

        const collectProductInfo = (prod, name) => {
          if (prod) {
            const rawId = String(prod._id || prod).trim();
            if (mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(rawId)) {
              candidateProductIds.add(rawId);
            }
            if (prod.productName && typeof prod.productName === 'string') {
              candidateProductNames.add(prod.productName.trim());
            }
          }
          if (name && typeof name === 'string' && name.trim() && name.trim() !== 'Product') {
            candidateProductNames.add(name.trim());
          }
        };

        (pendingOrderReceived || []).forEach((o) => {
          collectProductInfo(o.product);
          if (Array.isArray(o.products)) o.products.forEach(collectProductInfo);
          if (Array.isArray(o.batches)) o.batches.forEach((b) => collectProductInfo(b?.productId));
        });
        (pendingSob || []).forEach((s) => {
          collectProductInfo(s.product);
          if (Array.isArray(s.products)) s.products.forEach(collectProductInfo);
          if (Array.isArray(s.batches)) s.batches.forEach((b) => collectProductInfo(b?.productId));
        });
        (pendingArtwork || []).forEach((a) => {
          collectProductInfo(a.product);
        });
        (ungeneratedJobSheetArtworks || []).forEach((a) => {
          collectProductInfo(a.product);
        });
        (pendingJobSheet || []).forEach((js) => {
          (js.artWorkDetails || []).forEach((d) => {
            collectProductInfo(d.product, d.productName);
          });
        });
        (pendingJobCard || []).forEach((jc) => {
          (jc.artWorkDetails || []).forEach((d) => {
            collectProductInfo(d.product, d.productName);
          });
        });
        (ungeneratedJobSheets || []).forEach((js) => {
          (js.artWorkDetails || []).forEach((d) => {
            collectProductInfo(d.product, d.productName);
          });
        });

        const candidateJsIds = new Set();
        (pendingJobCard || []).forEach((jc) => {
          if (jc.jobCardNo) {
            const rawId = String(jc.jobCardNo._id || jc.jobCardNo).trim();
            if (mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(rawId)) {
              candidateJsIds.add(rawId);
            }
          }
        });

        // 2. Execute Batch 1 secondary queries concurrently in parallel
        const [existingSobs, users, resolvedProducts, linkedJsDocs] = await Promise.all([
          pendingOrderIds.length > 0
            ? SalesOrderBooking.find({
                orderReceivedId: { $in: pendingOrderIds },
                status: { $ne: 2 },
              })
                .select('orderReceivedId sobNo orderNo poNo client orderMode paperType gsm createdAt updatedAt date salesOrderBookingStatus completedAt')
                .populate('client', 'clientName name')
                .populate('orderMode', 'name')
                .populate('paperType', 'name')
                .populate('orderReceivedId', 'orderNo poNo date createdAt etc')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          candidateUserIds.size > 0
            ? User.find({
                _id: { $in: Array.from(candidateUserIds) },
              })
                .select('_id name userName')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          (candidateProductIds.size > 0 || candidateProductNames.size > 0)
            ? (() => {
                const productOrConditions = [];
                if (candidateProductIds.size > 0) {
                  productOrConditions.push({ _id: { $in: Array.from(candidateProductIds) } });
                }
                if (candidateProductNames.size > 0) {
                  productOrConditions.push({ productName: { $in: Array.from(candidateProductNames) } });
                }
                return Product.find({
                  status: { $ne: 2 },
                  $or: productOrConditions,
                })
                  .select('_id productName productCode itemCode')
                  .lean()
                  .catch(() => []);
              })()
            : Promise.resolve([]),

          candidateJsIds.size > 0
            ? JobSheetPreparation.find({
                _id: { $in: Array.from(candidateJsIds) },
                status: { $ne: 2 },
              })
                .select('_id jobCardNo artWorkDetails sobNo paperType gsm createdAt updatedAt')
                .populate('paperType', 'name')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),
        ]);

        // Map resolved user names
        const userNameMap = new Map();
        (users || []).forEach((u) => {
          userNameMap.set(String(u._id), u.name || u.userName || null);
        });

        // Map resolved product numbers
        const productCodeByIdMap = new Map();
        const productCodeByNameMap = new Map();
        (resolvedProducts || []).forEach((p) => {
          const code = p.productCode || p.itemCode || null;
          if (code) {
            if (p._id) productCodeByIdMap.set(String(p._id), String(code));
            if (p.productName) productCodeByNameMap.set(String(p.productName).trim().toLowerCase(), String(code));
          }
        });

        const getProductNumber = (prod, name) => {
          if (prod && typeof prod === 'object') {
            if (prod.productCode) return String(prod.productCode);
            if (prod.itemCode) return String(prod.itemCode);
            const pId = prod._id ? String(prod._id) : null;
            if (pId && productCodeByIdMap.has(pId)) return productCodeByIdMap.get(pId);
          }
          if (typeof prod === 'string' && mongoose.Types.ObjectId.isValid(prod)) {
            if (productCodeByIdMap.has(prod)) return productCodeByIdMap.get(prod);
          }
          if (name) {
            const cleanName = String(name).trim().toLowerCase();
            if (productCodeByNameMap.has(cleanName)) return productCodeByNameMap.get(cleanName);
          }
          return '-';
        };

        // Map resolved linked job sheets
        const jsDocMap = new Map();
        (linkedJsDocs || []).forEach((js) => {
          jsDocMap.set(String(js._id), js);
        });

        // Populate existing SOB maps
        (existingSobs || []).forEach((s) => {
          const recId = s.orderReceivedId?._id ? String(s.orderReceivedId._id) : (s.orderReceivedId ? String(s.orderReceivedId) : null);
          if (recId && s._id) {
            orderSobIdMap.set(recId, String(s._id));
          }
          if (recId && s.sobNo && s.sobNo !== '-') {
            const sobStr = String(s.sobNo).trim();
            const current = orderSobMap.get(recId);
            if (!current) {
              orderSobMap.set(recId, [sobStr]);
            } else if (Array.isArray(current)) {
              if (!current.includes(sobStr)) current.push(sobStr);
            } else {
              const list = [current];
              if (!list.includes(sobStr)) list.push(sobStr);
              orderSobMap.set(recId, list);
            }
          }
          if (s.sobNo && s.sobNo !== '-') {
            if (s._id) sobDocIdMap.set(String(s.sobNo), String(s._id));
            if (recId) sobOrderReceivedIdMap.set(String(s.sobNo), recId);
            const rawOrderNo = (s.orderNo && !String(s.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(s.orderNo).trim() : null;
            const parentOrderNo =
              rawOrderNo ||
              (s.orderReceivedId?.orderNo && !String(s.orderReceivedId.orderNo).trim().toUpperCase().startsWith('SOB') ? String(s.orderReceivedId.orderNo).trim() : null) ||
              (recId ? orderNoByIdMap.get(recId) : null);
            if (parentOrderNo) {
              sobOrderNoMap.set(String(s.sobNo), parentOrderNo);
            }
            const sClient = s.client?.clientName || s.client?.name || (typeof s.client === 'string' && !mongoose.Types.ObjectId.isValid(s.client) ? s.client : null) || null;
            if (sClient && !sobClientMap.has(String(s.sobNo).toLowerCase())) {
              sobClientMap.set(String(s.sobNo).toLowerCase(), sClient.trim());
            }
            sobDateMap.set(String(s.sobNo), s.createdAt || s.date);
            const statusStr = String(s.salesOrderBookingStatus || '').toLowerCase().trim();
            const isDone = ['complete', 'completed', 'done'].includes(statusStr);
            sobStatusMap.set(String(s.sobNo), isDone);
            if (isDone) {
              const compDate = s.completedAt || s.createdAt || s.date;
              sobCompletedDateMap.set(String(s.sobNo), compDate);
            }
          }
          const modeName = s.orderMode?.name || (typeof s.orderMode === 'string' ? s.orderMode : null);
          if (s.sobNo && s.sobNo !== '-' && modeName) {
            sobOrderModeMap.set(String(s.sobNo), modeName);
          }
          const ptName = s.paperType?.name || (typeof s.paperType === 'string' && !mongoose.Types.ObjectId.isValid(s.paperType) ? s.paperType : null);
          const spec = buildPaperSpec(ptName, s.gsm);
          const fromOrder = recId ? orderPaperSpecMap.get(recId) : null;
          const finalPt = ptName || fromOrder?.paperType;
          const finalSpec = spec || fromOrder?.paperSpec;
          if (s.sobNo && s.sobNo !== '-' && (finalPt || finalSpec)) {
            sobPaperSpecMap.set(String(s.sobNo), {
              paperType: finalPt || '-',
              paperSpec: finalSpec || finalPt || '-',
            });
          }
        });

        // Map orderModes, paper specs, parent order numbers, and ETC from Stage 2 SOB into map
        (pendingSob || []).forEach((s) => {
          const recId = s.orderReceivedId?._id ? String(s.orderReceivedId._id) : (s.orderReceivedId ? String(s.orderReceivedId) : null);
          if (recId && s._id) {
            orderSobIdMap.set(recId, String(s._id));
          }
          if (recId && s.sobNo && s.sobNo !== '-') {
            const sobStr = String(s.sobNo).trim();
            const current = orderSobMap.get(recId);
            if (!current) {
              orderSobMap.set(recId, [sobStr]);
            } else if (Array.isArray(current)) {
              if (!current.includes(sobStr)) current.push(sobStr);
            } else {
              const list = [current];
              if (!list.includes(sobStr)) list.push(sobStr);
              orderSobMap.set(recId, list);
            }
          }
          const parentEtc = Number(s.orderReceivedId?.etc) > 0 ? Number(s.orderReceivedId.etc) : (recId && orderEtcByIdMap.has(recId) ? orderEtcByIdMap.get(recId) : null);
          const parentOrdDate = s.orderReceivedId?.date || s.orderReceivedId?.createdAt || (recId && orderPlacedDateByIdMap.has(recId) ? orderPlacedDateByIdMap.get(recId) : null);
          if (s.sobNo && s.sobNo !== '-') {
            const sobKey = String(s.sobNo);
            if (s._id) sobDocIdMap.set(sobKey, String(s._id));
            if (recId) sobOrderReceivedIdMap.set(sobKey, recId);
            const rawOrderNo = (s.orderNo && !String(s.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(s.orderNo).trim() : null;
            const parentOrderNo =
              rawOrderNo ||
              (s.orderReceivedId?.orderNo && !String(s.orderReceivedId.orderNo).trim().toUpperCase().startsWith('SOB') ? String(s.orderReceivedId.orderNo).trim() : null) ||
              (recId ? orderNoByIdMap.get(recId) : null);
            if (parentOrderNo) {
              sobOrderNoMap.set(sobKey, parentOrderNo);
            }
            if (parentEtc) sobEtcMap.set(sobKey, parentEtc);
            if (parentOrdDate) sobOrderPlacedDateMap.set(sobKey, parentOrdDate);
            sobDateMap.set(sobKey, s.date || s.createdAt);
            sobStatusMap.set(sobKey, false);

            const officialProd =
              s.product?.productName ||
              (Array.isArray(s.products) && s.products[0]?.productName) ||
              s.productName ||
              null;
            if (officialProd && !sobOfficialProductMap.has(sobKey.toLowerCase())) {
              sobOfficialProductMap.set(sobKey.toLowerCase(), officialProd.trim());
            }
            const sClient = s.client?.clientName || s.client?.name || (typeof s.client === 'string' && !mongoose.Types.ObjectId.isValid(s.client) ? s.client : null) || null;
            if (sClient && !sobClientMap.has(sobKey.toLowerCase())) {
              sobClientMap.set(sobKey.toLowerCase(), sClient.trim());
            }
          }
          const modeName = s.orderMode?.name || (typeof s.orderMode === 'string' ? s.orderMode : null);
          if (s.sobNo && s.sobNo !== '-' && modeName) {
            sobOrderModeMap.set(String(s.sobNo), modeName);
          }
          const ptName = s.paperType?.name || (typeof s.paperType === 'string' && !mongoose.Types.ObjectId.isValid(s.paperType) ? s.paperType : null);
          const spec = buildPaperSpec(ptName, s.gsm);
          const fromOrder = recId ? orderPaperSpecMap.get(recId) : null;
          const finalPt = ptName || fromOrder?.paperType;
          const finalSpec = spec || fromOrder?.paperSpec;
          if (s.sobNo && s.sobNo !== '-' && (finalPt || finalSpec)) {
            sobPaperSpecMap.set(String(s.sobNo), {
              paperType: finalPt || '-',
              paperSpec: finalSpec || finalPt || '-',
            });
          }
        });

        // Populate sobJobSheetMap from pendingJobSheet and linked JobSheet documents
        [...(pendingJobSheet || []), ...(ungeneratedJobSheets || []), ...Array.from(jsDocMap.values())].forEach((js) => {
          const jsNo = js.jobCardNo;
          const jsDate = js.date || js.createdAt;
          const jsCompDate = js.completedAt || js.date || js.createdAt;
          if (js._id) {
            (js.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                jobSheetDocIdMap.set(String(d.sobNo), String(js._id));
                if (d.artWorkId) {
                  const awId = String(d.artWorkId?._id || d.artWorkId);
                  if (awId && !artworkDocIdMap.has(String(d.sobNo))) {
                    artworkDocIdMap.set(String(d.sobNo), awId);
                  }
                }
              }
            });
            if (js.sobNo && js.sobNo !== '-') {
              jobSheetDocIdMap.set(String(js.sobNo), String(js._id));
            }
          }
          if (jsNo && jsNo !== '-') {
            (js.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                sobJobSheetMap.set(String(d.sobNo), jsNo);
                if (jsDate) jobSheetDateMap.set(String(d.sobNo), jsDate);
                if (jsCompDate) jobSheetCompletedDateMap.set(String(d.sobNo), jsCompDate);
              }
            });
            if (js.sobNo && js.sobNo !== '-') {
              sobJobSheetMap.set(String(js.sobNo), jsNo);
              if (jsDate) jobSheetDateMap.set(String(js.sobNo), jsDate);
              if (jsCompDate) jobSheetCompletedDateMap.set(String(js.sobNo), jsCompDate);
            }
          }
        });

        // Populate sobJobCardMap from pendingJobCard
        (pendingJobCard || []).forEach((jc) => {
          const rawJsId = String(jc.jobCardNo?._id || jc.jobCardNo || '').trim();
          const linkedJs = jsDocMap.get(rawJsId);
          if (jc._id) {
            (jc.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                jobCardDocIdMap.set(String(d.sobNo), String(jc._id));
                if (d.artWorkId && !artworkDocIdMap.has(String(d.sobNo))) {
                  artworkDocIdMap.set(String(d.sobNo), String(d.artWorkId?._id || d.artWorkId));
                }
              }
            });
            if (linkedJs) {
              (linkedJs.artWorkDetails || []).forEach((d) => {
                if (d.sobNo && d.sobNo !== '-') {
                  jobCardDocIdMap.set(String(d.sobNo), String(jc._id));
                  if (!jobSheetDocIdMap.has(String(d.sobNo))) {
                    jobSheetDocIdMap.set(String(d.sobNo), String(linkedJs._id));
                  }
                }
              });
            }
          }
          const resolvedJobCardNo =
            linkedJs?.jobCardNo ||
            (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
            (typeof jc.jobCardNo === 'string' && !mongoose.Types.ObjectId.isValid(jc.jobCardNo) ? jc.jobCardNo : null) ||
            (jc._id ? `JC-${jc._id.toString().slice(-6)}` : '-');

          const jcDate = jc.createdAt || jc.updatedAt;
          if (resolvedJobCardNo && resolvedJobCardNo !== '-') {
            (jc.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                sobJobCardMap.set(String(d.sobNo), resolvedJobCardNo);
                if (jcDate) jobCardDateMap.set(String(d.sobNo), jcDate);
              }
            });
            if (linkedJs) {
              (linkedJs.artWorkDetails || []).forEach((d) => {
                if (d.sobNo && d.sobNo !== '-') {
                  sobJobCardMap.set(String(d.sobNo), resolvedJobCardNo);
                  if (jcDate) jobCardDateMap.set(String(d.sobNo), jcDate);
                }
              });
            }
          }
        });

        // Collect candidate SOB numbers and Artwork IDs across all stages to check artwork approval status
        const candidateSobNos = new Set();
        const candidateArtworkIds = new Set();

        const collectSobNo = (raw) => {
          if (!raw) return;
          const str = String(raw).trim();
          if (str && str !== '-') {
            candidateSobNos.add(str);
          }
        };

        const collectArtworkId = (raw) => {
          if (!raw) return;
          const str = String(raw?._id || raw).trim();
          if (mongoose.Types.ObjectId.isValid(str) && /^[0-9a-fA-F]{24}$/.test(str)) {
            candidateArtworkIds.add(str);
          }
        };

        try {
          (existingSobs || []).forEach((s) => collectSobNo(s?.sobNo));
          (pendingSob || []).forEach((s) => collectSobNo(s?.sobNo));
          (pendingArtwork || []).forEach((aw) => {
            collectSobNo(aw?.sobNo);
            collectArtworkId(aw?._id);
          });
          (approvedArtworks || []).forEach((aw) => {
            collectSobNo(aw?.sobNo);
            collectArtworkId(aw?._id);
          });
          [...(pendingJobSheet || []), ...(ungeneratedJobSheets || []), ...Array.from(jsDocMap.values())].forEach((js) => {
            if (!js) return;
            collectSobNo(js.sobNo);
            (js.artWorkDetails || []).forEach((d) => {
              if (!d) return;
              collectSobNo(d.sobNo);
              collectArtworkId(d.artWorkId);
            });
          });
          [...(pendingJobCard || []), ...(completedJobCards || [])].forEach((jc) => {
            if (!jc) return;
            (jc.artWorkDetails || []).forEach((d) => {
              if (!d) return;
              collectSobNo(d.sobNo);
              collectArtworkId(d.artWorkId);
            });
          });
          (pendingDispatch || []).forEach((disp) => {
            if (!disp) return;
            (disp.lines || []).forEach((l) => {
              if (!l) return;
              collectSobNo(l.sobNo);
            });
          });
        } catch (errCollect) {
          logger.error('Error collecting candidate SobNos/ArtworkIds:', errCollect);
        }

        // 3. Execute Batch 2 secondary queries (All candidate SOBs, Artworks, Job Sheets, Job Cards) concurrently in parallel
        const artworkOrConditions = [];
        if (candidateSobNos.size > 0) {
          artworkOrConditions.push({ sobNo: { $in: Array.from(candidateSobNos) } });
        }
        if (candidateArtworkIds.size > 0) {
          artworkOrConditions.push({ _id: { $in: Array.from(candidateArtworkIds) } });
        }

        const missingJsSobs = Array.from(candidateSobNos).filter((s) => !sobJobSheetMap.has(s));
        const missingJcSobs = Array.from(candidateSobNos).filter((s) => !sobJobCardMap.has(s));

        const [allSobs, fetchedArtworks, extraJobSheets, extraJobCards, fetchedDispatches] = await Promise.all([
          candidateSobNos.size > 0
            ? SalesOrderBooking.find({
                sobNo: { $in: Array.from(candidateSobNos) },
                status: { $ne: 2 },
              })
                .select('_id sobNo orderNo poNo orderReceivedId client salesOrderBookingStatus completedAt orderMode paperType gsm createdAt updatedAt date product products totalQuantity')
                .populate('client', 'clientName name')
                .populate('orderMode', 'name')
                .populate('paperType', 'name')
                .populate({
                  path: 'orderReceivedId',
                  select: '_id orderNo poNo date createdAt etc client',
                  populate: { path: 'client', select: 'clientName name' },
                })
                .populate('product', 'productName')
                .populate('products', 'productName')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          artworkOrConditions.length > 0
            ? ArtWork.find({
                status: { $ne: 2 },
                $or: artworkOrConditions,
              })
                .select('sobNo orderNo poNo artWorkStatus versions correctionInformation createdAt updatedAt sendForApproval designerName actualDesignerName orderMode')
                .populate('orderMode', 'name')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          missingJsSobs.length > 0
            ? JobSheetPreparation.find({
                status: { $ne: 2 },
                $or: [
                  { sobNo: { $in: missingJsSobs } },
                  { 'artWorkDetails.sobNo': { $in: missingJsSobs } },
                ],
              })
                .select('_id jobCardNo sobNo artWorkDetails createdAt updatedAt paperType gsm clientName')
                .populate('paperType', 'name')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          missingJcSobs.length > 0
            ? JobCardGenerate.find({
                status: { $ne: 2 },
                'artWorkDetails.sobNo': { $in: missingJcSobs },
              })
                .select('_id jobCardNo artWorkDetails createdAt updatedAt paperType gsm jobCardStatus')
                .populate('paperType', 'name')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),

          candidateSobNos.size > 0
            ? Dispatch.find({
                $or: [{ status: 1 }, { status: '1' }, { status: true }],
                isDeleted: { $ne: true },
                'lines.sobNo': { $in: Array.from(candidateSobNos) },
              })
                .select('_id challanNo lines.sobNo lines.productName dispatchStatus')
                .lean()
                .catch(() => [])
            : Promise.resolve([]),
        ]);

        const dispatchedSobSet = new Set();
        const dispatchedSobProdSet = new Set();
        const recordDispatchedLine = (l) => {
          if (!l) return;
          const sNo = String(l.sobNo || '').trim();
          const pName = String(l.productName || '').trim().toLowerCase();
          if (sNo && sNo !== '-') {
            dispatchedSobSet.add(sNo.toLowerCase());
            if (pName) {
              dispatchedSobProdSet.add(`${sNo.toLowerCase()}:::${pName}`);
            }
          }
        };
        (pendingDispatch || []).forEach((disp) => {
          (disp.lines || []).forEach(recordDispatchedLine);
        });
        (fetchedDispatches || []).forEach((disp) => {
          (disp.lines || []).forEach(recordDispatchedLine);
        });

        (extraJobSheets || []).forEach((js) => {
          const jsNo = js.jobCardNo;
          const jsDate = js.date || js.createdAt;
          const jsCompDate = js.completedAt || js.date || js.createdAt;
          const ptName = js.paperType?.name || (typeof js.paperType === 'string' && !mongoose.Types.ObjectId.isValid(js.paperType) ? js.paperType : null);
          const spec = buildPaperSpec(ptName, js.gsm);

          if (js._id) {
            (js.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                const sKey = String(d.sobNo);
                if (!jobSheetDocIdMap.has(sKey)) jobSheetDocIdMap.set(sKey, String(js._id));
                if (d.artWorkId && !artworkDocIdMap.has(sKey)) {
                  artworkDocIdMap.set(sKey, String(d.artWorkId?._id || d.artWorkId));
                }
              }
            });
            if (js.sobNo && js.sobNo !== '-') {
              const sKey = String(js.sobNo);
              if (!jobSheetDocIdMap.has(sKey)) jobSheetDocIdMap.set(sKey, String(js._id));
            }
          }
          if (jsNo && jsNo !== '-') {
            (js.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                const sKey = String(d.sobNo);
                if (!sobJobSheetMap.has(sKey)) {
                  sobJobSheetMap.set(sKey, jsNo);
                  if (jsDate) jobSheetDateMap.set(sKey, jsDate);
                  if (jsCompDate) jobSheetCompletedDateMap.set(sKey, jsCompDate);
                }
                if (!sobPaperSpecMap.has(sKey) && (ptName || spec)) {
                  sobPaperSpecMap.set(sKey, {
                    paperType: ptName || '-',
                    paperSpec: spec || ptName || '-',
                  });
                }
              }
            });
            if (js.sobNo && js.sobNo !== '-') {
              const sKey = String(js.sobNo);
              if (!sobJobSheetMap.has(sKey)) {
                sobJobSheetMap.set(sKey, jsNo);
                if (jsDate) jobSheetDateMap.set(sKey, jsDate);
                if (jsCompDate) jobSheetCompletedDateMap.set(sKey, jsCompDate);
              }
            }
          }
        });

        const jobCardStatusBySobMap = new Map();
        const jobCardStatusDisplayBySobMap = new Map();

        const recordJobCardStatus = (jc) => {
          if (!jc) return;
          const rawJcStatus = String(jc.jobCardStatus || '').toLowerCase().trim();
          const isJcComplete = ['complete', 'completed', 'done'].includes(rawJcStatus);
          const jcStatus = isJcComplete ? 'complete' : (rawJcStatus || 'pending');
          const jcDisplay = isJcComplete ? 'Completed' : 'Pending';

          const resolvedJobCardNo =
            (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
            (typeof jc.jobCardNo === 'string' && !mongoose.Types.ObjectId.isValid(jc.jobCardNo) ? jc.jobCardNo : null) ||
            (jc._id ? `JC-${jc._id.toString().slice(-6)}` : '-');
          const jcDate = jc.createdAt || jc.updatedAt;

          if (jc._id) {
            (jc.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                const sKey = String(d.sobNo);
                if (!jobCardDocIdMap.has(sKey)) jobCardDocIdMap.set(sKey, String(jc._id));
                if (d.artWorkId && !artworkDocIdMap.has(sKey)) {
                  artworkDocIdMap.set(sKey, String(d.artWorkId?._id || d.artWorkId));
                }
                jobCardStatusBySobMap.set(sKey, jcStatus);
                jobCardStatusDisplayBySobMap.set(sKey, jcDisplay);
              }
            });
          }
          if (resolvedJobCardNo && resolvedJobCardNo !== '-') {
            (jc.artWorkDetails || []).forEach((d) => {
              if (d.sobNo && d.sobNo !== '-') {
                const sKey = String(d.sobNo);
                if (!sobJobCardMap.has(sKey)) {
                  sobJobCardMap.set(sKey, resolvedJobCardNo);
                  if (jcDate) jobCardDateMap.set(sKey, jcDate);
                }
                if (!jobCardStatusBySobMap.has(sKey)) {
                  jobCardStatusBySobMap.set(sKey, jcStatus);
                  jobCardStatusDisplayBySobMap.set(sKey, jcDisplay);
                }
              }
            });
          }
        };

        (pendingJobCard || []).forEach(recordJobCardStatus);
        (completedJobCards || []).forEach(recordJobCardStatus);
        (extraJobCards || []).forEach(recordJobCardStatus);


        // Resolve missing parent OrderReceived records for candidate SOBs
        const missingOrderRecIds = new Set();
        const missingOrderRecNos = new Set();
        (allSobs || []).forEach((s) => {
          const recId = s.orderReceivedId?._id
            ? String(s.orderReceivedId._id)
            : s.orderReceivedId
              ? String(s.orderReceivedId)
              : null;
          if (recId && mongoose.Types.ObjectId.isValid(recId) && !orderPlacedDateByIdMap.has(recId)) {
            missingOrderRecIds.add(recId);
          }
          const rawOrderNo = (s.orderNo && !String(s.orderNo).trim().toUpperCase().startsWith('SOB'))
            ? String(s.orderNo).trim()
            : null;
          if (rawOrderNo && !orderPlacedDateByOrderNoMap.has(rawOrderNo.toLowerCase())) {
            missingOrderRecNos.add(rawOrderNo);
          }
        });

        (pendingDispatch || []).forEach((disp) => {
          const rawOrderNo = (disp.orderNo && !String(disp.orderNo).trim().toUpperCase().startsWith('SOB'))
            ? String(disp.orderNo).trim()
            : null;
          if (rawOrderNo && !orderPlacedDateByOrderNoMap.has(rawOrderNo.toLowerCase())) {
            missingOrderRecNos.add(rawOrderNo);
          }
        });

        const parentOrderOrConditions = [];
        if (missingOrderRecIds.size > 0) {
          parentOrderOrConditions.push({ _id: { $in: Array.from(missingOrderRecIds) } });
        }
        if (missingOrderRecNos.size > 0) {
          parentOrderOrConditions.push({ orderNo: { $in: Array.from(missingOrderRecNos) } });
        }

        if (parentOrderOrConditions.length > 0) {
          try {
            const parentOrders = await OrderReceived.find({
              $or: parentOrderOrConditions,
            })
              .select('_id orderNo poNo etc createdAt date')
              .lean();
            (parentOrders || []).forEach((po) => {
              if (po._id) {
                const poId = String(po._id);
                const poDate = po.date || po.createdAt;
                if (po.orderNo) {
                  orderNoByIdMap.set(poId, po.orderNo);
                  orderPlacedDateByOrderNoMap.set(String(po.orderNo).trim().toLowerCase(), poDate);
                  if (Number(po.etc) > 0) orderEtcByOrderNoMap.set(String(po.orderNo).trim().toLowerCase(), Number(po.etc));
                }
                if (Number(po.etc) > 0) orderEtcByIdMap.set(poId, Number(po.etc));
                if (poDate) orderPlacedDateByIdMap.set(poId, poDate);
              }
            });
          } catch (errPo) {
            // Continue if lookup fails
          }
        }

        (allSobs || []).forEach((s) => {
          if (!s || !s.sobNo || s.sobNo === '-') return;
          const sobKey = String(s.sobNo);
          if (s._id) {
            sobDocIdMap.set(sobKey, String(s._id));
          }
          const recId = s.orderReceivedId?._id
            ? String(s.orderReceivedId._id)
            : s.orderReceivedId
              ? String(s.orderReceivedId)
              : null;
          if (recId) {
            sobOrderReceivedIdMap.set(sobKey, recId);
            if (s._id) orderSobIdMap.set(recId, String(s._id));
          }
          const rawOrderNo = (s.orderNo && !String(s.orderNo).trim().toUpperCase().startsWith('SOB'))
            ? String(s.orderNo).trim()
            : null;
          const parentOrderNo =
            rawOrderNo ||
            (s.orderReceivedId?.orderNo && !String(s.orderReceivedId.orderNo).trim().toUpperCase().startsWith('SOB') ? String(s.orderReceivedId.orderNo).trim() : null) ||
            (recId && orderNoByIdMap.has(recId) ? orderNoByIdMap.get(recId) : null);
          if (parentOrderNo && !sobOrderNoMap.has(sobKey)) {
            sobOrderNoMap.set(sobKey, parentOrderNo);
          }

          const parentOrdDate =
            (s.orderReceivedId?.date) ||
            (recId && orderPlacedDateByIdMap.has(recId) ? orderPlacedDateByIdMap.get(recId) : null) ||
            (parentOrderNo && orderPlacedDateByOrderNoMap.has(parentOrderNo.toLowerCase()) ? orderPlacedDateByOrderNoMap.get(parentOrderNo.toLowerCase()) : null) ||
            (s.orderReceivedId?.createdAt) ||
            s.date ||
            s.createdAt;
          if (parentOrdDate && !sobOrderPlacedDateMap.has(sobKey)) {
            sobOrderPlacedDateMap.set(sobKey, parentOrdDate);
          }

          const parentEtc =
            (Number(s.orderReceivedId?.etc) > 0 ? Number(s.orderReceivedId.etc) : null) ||
            (recId && orderEtcByIdMap.has(recId) ? orderEtcByIdMap.get(recId) : null) ||
            (parentOrderNo && orderEtcByOrderNoMap.has(parentOrderNo.toLowerCase()) ? orderEtcByOrderNoMap.get(parentOrderNo.toLowerCase()) : null);
          if (parentEtc && !sobEtcMap.has(sobKey)) {
            sobEtcMap.set(sobKey, parentEtc);
          }

          const officialProd =
            s.product?.productName ||
            (Array.isArray(s.products) && s.products[0]?.productName) ||
            s.productName ||
            null;
          if (officialProd && !sobOfficialProductMap.has(sobKey.toLowerCase())) {
            sobOfficialProductMap.set(sobKey.toLowerCase(), officialProd.trim());
          }

          const officialClient =
            s.client?.clientName ||
            s.client?.name ||
            (typeof s.client === 'string' && !mongoose.Types.ObjectId.isValid(s.client) ? s.client : null) ||
            s.orderReceivedId?.client?.clientName ||
            s.orderReceivedId?.client?.name ||
            null;
          if (officialClient && !sobClientMap.has(sobKey.toLowerCase())) {
            sobClientMap.set(sobKey.toLowerCase(), officialClient.trim());
          }

          if (s.date || s.createdAt) {
            if (!sobDateMap.has(sobKey)) sobDateMap.set(sobKey, s.date || s.createdAt);
          }
          const statusStr = String(s.salesOrderBookingStatus || '').toLowerCase().trim();
          const isDone = ['complete', 'completed', 'done'].includes(statusStr);
          if (!sobStatusMap.has(sobKey) || isDone) {
            sobStatusMap.set(sobKey, isDone);
          }
          if (isDone) {
            const compDate = s.completedAt || s.date || s.createdAt;
            sobCompletedDateMap.set(sobKey, compDate);
          }
          const modeName = s.orderMode?.name || (typeof s.orderMode === 'string' ? s.orderMode : null);
          if (modeName && !sobOrderModeMap.has(sobKey)) {
            sobOrderModeMap.set(sobKey, modeName);
          }
          const ptName = s.paperType?.name || (typeof s.paperType === 'string' && !mongoose.Types.ObjectId.isValid(s.paperType) ? s.paperType : null);
          const spec = buildPaperSpec(ptName, s.gsm);
          if ((ptName || spec) && !sobPaperSpecMap.has(sobKey)) {
            sobPaperSpecMap.set(sobKey, {
              paperType: ptName || '-',
              paperSpec: spec || ptName || '-',
            });
          }
        });

        const artworkStatusMap = new Map();
        const artworkRawStatusMap = new Map();
        const artworkCompletedDateMap = new Map();

        // Unapproved artworks from pendingArtwork are not approved
        (pendingArtwork || []).forEach((aw) => {
          const rawStatus = (aw.artWorkStatus || 'pending').toLowerCase().trim();
          const isApproved = ['approved', 'Approved'].includes(aw.artWorkStatus);
          const awDate = aw.createdAt || aw.date || aw.updatedAt;
          if (aw._id) {
            artworkStatusMap.set(String(aw._id), isApproved);
            artworkRawStatusMap.set(String(aw._id), rawStatus);
            if (awDate) artworkDateMap.set(String(aw._id), awDate);
          }
          if (aw.sobNo && aw.sobNo !== '-') {
            const sobStr = String(aw.sobNo);
            artworkStatusMap.set(sobStr, isApproved);
            artworkRawStatusMap.set(sobStr, rawStatus);
            if (awDate) artworkDateMap.set(sobStr, awDate);
            const awOrder = (aw.orderNo && !String(aw.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(aw.orderNo).trim() : null;
            if (awOrder && !sobOrderNoMap.has(sobStr)) {
              sobOrderNoMap.set(sobStr, awOrder);
            }
          }
        });

        (fetchedArtworks || []).forEach((aw) => {
          if (aw.sobNo && aw.sobNo !== '-') {
            const sobStr = String(aw.sobNo);
            const awOrder = (aw.orderNo && !String(aw.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(aw.orderNo).trim() : null;
            if (awOrder && !sobOrderNoMap.has(sobStr)) {
              sobOrderNoMap.set(sobStr, awOrder);
            }
          }
          const rawStatus = (aw.artWorkStatus || 'pending').toLowerCase().trim();
          const isApproved = rawStatus === 'approved';
          let approvedDate = null;
          if (isApproved) {
            if (Array.isArray(aw.versions) && aw.versions.length > 0) {
              for (let i = aw.versions.length - 1; i >= 0; i--) {
                const v = aw.versions[i];
                if (['approve', 'approved'].includes(String(v?.clientDecision || '').toLowerCase().trim()) && (v.decisionAt || v.date || v.createdAt)) {
                  approvedDate = v.decisionAt || v.date || v.createdAt;
                  break;
                }
              }
            }
            if (!approvedDate && aw.correctionInformation?.receivedApprovalDate) {
              approvedDate = aw.correctionInformation.receivedApprovalDate;
            }
            if (!approvedDate) {
              approvedDate = aw.completedAt || aw.date || aw.createdAt;
            }
          }

          const awDate = aw.createdAt || aw.date;
          if (aw._id) {
            artworkStatusMap.set(String(aw._id), isApproved);
            artworkRawStatusMap.set(String(aw._id), rawStatus);
            if (approvedDate) artworkCompletedDateMap.set(String(aw._id), approvedDate);
            if (awDate) artworkDateMap.set(String(aw._id), awDate);
          }
          if (aw.sobNo && aw.sobNo !== '-') {
            const sobKey = String(aw.sobNo);
            const prev = artworkStatusMap.get(sobKey);
            if (prev !== true || isApproved) {
              artworkStatusMap.set(sobKey, isApproved);
              artworkRawStatusMap.set(sobKey, rawStatus);
              if (approvedDate) artworkCompletedDateMap.set(sobKey, approvedDate);
            }
            if (awDate && !artworkDateMap.has(sobKey)) {
              artworkDateMap.set(sobKey, awDate);
            }
            if (aw._id && !artworkDocIdMap.has(sobKey)) {
              artworkDocIdMap.set(sobKey, String(aw._id));
            }
          }
        });

        // Helper: extract designer name safely
        const extractDesignerName = (aw) => {
          if (!aw) return null;
          const candidates = [
            aw.sendForApproval?.designerName,
            aw.designerName,
            aw.actualDesignerName,
            Array.isArray(aw.versions) && aw.versions.length > 0
              ? aw.versions[aw.versions.length - 1]?.designerName
              : null,
          ];
          for (const d of candidates) {
            if (!d) continue;
            const str = String(d._id || d).trim();
            if (userNameMap.has(str)) {
              const resolved = userNameMap.get(str);
              if (resolved) return resolved;
            }
            if (typeof d === 'string' && !/^[0-9a-fA-F]{24}$/.test(d) && d !== '-') {
              return d;
            }
            if (typeof d === 'object' && (d.name || d.userName)) {
              return d.name || d.userName;
            }
          }
          return null;
        };

        // Helper: extract client approval signature from Artwork document
        const extractClientSignature = (aw) => {
          if (!aw || !Array.isArray(aw.versions) || aw.versions.length === 0) return null;
          for (let i = aw.versions.length - 1; i >= 0; i--) {
            const v = aw.versions[i];
            if (
              v &&
              v.clientName &&
              typeof v.clientName === 'string' &&
              ['Approve', 'Approved'].includes(v.clientDecision)
            ) {
              const trimmed = v.clientName.trim();
              if (trimmed && trimmed !== '-') return trimmed;
            }
          }
          for (let i = aw.versions.length - 1; i >= 0; i--) {
            const v = aw.versions[i];
            if (v && v.clientName && typeof v.clientName === 'string') {
              const trimmed = v.clientName.trim();
              if (trimmed && trimmed !== '-') return trimmed;
            }
          }
          return null;
        };

        // Populate designer and signature maps from pendingArtwork and fetchedArtworks
        [...(pendingArtwork || []), ...(fetchedArtworks || [])].forEach((a) => {
          const modeName = a.orderMode?.name || (typeof a.orderMode === 'string' ? a.orderMode : null);
          if (a.sobNo && a.sobNo !== '-' && modeName && !sobOrderModeMap.has(String(a.sobNo))) {
            sobOrderModeMap.set(String(a.sobNo), modeName);
          }
          const dName = extractDesignerName(a);
          if (a.sobNo && a.sobNo !== '-' && dName && !sobDesignerMap.has(String(a.sobNo))) {
            sobDesignerMap.set(String(a.sobNo), dName);
          }
          const sig = extractClientSignature(a);
          if (a.sobNo && a.sobNo !== '-' && sig && !sobSignatureMap.has(String(a.sobNo))) {
            sobSignatureMap.set(String(a.sobNo), sig);
          }
        });

        const buildProductsList = (details, defaultClient, defaultJsId, defaultJcId, defaultCreatedAt) => {
          if (!Array.isArray(details) || details.length === 0) return null;
          return details.map((d) => {
            const dSob = d.sobNo && d.sobNo !== '-' ? String(d.sobNo).trim() : null;
            const dProdName = d.productName || d.product?.productName || 'Product';
            const dProdCode = getProductNumber(d.product || d.productId, dProdName);
            const dAwId = d.artWorkId ? String(d.artWorkId?._id || d.artWorkId) : (dSob ? (artworkDocIdMap.get(dSob) || null) : null);
            const dSobId = dSob ? (sobDocIdMap.get(dSob) || null) : null;
            const dRecId = dSob ? (sobOrderReceivedIdMap.get(dSob) || null) : null;
            const dJsId = defaultJsId || (dSob ? (jobSheetDocIdMap.get(dSob) || null) : null);
            const dJcId = defaultJcId || (dSob ? (jobCardDocIdMap.get(dSob) || null) : null);

            const isAwDone = (dAwId && artworkStatusMap.has(dAwId))
              ? (artworkStatusMap.get(dAwId) === true)
              : (dSob && artworkStatusMap.has(dSob))
                ? (artworkStatusMap.get(dSob) === true)
                : (d.artWorkStatus ? String(d.artWorkStatus).toLowerCase().trim() === 'approved' : false);

            const awStatus = (dAwId && artworkRawStatusMap.has(dAwId))
              ? artworkRawStatusMap.get(dAwId)
              : (dSob && artworkRawStatusMap.has(dSob))
                ? artworkRawStatusMap.get(dSob)
                : (isAwDone ? 'approved' : 'pending');

            const isSobDone = dSob ? (sobStatusMap.get(dSob) === true) : true;
            const sobDate = dSob ? (sobDateMap.get(dSob) || null) : null;
            const sobCompDate = dSob ? (sobCompletedDateMap.get(dSob) || null) : null;
            const awDate = dSob ? (artworkDateMap.get(dSob) || null) : null;
            const awCompDate = (dAwId && artworkCompletedDateMap.has(dAwId))
              ? artworkCompletedDateMap.get(dAwId)
              : (dSob ? (artworkCompletedDateMap.get(dSob) || null) : null);
            const ordDate = dSob ? (sobOrderPlacedDateMap.get(dSob) || null) : defaultCreatedAt;

            return {
              productName: dProdName,
              productCode: dProdCode,
              sobNo: dSob || '-',
              qty: Number(d.orderQuantity || d.productionQty || 0),
              client: d.clientName || defaultClient || '-',
              artworkStatus: awStatus,
              isArtworkCompleted: isAwDone,
              isSobCompleted: isSobDone,
              stageDates: {
                orderReceived: ordDate,
                orderReceivedEnd: ordDate,
                sob: sobDate,
                sobCompleted: sobCompDate,
                artwork: awDate,
                artworkCompleted: awCompDate,
              },
              stageIds: {
                1: dRecId,
                2: dSobId,
                3: dAwId,
                4: dJsId,
                5: dJcId,
                6: null,
              },
            };
          });
        };

        // Helper: format standardized row across all stages
        const formatRow = (doc, stageName, stageStep, options = {}) => {
          const hasChallan = Boolean(options.challanNo && options.challanNo !== '-');
          const isFromDispatchCollection = stageStep === 6 && (Boolean(options.dispatchId) || hasChallan || options.isDispatched === true);
          const isDispatchCompleted = stageStep === 6 && (
            options.status === 'Done' ||
            options.status === 'Completed' ||
            isFromDispatchCollection ||
            ['complete', 'completed', 'done', 'closed'].includes(String(options.dispatchStatus || '').trim().toLowerCase())
          );
          const isDispatched = isDispatchCompleted;
          const finishTime = isDispatched
            ? new Date(options.dispatchDate || options.stageDate || doc.challanDate || doc.date || doc.createdAt).getTime()
            : now;

          const orderPlacedTime = new Date(
            options.orderPlacedDate ||
            getFromSobMap(sobOrderPlacedDateMap) ||
            doc.date ||
            doc.createdAt
          ).getTime();
          const effectiveOrderEnd = isDispatched && !isNaN(finishTime) && finishTime > 0 ? finishTime : now;
          const diffOrderMs = Math.max(0, effectiveOrderEnd - (isNaN(orderPlacedTime) ? effectiveOrderEnd : orderPlacedTime));
          const orderAgeDays = Math.max(1, Math.ceil(diffOrderMs / (24 * 60 * 60 * 1000)));
          const daysElapsed = orderAgeDays === 1 ? '1 day' : `${orderAgeDays} days`;

          const etcDays = Number(options.etc || doc.etc) > 0 ? Number(options.etc || doc.etc) : 15;

          const daysLeft = etcDays - orderAgeDays;

          let status = 'On Track';
          if (isDispatchCompleted || options.status === 'Done') {
            status = 'Done';
          } else if (options.status) {
            status = options.status;
          } else if (orderAgeDays > etcDays) {
            status = 'Overdue';
          } else if (daysLeft <= 2) {
            status = 'At Risk';
          } else {
            status = 'On Track';
          }

          const stageTime = new Date(options.stageDate || doc.createdAt || doc.date).getTime();
          const diffStageMs = Math.max(0, now - (isNaN(stageTime) ? now : stageTime));
          const stageDays = Math.max(1, Math.ceil(diffStageMs / (24 * 60 * 60 * 1000)));
          const daysInStage = isDispatchCompleted
            ? 'Done'
            : (stageDays === 1 ? '1 day' : `${stageDays} days`);

          // Due Date: Exactly ETC days (default 15) after order received date
          const rawDueDate = !isNaN(orderPlacedTime) && orderPlacedTime > 0
            ? new Date(orderPlacedTime + etcDays * 24 * 60 * 60 * 1000)
            : (options.dueDate ? new Date(options.dueDate) : null);
          let dueDate = '-';
          if (rawDueDate) {
            const d = new Date(rawDueDate);
            if (!isNaN(d.getTime())) {
              const day = String(d.getDate()).padStart(2, '0');
              const month = String(d.getMonth() + 1).padStart(2, '0');
              const year = d.getFullYear();
              dueDate = `${day}-${month}-${year}`;
            }
          }

          const rawSob = options.sobNo || doc.sobNo || null;
          let exactSobNo = '-';
          if (Array.isArray(rawSob)) {
            const list = [...new Set(rawSob.map((s) => String(s || '').trim()).filter((s) => s && s !== '-'))];
            exactSobNo = list.length > 0 ? list.join(', ') : '-';
          } else if (rawSob && String(rawSob).trim() !== '' && String(rawSob).trim() !== '-') {
            exactSobNo = String(rawSob).trim();
          }

          const candidateSobs = exactSobNo !== '-'
            ? exactSobNo.split(',').map((s) => s.trim()).filter((s) => s && s !== '-')
            : [];
          const getFromSobMap = (map) => {
            if (!map) return null;
            for (const s of candidateSobs) {
              if (map.has(s)) return map.get(s);
            }
            return null;
          };

          const validSob = candidateSobs[0] || null;

          const resolvedOrderReceivedId =
            options.orderReceivedId ||
            (stageStep === 1 ? String(doc._id) : null) ||
            getFromSobMap(sobOrderReceivedIdMap) ||
            null;

          const resolvedSobId =
            options.sobId ||
            (stageStep === 2 ? String(doc._id) : null) ||
            getFromSobMap(sobDocIdMap) ||
            (resolvedOrderReceivedId ? orderSobIdMap.get(String(resolvedOrderReceivedId)) : null) ||
            null;

          const resolvedArtworkId =
            options.artworkId ||
            (stageStep === 3 ? String(doc._id) : null) ||
            getFromSobMap(artworkDocIdMap) ||
            null;

          const resolvedJobSheetId =
            options.jobSheetId ||
            (stageStep === 4 ? String(doc._id) : null) ||
            getFromSobMap(jobSheetDocIdMap) ||
            null;

          const resolvedJobCardId =
            options.jobCardId ||
            (stageStep === 5 ? String(doc._id) : null) ||
            getFromSobMap(jobCardDocIdMap) ||
            null;

          const resolvedDispatchId =
            options.dispatchId ||
            (stageStep === 6 ? String(doc._id) : null) ||
            null;

          const stageIds = {
            1: resolvedOrderReceivedId,
            2: resolvedSobId,
            3: resolvedArtworkId,
            4: resolvedJobSheetId,
            5: resolvedJobCardId,
            6: resolvedDispatchId,
          };

          let isArtworkCompleted = false;
          let artworkCompletedDate = null;
          let resolvedArtworkStatus = options.artworkStatus || null;

          if (options.isArtworkCompleted !== undefined) {
            isArtworkCompleted = options.isArtworkCompleted === true;
            artworkCompletedDate = options.artworkCompletedDate || (isArtworkCompleted ? ((resolvedArtworkId && artworkCompletedDateMap.has(String(resolvedArtworkId))) ? artworkCompletedDateMap.get(String(resolvedArtworkId)) : (getFromSobMap(artworkCompletedDateMap) || null)) : null);
          } else if (stageStep === 3) {
            isArtworkCompleted = false;
          } else {
            if (resolvedArtworkId && artworkStatusMap.has(String(resolvedArtworkId))) {
              isArtworkCompleted = artworkStatusMap.get(String(resolvedArtworkId)) === true;
              artworkCompletedDate = artworkCompletedDateMap.get(String(resolvedArtworkId)) || null;
            } else if (getFromSobMap(artworkStatusMap) !== null) {
              isArtworkCompleted = getFromSobMap(artworkStatusMap) === true;
              artworkCompletedDate = getFromSobMap(artworkCompletedDateMap) || null;
            }
          }

          if (!resolvedArtworkStatus) {
            if (resolvedArtworkId && artworkRawStatusMap.has(String(resolvedArtworkId))) {
              resolvedArtworkStatus = artworkRawStatusMap.get(String(resolvedArtworkId));
            } else if (getFromSobMap(artworkRawStatusMap)) {
              resolvedArtworkStatus = getFromSobMap(artworkRawStatusMap);
            } else {
              resolvedArtworkStatus = isArtworkCompleted ? 'approved' : 'pending';
            }
          }

          let isSobCompleted = false;
          let sobCompletedDate = options.sobCompletedDate || null;
          if (options.isSobCompleted === true) {
            isSobCompleted = true;
            if (!sobCompletedDate) {
              sobCompletedDate = getFromSobMap(sobCompletedDateMap) || options.sobDate || null;
            }
          } else if (stageStep === 2) {
            isSobCompleted = false;
          } else if (getFromSobMap(sobStatusMap) !== null) {
            isSobCompleted = getFromSobMap(sobStatusMap) === true;
            if (isSobCompleted && !sobCompletedDate) {
              sobCompletedDate = getFromSobMap(sobCompletedDateMap) || options.sobDate || null;
            }
          }

          const resolvedArtworkDate =
            options.artworkDate ||
            (stageStep === 3 ? (doc.createdAt || doc.date) : null) ||
            getFromSobMap(artworkDateMap) ||
            (resolvedArtworkId ? artworkDateMap.get(String(resolvedArtworkId)) : null) ||
            null;

          const rawCandidateOrderId = options.orderId || doc.orderNo || '-';
          let cleanOrderId = (rawCandidateOrderId && !String(rawCandidateOrderId).trim().toUpperCase().startsWith('SOB'))
            ? String(rawCandidateOrderId).trim()
            : '-';
          if (cleanOrderId === '-' || !cleanOrderId) {
            cleanOrderId = getFromSobMap(sobOrderNoMap) || '-';
          }

          return {
            id: doc._id,
            stageIds,
            orderNo: cleanOrderId,
            productName: options.productName || 'Product',
            productNames: options.productNames || null,
            productCode: options.productCode || '-',
            client: options.client || '-',
            orderId: cleanOrderId,
            sobNo: options.sobNo || doc.sobNo || '-',
            products: options.products || null,
            orderMode: options.orderMode || (doc.orderMode?.name || (typeof doc.orderMode === 'string' ? doc.orderMode : '-')),
            designer: options.designer || '-',
            signature: options.signature || '-',
            jobSheetNo: options.jobSheetNo || '-',
            jobCardNo: options.jobCardNo || '-',
            challanNo: options.challanNo || '-',
            dispatchStatus: options.dispatchStatus || '-',
            dispatchStatusDisplay: options.dispatchStatusDisplay || options.dispatchStatus || '-',
            paperType: options.paperType || '-',
            paperSpec: options.paperSpec || '-',
            qty: options.qty || 0,
            currentStage: stageName,
            stageProgress: {
              step: stageStep,
              total: 6,
              isDone: isDispatchCompleted,
            },
            isSobCompleted,
            isArtworkCompleted,
            artworkStatus: resolvedArtworkStatus || (isArtworkCompleted ? 'approved' : 'pending'),
            artworkCompletedDate: artworkCompletedDate ? new Date(artworkCompletedDate).toISOString() : null,
            stageDates: {
              orderReceived: !isNaN(orderPlacedTime) && orderPlacedTime > 0 ? new Date(orderPlacedTime).toISOString() : null,
              sob: options.sobDate ? new Date(options.sobDate).toISOString() : null,
              sobCompleted: sobCompletedDate ? new Date(sobCompletedDate).toISOString() : null,
              artwork: resolvedArtworkDate ? new Date(resolvedArtworkDate).toISOString() : null,
              artworkCompleted: artworkCompletedDate ? new Date(artworkCompletedDate).toISOString() : null,
              jobSheet: options.jobSheetDate ? new Date(options.jobSheetDate).toISOString() : null,
              jobSheetCompleted: (options.jobSheetCompletedDate || (stageStep > 4 ? (getFromSobMap(jobSheetCompletedDateMap) || null) : null))
                ? new Date(options.jobSheetCompletedDate || (stageStep > 4 ? (getFromSobMap(jobSheetCompletedDateMap) || null) : null)).toISOString()
                : null,
              jobCard: options.jobCardDate ? new Date(options.jobCardDate).toISOString() : null,
              dispatch: options.dispatchDate ? new Date(options.dispatchDate).toISOString() : null,
            },
            daysInStage,
            daysElapsed,
            dueDate,
            status,
            stageDate: new Date(stageTime).toISOString(),
            orderPlacedDate: new Date(orderPlacedTime).toISOString(),
            orderAgeDays,
            createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
            isJobSheetGenerated: options.isJobSheetGenerated !== undefined ? options.isJobSheetGenerated : (stageStep >= 4 && options.jobSheetId ? true : (stageStep >= 4 ? false : true)),
            jobSheetStatus: options.jobSheetStatus || (stageStep < 4 ? 'upcoming' : (options.isJobSheetGenerated === false ? 'pending_creation' : 'pending')),
            jobSheetStatusDisplay: options.jobSheetStatusDisplay || (stageStep < 4 ? 'Pending' : (options.isJobSheetGenerated === false ? 'Not Generated' : 'In Progress')),
            isJobCardGenerated: options.isJobCardGenerated !== undefined ? options.isJobCardGenerated : (stageStep >= 5 && options.jobCardId ? true : false),
            jobCardStatus: options.jobCardStatus || (stageStep < 5 ? 'upcoming' : (options.isJobCardGenerated === false ? 'pending_generation' : 'pending')),
            jobCardStatusDisplay: options.jobCardStatusDisplay || (stageStep < 5 ? 'Pending' : (options.isJobCardGenerated === false ? 'Not Generated' : 'In Progress')),
          };
        };

        allProducts = [];

        // 1. Stage 1: Order Received (pending)
        (pendingOrderReceived || []).forEach((order, idx) => {
          const pName =
            order.product?.productName ||
            (Array.isArray(order.products) && order.products[0]?.productName) ||
            'Product';
          const pCode = getProductNumber(
            order.product || (Array.isArray(order.products) && order.products[0]) || (Array.isArray(order.batches) && order.batches[0]?.productId),
            pName
          );
          const client = order.client?.clientName || '-';
          const orderId = order.orderNo || `ORD-${idx + 1}`;
          const rawSob = orderSobMap.get(String(order._id));
          let exactSobNo = '-';
          if (Array.isArray(rawSob)) {
            const list = [...new Set(rawSob.map((s) => String(s || '').trim()).filter((s) => s && s !== '-'))];
            exactSobNo = list.length > 0 ? list.join(', ') : '-';
          } else if (rawSob && String(rawSob).trim() !== '' && String(rawSob).trim() !== '-') {
            exactSobNo = String(rawSob).trim();
          }
          const orderMode = order.orderMode?.name || (typeof order.orderMode === 'string' ? order.orderMode : '-');
          const qty =
            order.totalQuantity ||
            (Array.isArray(order.batches) && order.batches.reduce((s, b) => s + Number(b.qty || 0), 0)) ||
            0;
          const ordPaper = orderPaperSpecMap.get(String(order._id));

          allProducts.push(
            formatRow(order, 'Order Received', 1, {
              orderReceivedId: String(order._id),
              productName: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              orderMode,
              designer: '-',
              signature: (exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || '-') : '-',
              jobSheetNo: (exactSobNo && exactSobNo !== '-') ? (sobJobSheetMap.get(String(exactSobNo)) || '-') : '-',
              jobCardNo: (exactSobNo && exactSobNo !== '-') ? (sobJobCardMap.get(String(exactSobNo)) || '-') : '-',
              paperType: ordPaper?.paperType || order.paperType?.name || '-',
              paperSpec: ordPaper?.paperSpec || buildPaperSpec(order.paperType?.name, order.gsm) || '-',
              qty,
              stageDate: order.date || order.createdAt,
              orderPlacedDate: order.date || order.createdAt,
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: (exactSobNo && exactSobNo !== '-') ? (jobSheetDateMap.get(String(exactSobNo)) || null) : null,
              jobCardDate: (exactSobNo && exactSobNo !== '-') ? (jobCardDateMap.get(String(exactSobNo)) || null) : null,
              dueDate: order.expectedDeliveryDate || order.deliveryDate,
              etc: order.etc,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : false,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: (exactSobNo && exactSobNo !== '-') ? (artworkStatusMap.get(String(exactSobNo)) === true) : false,
              artworkCompletedDate: (exactSobNo && exactSobNo !== '-') ? (artworkCompletedDateMap.get(String(exactSobNo)) || null) : null,
              artworkStatus: (exactSobNo && exactSobNo !== '-') ? (artworkRawStatusMap.get(String(exactSobNo)) || 'pending') : 'pending',
            })
          );
        });

        // 2. Stage 2: SOB (pending)
        (pendingSob || []).forEach((sob, idx) => {
          const pName =
            sob.product?.productName ||
            (Array.isArray(sob.products) && sob.products[0]?.productName) ||
            'Product';
          const pCode = getProductNumber(
            sob.product || (Array.isArray(sob.products) && sob.products[0]) || (Array.isArray(sob.batches) && sob.batches[0]?.productId),
            pName
          );
          const client = sob.client?.clientName || '-';
          const exactSobNo = sob.sobNo || '-';
          const rawSobOrderNo = (sob.orderNo && !String(sob.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(sob.orderNo).trim() : null;
          const parentOrderNo =
            rawSobOrderNo ||
            (sob.orderReceivedId?.orderNo && !String(sob.orderReceivedId.orderNo).trim().toUpperCase().startsWith('SOB') ? String(sob.orderReceivedId.orderNo).trim() : null) ||
            (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null);
          const orderId = parentOrderNo || '-';
          const orderMode = sob.orderMode?.name || (typeof sob.orderMode === 'string' ? sob.orderMode : '-');
          const designer = (exactSobNo && exactSobNo !== '-') ? (sobDesignerMap.get(String(exactSobNo)) || '-') : '-';
          const qty =
            sob.totalQuantity ||
            (Array.isArray(sob.batches) && sob.batches.reduce((s, b) => s + Number(b.qty || 0), 0)) ||
            0;
          const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;

          allProducts.push(
            formatRow(sob, 'SOB', 2, {
              orderReceivedId: sob.orderReceivedId?._id ? String(sob.orderReceivedId._id) : (sob.orderReceivedId ? String(sob.orderReceivedId) : null),
              sobId: String(sob._id),
              productName: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              orderMode,
              designer,
              signature: (exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || '-') : '-',
              jobSheetNo: (exactSobNo && exactSobNo !== '-') ? (sobJobSheetMap.get(String(exactSobNo)) || '-') : '-',
              jobCardNo: (exactSobNo && exactSobNo !== '-') ? (sobJobCardMap.get(String(exactSobNo)) || '-') : '-',
              paperType: sobPaper?.paperType || sob.paperType?.name || '-',
              paperSpec: sobPaper?.paperSpec || buildPaperSpec(sob.paperType?.name, sob.gsm) || '-',
              qty,
              stageDate: sob.date || sob.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (sob.date || sob.createdAt),
              sobDate: sob.date || sob.createdAt,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: (exactSobNo && exactSobNo !== '-') ? (jobSheetDateMap.get(String(exactSobNo)) || null) : null,
              jobCardDate: (exactSobNo && exactSobNo !== '-') ? (jobCardDateMap.get(String(exactSobNo)) || null) : null,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: false,
              isArtworkCompleted: (exactSobNo && exactSobNo !== '-') ? (artworkStatusMap.get(String(exactSobNo)) === true) : false,
              artworkCompletedDate: (exactSobNo && exactSobNo !== '-') ? (artworkCompletedDateMap.get(String(exactSobNo)) || null) : null,
              artworkStatus: (exactSobNo && exactSobNo !== '-') ? (artworkRawStatusMap.get(String(exactSobNo)) || 'pending') : 'pending',
            })
          );
        });

        // 3. Stage 3: Artwork (pending)
        (pendingArtwork || []).forEach((aw, idx) => {
          const pName = aw.product?.productName || 'Product';
          const pCode = getProductNumber(aw.product, pName);
          const client = aw.client?.clientName || '-';
          const exactSobNo = aw.sobNo || '-';
          const rawAwOrderNo = (aw.orderNo && !String(aw.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(aw.orderNo).trim() : null;
          const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawAwOrderNo;
          const orderId = parentOrderNo || '-';
          const orderMode =
            aw.orderMode?.name ||
            (exactSobNo && exactSobNo !== '-' ? sobOrderModeMap.get(String(exactSobNo)) : null) ||
            (typeof aw.orderMode === 'string' ? aw.orderMode : '-');
          const designer =
            extractDesignerName(aw) ||
            (exactSobNo && exactSobNo !== '-' ? sobDesignerMap.get(String(exactSobNo)) : null) ||
            '-';
          const signature =
            extractClientSignature(aw) ||
            (exactSobNo && exactSobNo !== '-' ? sobSignatureMap.get(String(exactSobNo)) : null) ||
            '-';
          const qty = aw.totalQuantity || 0;
          const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;

          allProducts.push(
            formatRow(aw, 'Artwork', 3, {
              artworkId: String(aw._id),
              productName: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              orderMode,
              designer,
              signature,
              jobSheetNo: (exactSobNo && exactSobNo !== '-') ? (sobJobSheetMap.get(String(exactSobNo)) || '-') : '-',
              jobCardNo: (exactSobNo && exactSobNo !== '-') ? (sobJobCardMap.get(String(exactSobNo)) || '-') : '-',
              paperType: sobPaper?.paperType || '-',
              paperSpec: sobPaper?.paperSpec || '-',
              qty,
              stageDate: aw.date || aw.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (aw.date || aw.createdAt),
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: aw.date || aw.createdAt,
              jobSheetDate: (exactSobNo && exactSobNo !== '-') ? (jobSheetDateMap.get(String(exactSobNo)) || null) : null,
              jobCardDate: (exactSobNo && exactSobNo !== '-') ? (jobCardDateMap.get(String(exactSobNo)) || null) : null,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : false,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: (aw.artWorkStatus ? String(aw.artWorkStatus).toLowerCase().trim() === 'approved' : false),
              artworkStatus: (aw.artWorkStatus ? String(aw.artWorkStatus).toLowerCase().trim() : 'pending'),
            })
          );
        });
        // 4. Stage 4: Job Sheet (pending) - 1 row per product / SOB
        (pendingJobSheet || []).forEach((js, idx) => {
          const allDetails = Array.isArray(js.artWorkDetails) ? js.artWorkDetails : [];

          // Group details by distinct (sobNo + productName)
          const itemMap = new Map();
          allDetails.forEach((d) => {
            const pName = (d.productName || 'Product').trim();
            const sNo = (d.sobNo || js.sobNo || '').trim() || '-';
            const itemKey = `${sNo}:::${pName}`;
            if (!itemMap.has(itemKey)) {
              itemMap.set(itemKey, {
                productName: pName,
                sobNo: sNo,
                details: [d],
                qty: Number(d.orderQuantity || d.productionQty || 0),
              });
            } else {
              const existing = itemMap.get(itemKey);
              existing.details.push(d);
              existing.qty += Number(d.orderQuantity || d.productionQty || 0);
            }
          });

          const itemsToProcess = itemMap.size > 0
            ? Array.from(itemMap.values())
            : [{
                productName: js.productName || 'Job Sheet',
                sobNo: (js.sobNo || '').trim() || '-',
                details: [],
                qty: Number(js.jobSheetQuantity || 0),
              }];

          const rawJsJobSheetNo = js.jobCardNo || '-';

          itemsToProcess.forEach((item, itemIdx) => {
            const detail = item.details[0] || {};
            const exactSobNo = item.sobNo;
            const pName = item.productName;
            const client = detail.clientName || js.clientName || '-';

            const stageJobSheetNo = rawJsJobSheetNo !== '-'
              ? rawJsJobSheetNo
              : ((exactSobNo && exactSobNo !== '-') ? (sobJobSheetMap.get(String(exactSobNo)) || '-') : '-');
            const stageJobCardNo = (exactSobNo && exactSobNo !== '-') ? (sobJobCardMap.get(String(exactSobNo)) || '-') : '-';

            // If a dispatch exists for this product/SOB, do not show it in the Job Sheet stage
            const cleanSob = exactSobNo && exactSobNo !== '-' ? String(exactSobNo).trim().toLowerCase() : null;
            const cleanProd = pName ? String(pName).trim().toLowerCase() : null;
            const isDispatched =
              (cleanSob && dispatchedSobSet.has(cleanSob)) ||
              (cleanSob && cleanProd && dispatchedSobProdSet.has(`${cleanSob}:::${cleanProd}`)) ||
              (Array.isArray(item.details) &&
                item.details.some((d) => {
                  const dSob = d.sobNo && d.sobNo !== '-' ? String(d.sobNo).trim().toLowerCase() : null;
                  const dProd = d.productName ? String(d.productName).trim().toLowerCase() : cleanProd;
                  return (dSob && dispatchedSobSet.has(dSob)) || (dSob && dProd && dispatchedSobProdSet.has(`${dSob}:::${dProd}`));
                }));

            if (isDispatched) {
              return;
            }

            const pCode = getProductNumber(detail.product || detail.artWorkId?.product, pName);
            const rawDetailOrderNo = (detail.orderNo && !String(detail.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(detail.orderNo).trim() : null;
            const rawJsOrderNo = (js.orderNo && !String(js.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(js.orderNo).trim() : null;
            const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawDetailOrderNo || rawJsOrderNo;
            const orderId = parentOrderNo || '-';
            const orderMode = (exactSobNo && exactSobNo !== '-') ? (sobOrderModeMap.get(String(exactSobNo)) || '-') : '-';
            const designer =
              (detail.artWorkId && typeof detail.artWorkId === 'object' ? extractDesignerName(detail.artWorkId) : null) ||
              detail.designer ||
              ((exactSobNo && exactSobNo !== '-') ? (sobDesignerMap.get(String(exactSobNo)) || null) : null) ||
              '-';
            const signature =
              (detail.artWorkId && typeof detail.artWorkId === 'object' ? extractClientSignature(detail.artWorkId) : null) ||
              ((exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || null) : null) ||
              '-';
            const qty = item.qty || Number(js.jobSheetQuantity || 0);

            const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;
            const jsPt = js.paperType?.name || detail.paper || (typeof js.paperType === 'string' && !mongoose.Types.ObjectId.isValid(js.paperType) ? js.paperType : null);
            const jsGsm = detail.gsm || js.gsm;
            const fallbackSpec = buildPaperSpec(jsPt, jsGsm);

            const awIdStr = detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : null;
            const isAwDone = (awIdStr && artworkStatusMap.has(awIdStr))
              ? (artworkStatusMap.get(awIdStr) === true)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkStatusMap.get(String(exactSobNo)) === true)
                : (detail.artWorkStatus ? String(detail.artWorkStatus).toLowerCase().trim() === 'approved' : false);
            const awCompDate = (awIdStr && artworkCompletedDateMap.has(awIdStr))
              ? artworkCompletedDateMap.get(awIdStr)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkCompletedDateMap.get(String(exactSobNo)) || null)
                : null;

            const products = buildProductsList(item.details.length > 0 ? item.details : [detail], client, String(js._id), null, js.createdAt);

            const row = formatRow(js, 'Job Sheet', 4, {
              jobSheetId: String(js._id),
              artworkId: detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : ((exactSobNo && exactSobNo !== '-') ? (artworkDocIdMap.get(String(exactSobNo)) || null) : null),
              productName: pName,
              productNames: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              products,
              orderMode,
              designer,
              signature,
              jobSheetNo: stageJobSheetNo,
              jobCardNo: stageJobCardNo,
              paperType: sobPaper?.paperType || jsPt || '-',
              paperSpec: sobPaper?.paperSpec || fallbackSpec || jsPt || '-',
              qty,
              stageDate: js.date || js.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (js.date || js.createdAt),
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: js.createdAt || js.updatedAt,
              jobCardDate: (exactSobNo && exactSobNo !== '-') ? (jobCardDateMap.get(String(exactSobNo)) || null) : null,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : false,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: isAwDone,
              artworkCompletedDate: awCompDate,
              artworkStatus: (awIdStr && artworkRawStatusMap.has(awIdStr))
                ? artworkRawStatusMap.get(awIdStr)
                : (exactSobNo && exactSobNo !== '-')
                  ? (artworkRawStatusMap.get(String(exactSobNo)) || (isAwDone ? 'approved' : 'pending'))
                  : (isAwDone ? 'approved' : 'pending'),
            });

            row.id = `${String(js._id)}_${exactSobNo}_${pName}_${itemIdx}`.replace(/\s+/g, '_');
            allProducts.push(row);
          });
        });

        // 4b. Stage 4: Approved Artworks with Job Sheet Not Generated (1 row per approved artwork)
        (ungeneratedJobSheetArtworks || []).forEach((aw, idx) => {
          const pName = aw.product?.productName || 'Product';
          const pCode = getProductNumber(aw.product, pName);
          const client = aw.client?.clientName || '-';
          const exactSobNo = aw.sobNo || '-';
          const rawAwOrderNo = (aw.orderNo && !String(aw.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(aw.orderNo).trim() : null;
          const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawAwOrderNo;
          const orderId = parentOrderNo || '-';

          // If dispatched, skip
          const cleanSob = exactSobNo && exactSobNo !== '-' ? String(exactSobNo).trim().toLowerCase() : null;
          const cleanProd = pName ? String(pName).trim().toLowerCase() : null;
          if (
            (cleanSob && dispatchedSobSet.has(cleanSob)) ||
            (cleanSob && cleanProd && dispatchedSobProdSet.has(`${cleanSob}:::${cleanProd}`))
          ) {
            return;
          }

          const orderMode =
            aw.orderMode?.name ||
            (exactSobNo && exactSobNo !== '-' ? sobOrderModeMap.get(String(exactSobNo)) : null) ||
            (typeof aw.orderMode === 'string' ? aw.orderMode : '-');
          const designer =
            extractDesignerName(aw) ||
            (exactSobNo && exactSobNo !== '-' ? sobDesignerMap.get(String(exactSobNo)) : null) ||
            '-';
          const signature =
            extractClientSignature(aw) ||
            (exactSobNo && exactSobNo !== '-' ? sobSignatureMap.get(String(exactSobNo)) : null) ||
            '-';
          const qty = aw.totalQuantity || 0;
          const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;

          const row = formatRow(aw, 'Job Sheet', 4, {
            jobSheetId: null,
            artworkId: String(aw._id),
            productName: pName,
            productNames: pName,
            productCode: pCode,
            client,
            orderId,
            sobNo: exactSobNo,
            orderMode,
            designer,
            signature,
            jobSheetNo: '-',
            jobCardNo: '-',
            challanNo: '-',
            paperType: sobPaper?.paperType || '-',
            paperSpec: sobPaper?.paperSpec || '-',
            qty,
            stageDate: aw.completedAt || aw.date || aw.createdAt,
            orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (aw.date || aw.createdAt),
            sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
            artworkDate: aw.date || aw.createdAt,
            artworkCompletedDate: aw.updatedAt || aw.date || aw.createdAt,
            jobSheetDate: null,
            jobCardDate: null,
            etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
            isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : true,
            sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
            isArtworkCompleted: true,
            artworkStatus: 'approved',
            isJobSheetGenerated: false,
            jobSheetStatus: 'pending_creation',
            jobSheetStatusDisplay: 'Not Generated',
          });

          row.id = `${String(aw._id)}_not_generated`.replace(/\s+/g, '_');
          allProducts.push(row);
        });

        // 5. Stage 5: Job Card (pending) - 1 row per product / SOB
        (pendingJobCard || []).forEach((jc, idx) => {
          const allDetails = Array.isArray(jc.artWorkDetails) ? jc.artWorkDetails : [];

          // Group details by distinct (sobNo + productName)
          const itemMap = new Map();
          allDetails.forEach((d) => {
            const pName = (d.productName || 'Product').trim();
            const sNo = (d.sobNo || '').trim() || '-';
            const itemKey = `${sNo}:::${pName}`;
            if (!itemMap.has(itemKey)) {
              itemMap.set(itemKey, {
                productName: pName,
                sobNo: sNo,
                details: [d],
                qty: Number(d.orderQuantity || d.productionQty || 0),
              });
            } else {
              const existing = itemMap.get(itemKey);
              existing.details.push(d);
              existing.qty += Number(d.orderQuantity || d.productionQty || 0);
            }
          });

          const itemsToProcess = itemMap.size > 0
            ? Array.from(itemMap.values())
            : [{
                productName: jc.productName || 'Job Card',
                sobNo: '-',
                details: [],
                qty: Number(jc.sheetQuantity || 0),
              }];

          const rawJsId = String(jc.jobCardNo?._id || jc.jobCardNo || '').trim();
          const linkedJs = jsDocMap.get(rawJsId);
          const stageJobCardNo =
            linkedJs?.jobCardNo ||
            (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
            (typeof jc.jobCardNo === 'string' && !mongoose.Types.ObjectId.isValid(jc.jobCardNo) ? jc.jobCardNo : null) ||
            (jc._id ? `JC-${jc._id.toString().slice(-6)}` : '-');

          itemsToProcess.forEach((item, itemIdx) => {
            const detail = item.details[0] || {};
            const exactSobNo = item.sobNo;
            const pName = item.productName;
            const client = detail.clientName || '-';

            // If a dispatch exists for this product/SOB, do not show it in the Job Card stage
            const cleanSob = exactSobNo && exactSobNo !== '-' ? String(exactSobNo).trim().toLowerCase() : null;
            const cleanProd = pName ? String(pName).trim().toLowerCase() : null;
            const isDispatched =
              (cleanSob && dispatchedSobSet.has(cleanSob)) ||
              (cleanSob && cleanProd && dispatchedSobProdSet.has(`${cleanSob}:::${cleanProd}`)) ||
              (Array.isArray(item.details) &&
                item.details.some((d) => {
                  const dSob = d.sobNo && d.sobNo !== '-' ? String(d.sobNo).trim().toLowerCase() : null;
                  const dProd = d.productName ? String(d.productName).trim().toLowerCase() : cleanProd;
                  return (dSob && dispatchedSobSet.has(dSob)) || (dSob && dProd && dispatchedSobProdSet.has(`${dSob}:::${dProd}`));
                }));

            if (isDispatched) {
              return;
            }

            const stageJobSheetNo =
              linkedJs?.jobCardNo ||
              (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
              (exactSobNo && exactSobNo !== '-' ? sobJobSheetMap.get(String(exactSobNo)) : null) ||
              '-';

            const pCode = getProductNumber(detail.product || detail.artWorkId?.product, pName);
            const rawDetailOrderNo = (detail.orderNo && !String(detail.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(detail.orderNo).trim() : null;
            const rawJcOrderNo = (jc.orderNo && !String(jc.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(jc.orderNo).trim() : null;
            const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawDetailOrderNo || rawJcOrderNo;
            const orderId = parentOrderNo || '-';
            const orderMode = (exactSobNo && exactSobNo !== '-') ? (sobOrderModeMap.get(String(exactSobNo)) || '-') : '-';
            const designer = (exactSobNo && exactSobNo !== '-') ? (sobDesignerMap.get(String(exactSobNo)) || '-') : '-';
            const signature = (exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || '-') : '-';
            const qty = item.qty || Number(jc.sheetQuantity || 0);

            const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;
            const jcPt = jc.paperType?.name || linkedJs?.paperType?.name || detail.paper || (typeof jc.paperType === 'string' && !mongoose.Types.ObjectId.isValid(jc.paperType) ? jc.paperType : null);
            const jcGsm = detail.gsm || jc.gsm;
            const fallbackSpec = buildPaperSpec(jcPt, jcGsm);

            const awIdStr = detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : null;
            const isAwDone = (awIdStr && artworkStatusMap.has(awIdStr))
              ? (artworkStatusMap.get(awIdStr) === true)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkStatusMap.get(String(exactSobNo)) === true)
                : (detail.artWorkStatus ? String(detail.artWorkStatus).toLowerCase().trim() === 'approved' : false);
            const awCompDate = (awIdStr && artworkCompletedDateMap.has(awIdStr))
              ? artworkCompletedDateMap.get(awIdStr)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkCompletedDateMap.get(String(exactSobNo)) || null)
                : null;

            const products = buildProductsList(item.details.length > 0 ? item.details : [detail], client, linkedJs?._id ? String(linkedJs._id) : (rawJsId && mongoose.Types.ObjectId.isValid(rawJsId) ? rawJsId : null), String(jc._id), jc.createdAt);

            const row = formatRow(jc, 'Job Card', 5, {
              jobCardId: String(jc._id),
              jobSheetId: linkedJs?._id ? String(linkedJs._id) : (rawJsId && mongoose.Types.ObjectId.isValid(rawJsId) ? rawJsId : null),
              artworkId: detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : ((exactSobNo && exactSobNo !== '-') ? (artworkDocIdMap.get(String(exactSobNo)) || null) : null),
              productName: pName,
              productNames: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              products,
              orderMode,
              designer,
              signature,
              jobSheetNo: stageJobSheetNo,
              jobCardNo: stageJobCardNo,
              paperType: sobPaper?.paperType || jcPt || '-',
              paperSpec: sobPaper?.paperSpec || fallbackSpec || jcPt || '-',
              qty,
              stageDate: jc.date || jc.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (jc.date || jc.createdAt),
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: linkedJs?.createdAt || ((exactSobNo && exactSobNo !== '-') ? (jobSheetDateMap.get(String(exactSobNo)) || null) : null) || jc.createdAt,
              jobSheetCompletedDate: linkedJs?.updatedAt || linkedJs?.createdAt || jc.createdAt,
              jobCardDate: jc.createdAt || jc.updatedAt,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : false,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: isAwDone,
              artworkCompletedDate: awCompDate,
              artworkStatus: (awIdStr && artworkRawStatusMap.has(awIdStr))
                ? artworkRawStatusMap.get(awIdStr)
                : (exactSobNo && exactSobNo !== '-')
                  ? (artworkRawStatusMap.get(String(exactSobNo)) || (isAwDone ? 'approved' : 'pending'))
                  : (isAwDone ? 'approved' : 'pending'),
              jobCardStatus: jc.jobCardStatus || 'pending',
              jobCardStatusDisplay: 'In Progress',
              isJobCardGenerated: true,
            });

            row.id = `${String(jc._id)}_${exactSobNo}_${pName}_${itemIdx}`.replace(/\s+/g, '_');
            allProducts.push(row);
          });
        });

        // 5b. Stage 5: Job Card Pending Generation (Job Sheet completed, but Job Card not created yet) - 1 row per product / SOB
        (ungeneratedJobSheets || []).forEach((js, idx) => {
          const allDetails = Array.isArray(js.artWorkDetails) ? js.artWorkDetails : [];

          // Group details by distinct (sobNo + productName)
          const itemMap = new Map();
          allDetails.forEach((d) => {
            const pName = (d.productName || 'Product').trim();
            const sNo = (d.sobNo || js.sobNo || '').trim() || '-';
            const itemKey = `${sNo}:::${pName}`;
            if (!itemMap.has(itemKey)) {
              itemMap.set(itemKey, {
                productName: pName,
                sobNo: sNo,
                details: [d],
                qty: Number(d.orderQuantity || d.productionQty || 0),
              });
            } else {
              const existing = itemMap.get(itemKey);
              existing.details.push(d);
              existing.qty += Number(d.orderQuantity || d.productionQty || 0);
            }
          });

          const itemsToProcess = itemMap.size > 0
            ? Array.from(itemMap.values())
            : [{
                productName: js.productName || 'Job Card Pending',
                sobNo: (js.sobNo || '').trim() || '-',
                details: [],
                qty: Number(js.jobSheetQuantity || 0),
              }];

          const rawJsJobSheetNo = js.jobCardNo || '-';

          itemsToProcess.forEach((item, itemIdx) => {
            const detail = item.details[0] || {};
            const exactSobNo = item.sobNo;
            const pName = item.productName;
            const client = detail.clientName || '-';

            // If a dispatch exists for this product/SOB, do not show it in the Job Card stage
            const cleanSob = exactSobNo && exactSobNo !== '-' ? String(exactSobNo).trim().toLowerCase() : null;
            const cleanProd = pName ? String(pName).trim().toLowerCase() : null;
            const isDispatched =
              (cleanSob && dispatchedSobSet.has(cleanSob)) ||
              (cleanSob && cleanProd && dispatchedSobProdSet.has(`${cleanSob}:::${cleanProd}`)) ||
              (Array.isArray(item.details) &&
                item.details.some((d) => {
                  const dSob = d.sobNo && d.sobNo !== '-' ? String(d.sobNo).trim().toLowerCase() : null;
                  const dProd = d.productName ? String(d.productName).trim().toLowerCase() : cleanProd;
                  return (dSob && dispatchedSobSet.has(dSob)) || (dSob && dProd && dispatchedSobProdSet.has(`${dSob}:::${dProd}`));
                }));

            if (isDispatched) {
              return;
            }

            const stageJobSheetNo = rawJsJobSheetNo !== '-'
              ? rawJsJobSheetNo
              : ((exactSobNo && exactSobNo !== '-') ? (sobJobSheetMap.get(String(exactSobNo)) || '-') : '-');

            const pCode = getProductNumber(detail.product || detail.artWorkId?.product, pName);
            const rawDetailOrderNo = (detail.orderNo && !String(detail.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(detail.orderNo).trim() : null;
            const rawJsOrderNo = (js.orderNo && !String(js.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(js.orderNo).trim() : null;
            const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawDetailOrderNo || rawJsOrderNo;
            const orderId = parentOrderNo || '-';
            const orderMode = (exactSobNo && exactSobNo !== '-') ? (sobOrderModeMap.get(String(exactSobNo)) || '-') : '-';
            const designer =
              (detail.artWorkId && typeof detail.artWorkId === 'object' ? extractDesignerName(detail.artWorkId) : null) ||
              detail.designer ||
              ((exactSobNo && exactSobNo !== '-') ? (sobDesignerMap.get(String(exactSobNo)) || null) : null) ||
              '-';
            const signature =
              (detail.artWorkId && typeof detail.artWorkId === 'object' ? extractClientSignature(detail.artWorkId) : null) ||
              ((exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || null) : null) ||
              '-';
            const qty = item.qty || Number(js.jobSheetQuantity || 0);

            const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;
            const jsPt = js.paperType?.name || detail.paper || (typeof js.paperType === 'string' && !mongoose.Types.ObjectId.isValid(js.paperType) ? js.paperType : null);
            const jsGsm = detail.gsm || js.gsm;
            const fallbackSpec = buildPaperSpec(jsPt, jsGsm);

            const awIdStr = detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : null;
            const isAwDone = (awIdStr && artworkStatusMap.has(awIdStr))
              ? (artworkStatusMap.get(awIdStr) === true)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkStatusMap.get(String(exactSobNo)) === true)
                : (detail.artWorkStatus ? String(detail.artWorkStatus).toLowerCase().trim() === 'approved' : true);
            const awCompDate = (awIdStr && artworkCompletedDateMap.has(awIdStr))
              ? artworkCompletedDateMap.get(awIdStr)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkCompletedDateMap.get(String(exactSobNo)) || null)
                : null;

            const products = buildProductsList(item.details.length > 0 ? item.details : [detail], client, String(js._id), null, js.createdAt);

            const row = formatRow(js, 'Job Card', 5, {
              jobCardId: null,
              jobSheetId: String(js._id),
              artworkId: detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : ((exactSobNo && exactSobNo !== '-') ? (artworkDocIdMap.get(String(exactSobNo)) || null) : null),
              productName: pName,
              productNames: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              products,
              orderMode,
              designer,
              signature,
              jobSheetNo: stageJobSheetNo,
              jobCardNo: '-',
              paperType: sobPaper?.paperType || jsPt || '-',
              paperSpec: sobPaper?.paperSpec || fallbackSpec || jsPt || '-',
              qty,
              stageDate: js.completedAt || js.date || js.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (js.date || js.createdAt),
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: js.date || js.createdAt,
              jobSheetCompletedDate: js.completedAt || js.date || js.createdAt,
              jobCardDate: null,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : true,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: isAwDone,
              artworkCompletedDate: awCompDate,
              artworkStatus: (awIdStr && artworkRawStatusMap.has(awIdStr))
                ? artworkRawStatusMap.get(awIdStr)
                : (exactSobNo && exactSobNo !== '-')
                  ? (artworkRawStatusMap.get(String(exactSobNo)) || 'approved')
                  : 'approved',
              jobCardStatus: 'pending_generation',
              jobCardStatusDisplay: 'Not Generated',
              isJobCardGenerated: false,
            });

            row.id = `${String(js._id)}_${exactSobNo}_${pName}_${itemIdx}`.replace(/\s+/g, '_');
            allProducts.push(row);
          });
        });

        // 6. Stage 6: Dispatch (open / pending) - Grouped product-wise per challan (Job Sheet pattern)
        (pendingDispatch || []).forEach((disp) => {
          const lines = Array.isArray(disp.lines) && disp.lines.length > 0 ? disp.lines : [{}];

          // Group lines within this challan by official product name (matching DispatchListing)
          const productGroups = new Map();
          lines.forEach((line) => {
            const lineSob = (line.sobNo || '').trim().toLowerCase();
            const officialProdName = (lineSob && sobOfficialProductMap.has(lineSob))
              ? sobOfficialProductMap.get(lineSob)
              : (line.productName || 'Product').trim();
            const groupKey = officialProdName.toLowerCase() || 'product';
            if (!productGroups.has(groupKey)) {
              productGroups.set(groupKey, {
                productName: officialProdName,
                lines: [],
              });
            }
            productGroups.get(groupKey).lines.push(line);
          });

          productGroups.forEach((group, groupKey) => {
            const pLines = group.lines;
            const pName = group.productName || 'Product';
            const batchCount = pLines.length;

            const totalQty = pLines.reduce((sum, l) => sum + Number(l.dispatchQty || l.ordered || 0), 0);
            const candidateSobs = [
              ...pLines.map((l) => (l.sobNo || '').trim()),
              (disp.sobNo || '').trim(),
            ].filter((s) => s && s !== '-');
            const lineSobs = [...new Set(candidateSobs)];
            const exactSobNo = lineSobs.length > 0 ? lineSobs.join(', ') : '-';
            const primarySob = lineSobs[0] || null;
            const primarySobKey = primarySob ? String(primarySob).trim().toLowerCase() : null;
            const sobClient = (primarySobKey && sobClientMap.has(primarySobKey)) ? sobClientMap.get(primarySobKey) : null;

            const rawDispOrderNo = (disp.orderNo && !String(disp.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(disp.orderNo).trim() : null;
            const parentOrderNo = (primarySob ? sobOrderNoMap.get(String(primarySob)) : null) || rawDispOrderNo;
            const orderId = parentOrderNo || '-';
            const client = sobClient || disp.client || '-';
            const orderMode = (primarySob ? (sobOrderModeMap.get(String(primarySob)) || '-') : '-');
            const designer = (primarySob ? (sobDesignerMap.get(String(primarySob)) || '-') : '-');
            const signature = (primarySob ? (sobSignatureMap.get(String(primarySob)) || '-') : '-');
            const stageJobSheetNo = (primarySob ? (sobJobSheetMap.get(String(primarySob)) || '-') : '-');
            const stageJobCardNo = (primarySob ? (sobJobCardMap.get(String(primarySob)) || '-') : '-');
            const sobPaper = primarySob ? sobPaperSpecMap.get(String(primarySob)) : null;

            let resolvedOrderPlacedDate = null;
            for (const s of lineSobs) {
              if (sobOrderPlacedDateMap.has(String(s))) {
                resolvedOrderPlacedDate = sobOrderPlacedDateMap.get(String(s));
                break;
              }
            }
            if (!resolvedOrderPlacedDate && rawDispOrderNo && orderPlacedDateByOrderNoMap.has(rawDispOrderNo.toLowerCase())) {
              resolvedOrderPlacedDate = orderPlacedDateByOrderNoMap.get(rawDispOrderNo.toLowerCase());
            }
            if (!resolvedOrderPlacedDate && parentOrderNo && orderPlacedDateByOrderNoMap.has(parentOrderNo.toLowerCase())) {
              resolvedOrderPlacedDate = orderPlacedDateByOrderNoMap.get(parentOrderNo.toLowerCase());
            }
            if (!resolvedOrderPlacedDate) {
              resolvedOrderPlacedDate = disp.challanDate || disp.date || disp.createdAt;
            }

            // Build individual batch details (Job Sheet pattern) for ProductDetailReport
            const products = pLines.map((l, bIdx) => {
              const lSob = (l.sobNo || '').trim() || null;
              const lSobKey = lSob ? lSob.toLowerCase() : null;
              const lClient = (lSobKey && sobClientMap.has(lSobKey)) ? sobClientMap.get(lSobKey) : client;
              const lQty = Number(l.dispatchQty || l.ordered || 0);
              const lBatch = (l.batchNo || '').trim();
              const batchLabel = lBatch && lBatch !== '-' ? `${pName} (${lBatch})` : (batchCount > 1 ? `${pName} (Batch ${bIdx + 1})` : pName);
              const ordDate = (lSob && sobOrderPlacedDateMap.has(String(lSob)))
                ? sobOrderPlacedDateMap.get(String(lSob))
                : (resolvedOrderPlacedDate || disp.challanDate || disp.date || disp.createdAt);
              const sDate = (lSob && lSob !== '-') ? (sobDateMap.get(String(lSob)) || null) : null;
              const aDate = (lSob && lSob !== '-') ? (artworkDateMap.get(String(lSob)) || null) : null;
              const jsDate = (lSob && lSob !== '-') ? (jobSheetDateMap.get(String(lSob)) || null) : null;
              const jcDate = (lSob && lSob !== '-') ? (jobCardDateMap.get(String(lSob)) || null) : null;

              const lHasJc = Boolean((lSob && jobCardDocIdMap.has(String(lSob))) || (stageJobCardNo && stageJobCardNo !== '-'));
              const lJcStatus = (lSob && jobCardStatusBySobMap.has(String(lSob)))
                ? jobCardStatusBySobMap.get(String(lSob))
                : (lHasJc ? 'pending' : 'pending_generation');
              const isLJcComplete = lJcStatus === 'complete' || lJcStatus === 'completed';
              const lJcDisplay = lHasJc
                ? (isLJcComplete ? 'Completed' : 'Pending')
                : 'Not Generated';

              return {
                productName: batchLabel,
                batchNo: lBatch || '-',
                sobNo: lSob || '-',
                qty: lQty,
                client: lClient,
                artworkStatus: 'approved',
                isArtworkCompleted: true,
                isSobCompleted: true,
                isJobCardGenerated: lHasJc,
                jobCardStatus: lHasJc ? (isLJcComplete ? 'complete' : 'pending') : 'pending_generation',
                jobCardStatusDisplay: lJcDisplay,
                stageDates: {
                  orderReceived: ordDate,
                  orderReceivedEnd: ordDate,
                  sob: sDate,
                  sobCompleted: sDate,
                  artwork: aDate,
                  artworkCompleted: (lSob && lSob !== '-') ? (artworkCompletedDateMap.get(String(lSob)) || aDate) : aDate,
                  jobSheet: jsDate,
                  jobSheetCompleted: (lSob && lSob !== '-') ? (jobSheetCompletedDateMap.get(String(lSob)) || jsDate) : jsDate,
                  jobCard: jcDate,
                  dispatch: disp.challanDate || disp.date || disp.createdAt,
                },
                stageIds: {
                  1: (lSob && lSob !== '-') ? (sobOrderReceivedIdMap.get(String(lSob)) || null) : null,
                  2: (lSob && lSob !== '-') ? (sobDocIdMap.get(String(lSob)) || null) : null,
                  3: (lSob && lSob !== '-') ? (artworkDocIdMap.get(String(lSob)) || null) : null,
                  4: (lSob && lSob !== '-') ? (jobSheetDocIdMap.get(String(lSob)) || null) : null,
                  5: (lSob && lSob !== '-') ? (jobCardDocIdMap.get(String(lSob)) || null) : null,
                  6: String(disp._id),
                },
              };
            });

            const productNamesStr = batchCount > 1 ? `${pName} (${batchCount} batches)` : pName;
            const displayName = batchCount > 1 ? `${pName} (${batchCount} batches)` : pName;

            const hasJobCardDoc = Boolean((primarySob && jobCardDocIdMap.has(String(primarySob))) || (stageJobCardNo && stageJobCardNo !== '-'));
            const resolvedJcStatus = (primarySob && jobCardStatusBySobMap.has(String(primarySob)))
              ? jobCardStatusBySobMap.get(String(primarySob))
              : (hasJobCardDoc ? 'pending' : 'pending_generation');
            const isResolvedJcComplete = resolvedJcStatus === 'complete' || resolvedJcStatus === 'completed';
            const resolvedJcDisplay = hasJobCardDoc
              ? (isResolvedJcComplete ? 'Completed' : 'Pending')
              : 'Not Generated';

            const row = formatRow(disp, 'Dispatch', 6, {
              dispatchId: String(disp._id),
              challanNo: disp.challanNo || '-',
              productName: displayName,
              productNames: productNamesStr,
              productCode: '-',
              client,
              orderId,
              sobNo: exactSobNo,
              orderMode,
              designer,
              signature,
              jobSheetNo: stageJobSheetNo,
              jobCardNo: stageJobCardNo,
              paperType: sobPaper?.paperType || '-',
              paperSpec: sobPaper?.paperSpec || '-',
              jobSheetId: (primarySob ? (jobSheetDocIdMap.get(String(primarySob)) || null) : null),
              jobCardId: (primarySob ? (jobCardDocIdMap.get(String(primarySob)) || null) : null),
              qty: totalQty,
              products: (products && products.length > 0) ? products : null,
              stageDate: disp.challanDate || disp.date || disp.createdAt,
              orderPlacedDate: (primarySob && sobOrderPlacedDateMap.has(String(primarySob))) ? sobOrderPlacedDateMap.get(String(primarySob)) : (disp.challanDate || disp.date || disp.createdAt),
              sobDate: (primarySob && primarySob !== '-') ? (sobDateMap.get(String(primarySob)) || null) : null,
              sobCompletedDate: (primarySob && primarySob !== '-') ? (sobCompletedDateMap.get(String(primarySob)) || sobDateMap.get(String(primarySob)) || null) : null,
              artworkDate: (primarySob && primarySob !== '-') ? (artworkDateMap.get(String(primarySob)) || null) : null,
              artworkCompletedDate: (primarySob && primarySob !== '-') ? (artworkCompletedDateMap.get(String(primarySob)) || null) : null,
              jobSheetDate: (primarySob && primarySob !== '-') ? (jobSheetDateMap.get(String(primarySob)) || null) : null,
              jobSheetCompletedDate: (primarySob && primarySob !== '-') ? (jobSheetCompletedDateMap.get(String(primarySob)) || null) : null,
              jobCardDate: (primarySob && primarySob !== '-') ? (jobCardDateMap.get(String(primarySob)) || null) : null,
              dispatchDate: disp.challanDate || disp.date || disp.createdAt,
              etc: (primarySob && sobEtcMap.has(String(primarySob))) ? sobEtcMap.get(String(primarySob)) : 15,
              isSobCompleted: true,
              isArtworkCompleted: true,
              artworkStatus: 'approved',
              isJobCardGenerated: hasJobCardDoc,
              jobCardStatus: hasJobCardDoc ? (isResolvedJcComplete ? 'complete' : 'pending') : 'pending_generation',
              jobCardStatusDisplay: resolvedJcDisplay,
              dispatchStatus: disp.dispatchStatus || 'open',
            });

            row.id = `${String(disp._id)}_${groupKey}`;
            allProducts.push(row);
          });
        });

        // 6b. Stage 6: Completed Job Cards pending dispatch (no challan yet)
        (completedJobCards || []).forEach((jc) => {
          const allDetails = Array.isArray(jc.artWorkDetails) ? jc.artWorkDetails : [];
          // Group details by distinct (sobNo + productName)
          const itemMap = new Map();
          allDetails.forEach((d) => {
            const pName = (d.productName || 'Product').trim();
            const sNo = (d.sobNo || '').trim() || '-';
            const itemKey = `${sNo}:::${pName}`;
            if (!itemMap.has(itemKey)) {
              itemMap.set(itemKey, {
                productName: pName,
                sobNo: sNo,
                details: [d],
                qty: Number(d.orderQuantity || d.productionQty || 0),
              });
            } else {
              const existing = itemMap.get(itemKey);
              existing.details.push(d);
              existing.qty += Number(d.orderQuantity || d.productionQty || 0);
            }
          });

          const itemsToProcess = itemMap.size > 0
            ? Array.from(itemMap.values())
            : [{
                productName: 'Job Card Completed',
                sobNo: '-',
                details: [],
                qty: Number(jc.sheetQuantity || 0),
              }];

          const rawJsId = String(jc.jobCardNo?._id || jc.jobCardNo || '').trim();
          const linkedJs = jsDocMap.get(rawJsId);
          const stageJobCardNo =
            linkedJs?.jobCardNo ||
            (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
            (typeof jc.jobCardNo === 'string' && !mongoose.Types.ObjectId.isValid(jc.jobCardNo) ? jc.jobCardNo : null) ||
            (jc._id ? `JC-${jc._id.toString().slice(-6)}` : '-');

          itemsToProcess.forEach((item, itemIdx) => {
            const detail = item.details[0] || {};
            const exactSobNo = item.sobNo;
            const pName = item.productName;
            const client = detail.clientName || '-';

            // If this product/SOB already has a dispatch, do not duplicate it
            const cleanSob = exactSobNo && exactSobNo !== '-' ? String(exactSobNo).trim().toLowerCase() : null;
            const cleanProd = pName ? String(pName).trim().toLowerCase() : null;
            const isDispatched =
              (cleanSob && dispatchedSobSet.has(cleanSob)) ||
              (cleanSob && cleanProd && dispatchedSobProdSet.has(`${cleanSob}:::${cleanProd}`)) ||
              (Array.isArray(item.details) &&
                item.details.some((d) => {
                  const dSob = d.sobNo && d.sobNo !== '-' ? String(d.sobNo).trim().toLowerCase() : null;
                  const dProd = d.productName ? String(d.productName).trim().toLowerCase() : cleanProd;
                  return (dSob && dispatchedSobSet.has(dSob)) || (dSob && dProd && dispatchedSobProdSet.has(`${dSob}:::${dProd}`));
                }));

            if (isDispatched) {
              return;
            }

            const stageJobSheetNo =
              linkedJs?.jobCardNo ||
              (typeof jc.jobCardNo === 'object' ? jc.jobCardNo?.jobCardNo : null) ||
              (exactSobNo && exactSobNo !== '-' ? sobJobSheetMap.get(String(exactSobNo)) : null) ||
              '-';

            const pCode = getProductNumber(detail.product || detail.artWorkId?.product, pName);
            const rawDetailOrderNo = (detail.orderNo && !String(detail.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(detail.orderNo).trim() : null;
            const rawJcOrderNo = (jc.orderNo && !String(jc.orderNo).trim().toUpperCase().startsWith('SOB')) ? String(jc.orderNo).trim() : null;
            const parentOrderNo = (exactSobNo && exactSobNo !== '-' ? sobOrderNoMap.get(String(exactSobNo)) : null) || rawDetailOrderNo || rawJcOrderNo;
            const orderId = parentOrderNo || '-';
            const orderMode = (exactSobNo && exactSobNo !== '-') ? (sobOrderModeMap.get(String(exactSobNo)) || '-') : '-';
            const designer = (exactSobNo && exactSobNo !== '-') ? (sobDesignerMap.get(String(exactSobNo)) || '-') : '-';
            const signature = (exactSobNo && exactSobNo !== '-') ? (sobSignatureMap.get(String(exactSobNo)) || '-') : '-';
            const qty = item.qty || Number(jc.sheetQuantity || 0);

            const sobPaper = (exactSobNo && exactSobNo !== '-') ? sobPaperSpecMap.get(String(exactSobNo)) : null;
            const jcPt = jc.paperType?.name || linkedJs?.paperType?.name || detail.paper || (typeof jc.paperType === 'string' && !mongoose.Types.ObjectId.isValid(jc.paperType) ? jc.paperType : null);
            const jcGsm = detail.gsm || jc.gsm;
            const fallbackSpec = buildPaperSpec(jcPt, jcGsm);

            const awIdStr = detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : null;
            const isAwDone = (awIdStr && artworkStatusMap.has(awIdStr))
              ? (artworkStatusMap.get(awIdStr) === true)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkStatusMap.get(String(exactSobNo)) === true)
                : (detail.artWorkStatus ? String(detail.artWorkStatus).toLowerCase().trim() === 'approved' : false);
            const awCompDate = (awIdStr && artworkCompletedDateMap.has(awIdStr))
              ? artworkCompletedDateMap.get(awIdStr)
              : (exactSobNo && exactSobNo !== '-')
                ? (artworkCompletedDateMap.get(String(exactSobNo)) || null)
                : null;

            const products = buildProductsList(item.details.length > 0 ? item.details : [detail], client, linkedJs?._id ? String(linkedJs._id) : (rawJsId && mongoose.Types.ObjectId.isValid(rawJsId) ? rawJsId : null), String(jc._id), jc.createdAt);

            const row = formatRow(jc, 'Dispatch', 6, {
              jobCardId: String(jc._id),
              jobSheetId: linkedJs?._id ? String(linkedJs._id) : (rawJsId && mongoose.Types.ObjectId.isValid(rawJsId) ? rawJsId : null),
              artworkId: detail.artWorkId ? String(detail.artWorkId?._id || detail.artWorkId) : ((exactSobNo && exactSobNo !== '-') ? (artworkDocIdMap.get(String(exactSobNo)) || null) : null),
              challanNo: '-',
              dispatchStatus: 'pending_dispatch',
              dispatchStatusDisplay: 'Pending Dispatch',
              productName: pName,
              productNames: pName,
              productCode: pCode,
              client,
              orderId,
              sobNo: exactSobNo,
              products,
              orderMode,
              designer,
              signature,
              jobSheetNo: stageJobSheetNo,
              jobCardNo: stageJobCardNo,
              paperType: sobPaper?.paperType || jcPt || '-',
              paperSpec: sobPaper?.paperSpec || fallbackSpec || jcPt || '-',
              qty,
              stageDate: jc.completedAt || jc.date || jc.createdAt,
              orderPlacedDate: (exactSobNo && sobOrderPlacedDateMap.has(String(exactSobNo))) ? sobOrderPlacedDateMap.get(String(exactSobNo)) : (jc.date || jc.createdAt),
              sobDate: (exactSobNo && exactSobNo !== '-') ? (sobDateMap.get(String(exactSobNo)) || null) : null,
              artworkDate: (exactSobNo && exactSobNo !== '-') ? (artworkDateMap.get(String(exactSobNo)) || null) : null,
              jobSheetDate: linkedJs?.createdAt || ((exactSobNo && exactSobNo !== '-') ? (jobSheetDateMap.get(String(exactSobNo)) || null) : null) || jc.createdAt,
              jobSheetCompletedDate: linkedJs?.updatedAt || linkedJs?.createdAt || jc.createdAt,
              jobCardDate: jc.createdAt || jc.updatedAt,
              etc: (exactSobNo && sobEtcMap.has(String(exactSobNo))) ? sobEtcMap.get(String(exactSobNo)) : 15,
              isSobCompleted: (exactSobNo && exactSobNo !== '-') ? (sobStatusMap.get(String(exactSobNo)) === true) : true,
              sobCompletedDate: (exactSobNo && exactSobNo !== '-') ? (sobCompletedDateMap.get(String(exactSobNo)) || null) : null,
              isArtworkCompleted: isAwDone || true,
              artworkCompletedDate: awCompDate,
              artworkStatus: 'approved',
              jobCardStatus: 'complete',
              jobCardStatusDisplay: 'Completed',
              isJobCardGenerated: true,
            });

            row.id = `dispatch_pending_${String(jc._id)}_${exactSobNo}_${pName}_${itemIdx}`.replace(/\s+/g, '_');
            allProducts.push(row);
          });
        });

        // Sort: newest stage entry date on top
        allProducts.sort((a, b) => new Date(b.stageDate).getTime() - new Date(a.stageDate).getTime());

        // Summary counts
        let onTrack = 0;
        let atRisk = 0;
        let overdue = 0;
        const clientSet = new Set();

        allProducts.forEach((p) => {
          if (p.status === 'Overdue') overdue++;
          else if (p.status === 'At Risk') atRisk++;
          else onTrack++;

          if (p.client && p.client !== '-') {
            clientSet.add(p.client);
          }
        });

        const inOrderReceived = (pendingOrderReceived || []).length;
        const inSob = (pendingSob || []).length;
        const inArtwork = (pendingArtwork || []).length;
        const inJobSheet = (pendingJobSheet || []).length + (ungeneratedJobSheetArtworks || []).length;
        const inJobCard = (pendingJobCard || []).length + (ungeneratedJobSheets || []).length;
        const totalPending = inOrderReceived + inSob + inArtwork + inJobSheet + inJobCard;

        const summary = {
          total: totalPending,
          totalPending,
          inOrderReceived,
          inSob,
          inArtwork,
          inJobSheet,
          inJobCard,
          inDispatch: (pendingDispatch || []).length,
          inPrinting: inJobSheet,
          overdue,
          completedMonth: completedMonthCount || 0,
          onTrack,
          atRisk,
          clients: Array.from(clientSet).sort(),
        };

        // Store in memory cache
        productProgressCache = {
          timestamp: Date.now(),
          allProducts,
          summary,
        };
        return productProgressCache;
      } catch (err) {
        logger.error('Error in _rebuildProductWiseProgress:', err);
        throw err;
      } finally {
        productProgressInFlightPromise = null;
      }
    }

  /**
   * Product-wise Progress Report
   * Sourced directly from active pending records across the production stages.
   * Serves from memory instantly (<0.1ms) using SWR background revalidation.
   */
  async getProductWiseProgress(query = {}) {
    const {
      page = 1,
      limit = 10,
      search = '',
      stage = '',
      client = '',
      overdueOnly = false,
      all = false,
    } = query;

    try {
      const now = Date.now();
      const SWR_STALE_TTL_MS = 60 * 1000; // 60 seconds fresh

      // SWR Logic:
      // If we already have cache in memory, serve it instantly
      if (productProgressCache && productProgressCache.allProducts) {
        // Stale-While-Revalidate: If older than 60s, trigger background refresh
        if (now - productProgressCache.timestamp > SWR_STALE_TTL_MS && !productProgressInFlightPromise) {
          productProgressInFlightPromise = this._rebuildProductWiseProgress().catch((err) => {
            logger.error('Background SWR rebuild failed:', err);
          });
        }
      } else {
        // Cold start: wait for in-flight or trigger rebuild
        if (!productProgressInFlightPromise) {
          productProgressInFlightPromise = this._rebuildProductWiseProgress();
        }
        await productProgressInFlightPromise;
      }

      const allProducts = productProgressCache?.allProducts || [];
      const summary = productProgressCache?.summary || {
        total: 0,
        inOrderReceived: 0,
        inSob: 0,
        inArtwork: 0,
        inJobSheet: 0,
        inJobCard: 0,
        inPrinting: 0,
        overdue: 0,
        completedMonth: 0,
        onTrack: 0,
        atRisk: 0,
        clients: [],
      };

      // Filtering (Instant in-memory <0.1ms)
      let filtered = allProducts;

      if (search && String(search).trim()) {
        const q = String(search).trim().toLowerCase();
        filtered = filtered.filter(
          (p) =>
            String(p.productName || '').toLowerCase().includes(q) ||
            String(p.productNames || '').toLowerCase().includes(q) ||
            (Array.isArray(p.products) && p.products.some((prod) => String(prod.productName || '').toLowerCase().includes(q))) ||
            String(p.productCode || '').toLowerCase().includes(q) ||
            String(p.client || '').toLowerCase().includes(q) ||
            String(p.orderId || '').toLowerCase().includes(q) ||
            (p.sobNo && String(p.sobNo).toLowerCase().includes(q)) ||
            (p.jobSheetNo && String(p.jobSheetNo).toLowerCase().includes(q)) ||
            (p.jobCardNo && String(p.jobCardNo).toLowerCase().includes(q)) ||
            String(p.currentStage || '').toLowerCase().includes(q)
        );
      }

      if (stage && String(stage).trim() && String(stage).toLowerCase() !== 'all stages') {
        const s = String(stage).trim().toLowerCase();
        filtered = filtered.filter((p) => String(p.currentStage || '').toLowerCase() === s);
      }

      if (client && String(client).trim() && String(client).toLowerCase() !== 'all clients') {
        const c = String(client).trim().toLowerCase();
        filtered = filtered.filter((p) => String(p.client || '').toLowerCase() === c);
      }

      if (String(overdueOnly) === 'true' || overdueOnly === true) {
        filtered = filtered.filter((p) => String(p.status || '').toLowerCase() === 'overdue');
      }

      const isAll = String(all) === 'true' || all === true || parseInt(limit, 10) === 0;
      let paginatedData;
      let pageNum = Math.max(1, parseInt(page, 10) || 1);
      let limitNum = Math.max(1, parseInt(limit, 10) || 10);

      if (isAll) {
        paginatedData = filtered;
        limitNum = filtered.length || 1;
        pageNum = 1;
      } else {
        const skip = (pageNum - 1) * limitNum;
        paginatedData = filtered.slice(skip, skip + limitNum);
      }

      return {
        data: paginatedData,
        summary,
        pagination: {
          total: filtered.length,
          page: pageNum,
          limit: limitNum,
          totalPages: Math.ceil(filtered.length / limitNum),
        },
      };
    } catch (err) {
      logger.error('Error in getProductWiseProgress:', err);
      return {
        data: [],
        summary: {
          total: 0,
          inOrderReceived: 0,
          inSob: 0,
          inArtwork: 0,
          inJobSheet: 0,
          inJobCard: 0,
          inPrinting: 0,
          overdue: 0,
          completedMonth: 0,
          onTrack: 0,
          atRisk: 0,
          clients: [],
        },
        pagination: { total: 0, page: 1, limit: 10, totalPages: 0 },
      };
    }
  }

  /**
   * Job Card Process Track
   * Tracks all 5 manufacturing process approvals (Die Drawing, Printing Plate, Coating Plate, Foils, Emboss)
   * for a specific Job Sheet / Job Card.
   */
  async getJobCardProcessTrack(query = {}) {
    try {
      const { id, jobSheetNo, jobCardNo, sobNo } = query;

      let jobSheet = null;

      // 1. Resolve by id (JobSheetPreparation ID or JobCardGenerate ID)
      if (id && mongoose.Types.ObjectId.isValid(id)) {
        jobSheet = await JobSheetPreparation.findOne({ _id: id, status: { $ne: 2 } })
          .populate('paperType', 'name')
          .populate('artWorkDetails.frontCoating')
          .populate('artWorkDetails.backCoating')
          .lean();
        if (!jobSheet) {
          const jc = await JobCardGenerate.findById(id).select('jobCardNo').lean();
          if (jc && jc.jobCardNo) {
            const jsId = jc.jobCardNo._id || jc.jobCardNo;
            if (mongoose.Types.ObjectId.isValid(jsId)) {
              jobSheet = await JobSheetPreparation.findOne({ _id: jsId, status: { $ne: 2 } })
                .populate('paperType', 'name')
                .populate('artWorkDetails.frontCoating')
                .populate('artWorkDetails.backCoating')
                .lean();
            }
          }
        }
      }

      // 2. Resolve by jobSheetNo or jobCardNo string
      if (!jobSheet && (jobSheetNo || jobCardNo)) {
        const targetNo = String(jobSheetNo || jobCardNo).trim();
        if (targetNo && targetNo !== '-') {
          const escaped = targetNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const cleanNo = targetNo.replace(/^[^\d]*-?/i, '');
          jobSheet = await JobSheetPreparation.findOne({
            $or: [
              { jobCardNo: { $regex: new RegExp(`^${escaped}$`, 'i') } },
              { jobCardNo: targetNo },
              ...(cleanNo ? [{ jobCardNo: { $regex: new RegExp(cleanNo, 'i') } }] : []),
            ],
            status: { $ne: 2 },
          })
            .populate('paperType', 'name')
            .populate('artWorkDetails.frontCoating')
            .populate('artWorkDetails.backCoating')
            .lean();
        }
      }

      // 3. Resolve by sobNo
      if (!jobSheet && sobNo && sobNo !== '-') {
        const cleanSob = String(sobNo).trim();
        const sobDigits = cleanSob.replace(/\D/g, '');
        const escapedSob = cleanSob.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        jobSheet = await JobSheetPreparation.findOne({
          $or: [
            { sobNo: cleanSob },
            { 'artWorkDetails.sobNo': cleanSob },
            { 'artWorkDetails.sobNo': { $regex: new RegExp(`^${escapedSob}$`, 'i') } },
            ...(sobDigits
              ? [
                { sobNo: sobDigits },
                { 'artWorkDetails.sobNo': sobDigits },
                { 'artWorkDetails.sobNo': { $regex: new RegExp(sobDigits, 'i') } },
              ]
              : []),
          ],
          status: { $ne: 2 },
        })
          .populate('paperType', 'name')
          .populate('artWorkDetails.frontCoating')
          .populate('artWorkDetails.backCoating')
          .lean();
      }

      if (!jobSheet && id && mongoose.Types.ObjectId.isValid(id)) {
        jobSheet = await JobSheetPreparation.findOne({
          $or: [
            { artWork: id },
            { 'artWorkDetails.artWorkId': id },
            { 'artWorkDetails.productId': id },
          ],
          status: { $ne: 2 },
        })
          .populate('paperType', 'name')
          .populate('artWorkDetails.frontCoating')
          .populate('artWorkDetails.backCoating')
          .lean();
      }

      // Fallback: If still not resolved or opened without specific query, load latest active COMPLETED Job Sheet
      if (!jobSheet) {
        jobSheet = await JobSheetPreparation.findOne({
          status: { $ne: 2 },
          jobSheetStatus: { $in: ['complete', 'completed'] },
        })
          .sort({ updatedAt: -1, createdAt: -1 })
          .populate('paperType', 'name')
          .populate('artWorkDetails.frontCoating')
          .populate('artWorkDetails.backCoating')
          .lean();
      }

      const buildAvailableJobCards = async () => {
        const recentSheets = await JobSheetPreparation.find({
          status: { $ne: 2 },
          jobSheetStatus: { $in: ['complete', 'completed'] },
        })
          .sort({ updatedAt: -1, createdAt: -1 })
          .limit(50)
          .select('_id jobCardNo sobNo artWorkDetails jobSheetStatus')
          .lean();

        // If the currently viewed jobSheet is not in the recent 50, prepend it so it appears in the dropdown
        const currentIdStr = jobSheet ? String(jobSheet._id) : null;
        const hasCurrent = currentIdStr && (recentSheets || []).some((s) => String(s._id) === currentIdStr);
        const sheetsList = (!hasCurrent && jobSheet) ? [jobSheet, ...(recentSheets || [])] : (recentSheets || []);

        if (sheetsList.length === 0) return [];

        const sheetIds = sheetsList.map((s) => s._id);
        const linkedJobCards = await JobCardGenerate.find({
          jobCardNo: { $in: sheetIds },
          status: { $ne: 2 },
        })
          .select('jobCardNo sheetQuantity jobCardStatus date createdAt')
          .lean();

        const jcMap = new Map();
        (linkedJobCards || []).forEach((jc) => {
          const key = String(jc.jobCardNo?._id || jc.jobCardNo || '');
          if (key) jcMap.set(key, jc);
        });

        return sheetsList.map((js) => {
          const jc = jcMap.get(String(js._id));
          const jcNo = typeof jc?.jobCardNo === 'string' ? jc.jobCardNo : null;
          const details = Array.isArray(js.artWorkDetails) && js.artWorkDetails.length > 0
            ? js.artWorkDetails
            : [{ productName: 'Product', sobNo: js.sobNo || '-', clientName: '-' }];

          const primaryDetail = details[0] || {};
          const allProductNames = details.map((d) => d.productName).filter(Boolean);
          const allSobNos = details.map((d) => d.sobNo).filter(Boolean);

          return {
            id: js._id,
            uniqueKey: String(js._id),
            jobSheetNo: js.jobCardNo || '-',
            jobCardNo: jcNo,
            hasJobCard: Boolean(jcNo),
            sobNo: primaryDetail.sobNo || js.sobNo || '-',
            productName: primaryDetail.productName || 'Product',
            clientName: primaryDetail.clientName || js.clientName || '-',
            totalProductsOnSheet: details.length,
            allProductNames,
            allSobNos,
          };
        });
      };

      if (!jobSheet) {
        const availableJobCards = await buildAvailableJobCards();

        return {
          success: false,
          message: 'Job Sheet not found for this product.',
          jobCardNo: jobCardNo || '-',
          jobSheetNo: jobSheetNo || '-',
          productName: '-',
          clientName: '-',
          sobNo: sobNo || '-',
          products: [],
          processes: [],
          availableJobCards,
        };
      }

      const jobSheetId = jobSheet._id;
      const artWorkDetails = Array.isArray(jobSheet.artWorkDetails) ? jobSheet.artWorkDetails : [];
      const firstDetail = artWorkDetails[0] || {};
      const products = artWorkDetails.map((d, idx) => ({
        id: d._id || idx,
        productId: d.productId,
        artWorkId: d.artWorkId,
        productName: d.productName || 'Product',
        sobNo: d.sobNo || '-',
        artWorkNo: d.artWorkNo || '-',
        clientName: d.clientName || '-',
        poNo: d.poNo || '-',
        jobType: d.jobType || '-',
        orderedQty: d.orderQuantity != null ? d.orderQuantity : (d.orderedQty || 0),
        producedQty: d.productionQty != null ? d.productionQty : (d.producedQty || 0),
      }));

      // Active product resolution (match by sobNo if specified, else first)
      let activeProduct = products[0] || {
        productName: jobSheet.artWork?.[0]?.productName || 'Product',
        sobNo: jobSheet.sobNo || '-',
        clientName: '-',
      };
      if (sobNo && sobNo !== '-') {
        const found = products.find((p) => String(p.sobNo).toLowerCase() === String(sobNo).toLowerCase());
        if (found) activeProduct = found;
      }

      const productName = activeProduct.productName;
      const clientName =
        (query.client && query.client !== '-' ? query.client : null) ||
        activeProduct.clientName ||
        '-';
      const resolvedSobNo = activeProduct.sobNo || jobSheet.sobNo || sobNo || '-';

      // Query linked JobCardGenerate if generated
      const jobCardDoc = await JobCardGenerate.findOne({
        jobCardNo: jobSheetId,
        status: { $ne: 2 },
      })
        .select('jobCardNo sheetQuantity jobCardStatus date createdAt')
        .lean();

      const resolvedJobCardNo =
        (typeof jobCardDoc?.jobCardNo === 'string' ? jobCardDoc.jobCardNo : null) ||
        (jobCardDoc?._id ? `JC-${jobCardDoc._id.toString().slice(-6)}` : null);

      // Restrict process tracking to completed Job Sheets only
      const isJobSheetComplete = ['complete', 'completed'].includes(String(jobSheet.jobSheetStatus || '').toLowerCase());
      if (!isJobSheetComplete) {
        const availableJobCards = await buildAvailableJobCards();

        return {
          success: false,
          message: `Job Sheet (${jobSheet.jobCardNo || 'Selected'}) is currently pending preparation and has not been completed yet. Process tracking will begin once the Job Sheet is completed.`,
          jobCardNo: resolvedJobCardNo,
          jobSheetNo: jobSheet.jobCardNo || '-',
          hasJobCard: Boolean(resolvedJobCardNo),
          productName,
          clientName,
          sobNo: resolvedSobNo,
          products,
          processes: [],
          availableJobCards,
        };
      }

      // Target artwork detail for the active product
      const targetDetail =
        artWorkDetails.find((d) => String(d.sobNo).toLowerCase() === String(activeProduct.sobNo).toLowerCase()) ||
        firstDetail;

      // Check process requirements from artwork details and jobSheet with case-insensitive checks
      const isDieCutReq =
        String(targetDetail?.dieCut || '').toLowerCase().trim() === 'yes' ||
        targetDetail?.dieCut === true ||
        artWorkDetails.some((row) => String(row.dieCut || '').toLowerCase().trim() === 'yes' || row.dieCut === true) ||
        String(jobSheet.dieCut || '').toLowerCase().trim() === 'yes' ||
        jobSheet.isDieDrawingSent === true;

      const isPrintPlateReq =
        (() => {
          const tc = targetDetail?.printingFrontSide?.colors || {};
          const tbc = targetDetail?.printingBackSide?.colors || {};
          if (
            Object.values(tc).some((v) => v === true) ||
            Object.values(tbc).some((v) => v === true) ||
            (targetDetail?.frontPantoneInkCode && targetDetail.frontPantoneInkCode.length > 0) ||
            (targetDetail?.backPantoneInkCode && targetDetail.backPantoneInkCode.length > 0) ||
            Number(targetDetail?.frontColours || 0) > 0 ||
            Number(targetDetail?.backColours || 0) > 0
          ) {
            return true;
          }
          return (
            artWorkDetails.some((row) => {
              const colors = row.printingFrontSide?.colors || {};
              const backColors = row.printingBackSide?.colors || {};
              return (
                Object.values(colors).some((v) => v === true) ||
                Object.values(backColors).some((v) => v === true) ||
                (row.frontPantoneInkCode && row.frontPantoneInkCode.length > 0) ||
                (row.backPantoneInkCode && row.backPantoneInkCode.length > 0) ||
                Number(row.frontColours || 0) > 0 ||
                Number(row.backColours || 0) > 0
              );
            }) ||
            Number(jobSheet.frontColours || 0) > 0 ||
            Number(jobSheet.backColours || 0) > 0 ||
            jobSheet.isPrintingPlateSent === true
          );
        })();

      // Check Coating Master directly for any Coating ID referenced in artwork
      const allCoatingIds = [];
      artWorkDetails.forEach((row) => {
        const fc = Array.isArray(row.frontCoating) ? row.frontCoating : [row.frontCoating];
        const bc = Array.isArray(row.backCoating) ? row.backCoating : [row.backCoating];
        [...fc, ...bc].filter(Boolean).forEach((c) => {
          const rawId = c?._id || c?.id || c;
          if (rawId && mongoose.Types.ObjectId.isValid(String(rawId))) {
            allCoatingIds.push(new mongoose.Types.ObjectId(String(rawId)));
          }
        });
      });

      let hasDripoffCoating = false;
      if (allCoatingIds.length > 0) {
        const coatingDocs = await Coating.find({ _id: { $in: allCoatingIds } }).select('name').lean();
        hasDripoffCoating = coatingDocs.some((doc) => {
          const name = String(doc?.name || '').toLowerCase();
          return name.includes('drip') || name.includes('uv') || name.includes('gloss') || name.includes('matt');
        });
      }

      const isCoatingPlateReq =
        hasDripoffCoating ||
        artWorkDetails.some((row) => {
          const fc = Array.isArray(row.frontCoating) ? row.frontCoating : [row.frontCoating];
          const bc = Array.isArray(row.backCoating) ? row.backCoating : [row.backCoating];
          return [...fc, ...bc].some((c) => {
            const str = String(c?.name || c?.coating || (typeof c === 'string' && !mongoose.Types.ObjectId.isValid(c) ? c : '')).toLowerCase();
            return str.includes('drip') || str.includes('uv') || str.includes('gloss') || str.includes('matt');
          });
        }) ||
        String(jobSheet.coating || '').toLowerCase().includes('drip') ||
        String(jobSheet.spotUV || '').toLowerCase() === 'yes' ||
        jobSheet.isCoatingPlateSent === true;

      const isFoilsReq =
        Boolean(targetDetail?.foils || targetDetail?.foilsFrontSide || targetDetail?.foilsBackSide || targetDetail?.frontFoils || targetDetail?.backFoils) ||
        artWorkDetails.some((row) => Boolean(row.foils || row.foilsFrontSide || row.foilsBackSide || row.frontFoils || row.backFoils)) ||
        Boolean(jobSheet.foils && String(jobSheet.foils).toLowerCase() !== 'no' && jobSheet.foils !== '-') ||
        jobSheet.isFoilsSent === true;

      const isEmbossReq =
        Boolean(targetDetail?.emboss || targetDetail?.embossFrontSide || targetDetail?.embossBackSide || targetDetail?.dieCutEmboss) ||
        artWorkDetails.some((row) => Boolean(row.emboss || row.embossFrontSide || row.embossBackSide || row.dieCutEmboss)) ||
        Boolean(jobSheet.emboss && String(jobSheet.emboss).toLowerCase() !== 'no' && jobSheet.emboss !== '-') ||
        jobSheet.isEmbossSent === true;

      // Designer & Master Specification Fallbacks from Job Sheet & Query
      const passedDesigner = query.designer && query.designer !== '-' ? query.designer : null;
      const jsDesigner =
        (typeof jobSheet.designer === 'object' ? (jobSheet.designer?.name || jobSheet.designer?.userName) : null) ||
        (typeof jobSheet.designer === 'string' && jobSheet.designer ? jobSheet.designer : null);
      const defaultDesigner = passedDesigner || jsDesigner || targetDetail?.designer || firstDetail?.designer || '-';
      const defaultMachine = jobSheet.machineName || '-';

      const defaultFrontColors =
        jobSheet.frontColours != null && jobSheet.frontColours !== '' ? `${jobSheet.frontColours} Colors` :
          (firstDetail?.printingFrontSide?.colors ? Object.entries(firstDetail.printingFrontSide.colors).filter(([_, v]) => v).map(([k]) => k.toUpperCase()).join(', ') : '-');
      const defaultBackColors =
        jobSheet.backColours != null && jobSheet.backColours !== '' ? `${jobSheet.backColours} Colors` :
          (firstDetail?.printingBackSide?.colors ? Object.entries(firstDetail.printingBackSide.colors).filter(([_, v]) => v).map(([k]) => k.toUpperCase()).join(', ') : '-');

      // Ensure ONLY valid MongoDB ObjectIds are queried against ObjectId schema paths
      const candidateObjectIds = [
        jobSheetId,
        jobCardDoc?._id,
      ]
        .filter(Boolean)
        .filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
        .map((id) => (typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id));

      const candidateArtWorkObjectIds = [
        ...(Array.isArray(jobSheet.artWork) ? jobSheet.artWork : []),
        ...artWorkDetails.map((d) => d.artWorkId).filter(Boolean),
      ]
        .filter((id) => id && mongoose.Types.ObjectId.isValid(String(id)))
        .map((id) => (typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id));

      const cleanSobDigits = String(resolvedSobNo || '').replace(/\D/g, '');
      const stringJobCardNo = String(jobSheet.jobCardNo || '').trim();

      const orConditions = [];

      if (candidateObjectIds.length > 0) {
        orConditions.push(
          { jobCardNo: { $in: candidateObjectIds } },
          { jobCardNos: { $in: candidateObjectIds } },
          { 'items.jobCardNo': { $in: candidateObjectIds } }
        );
      }

      if (stringJobCardNo && stringJobCardNo !== '-') {
        orConditions.push(
          { reference: stringJobCardNo },
          { 'items.reference': stringJobCardNo }
        );
      }

      const processApprovalFilter = {
        $or: orConditions.length > 0 ? orConditions : [{ _id: null }],
        status: { $ne: 2 },
      };

      // Query all 5 process approval models in parallel
      const [dieDrawingDoc, printPlateDoc, coatingPlateDoc, foilsDoc, embossDoc] = await Promise.all([
        DieDrawing.findOne(processApprovalFilter)
          .populate('vendorName', 'vendorName email concernPersonEmail phone')
          .populate('designer', 'name userName email')
          .lean(),
        PrintingPlate.findOne(processApprovalFilter)
          .populate('vendorName', 'vendorName email concernPersonEmail phone')
          .populate('designerName', 'name userName email')
          .lean(),
        CoatingPlate.findOne(processApprovalFilter)
          .populate('vendorName', 'vendorName email concernPersonEmail phone')
          .populate('designerName', 'name userName email')
          .lean(),
        Foils.findOne(processApprovalFilter)
          .populate('vendorName', 'vendorName email concernPersonEmail phone')
          .lean(),
        Emboss.findOne(processApprovalFilter)
          .populate('vendorName', 'vendorName email concernPersonEmail phone')
          .populate('vendorId', 'vendorName email concernPersonEmail phone')
          .lean(),
      ]);

      // Collect and resolve any vendor ObjectIds across all 5 approval documents
      const candidateVendorIds = [
        dieDrawingDoc?.vendorName,
        dieDrawingDoc?.vendorId,
        printPlateDoc?.vendorName,
        printPlateDoc?.vendorId,
        coatingPlateDoc?.vendorName,
        coatingPlateDoc?.vendorId,
        foilsDoc?.vendorName,
        foilsDoc?.vendorId,
        embossDoc?.vendorName,
        embossDoc?.vendorId,
      ]
        .map((v) => (v?._id || v?.id || v))
        .filter((id) => id && mongoose.Types.ObjectId.isValid(String(id)))
        .map((id) => new mongoose.Types.ObjectId(String(id)));

      const vendorMap = new Map();
      if (candidateVendorIds.length > 0) {
        const resolvedVendors = await Vendor.find({ _id: { $in: candidateVendorIds } })
          .select('_id vendorName email concernPersonEmail phone')
          .lean();
        resolvedVendors.forEach((v) => {
          vendorMap.set(String(v._id), v);
        });
      }

      const formatProcess = (name, key, isRequired, isSentFromJs, doc) => {
        // Determine workflow category
        let workflowType = 'plate';
        if (key === 'die-drawing') {
          workflowType = 'die-drawing';
        } else if (key === 'foils' || key === 'emboss') {
          workflowType = 'foils-emboss';
        }

        // A process is active/moved only if sent from JS or approval doc exists
        const isMovedToProcess = Boolean(isSentFromJs) || Boolean(doc);

        // Extract real timestamps from plateTimestamps, plateLogs, or vendorResponses
        const rawLogs = Array.isArray(doc?.plateLogs) ? doc.plateLogs : [];
        const sentLog = rawLogs.find((l) => /sent\s+to\s+vendor|^sent\s+\d+/i.test(l.action) && !/not\s*sent/i.test(l.action));
        const viewedLog = rawLogs.find((l) => /viewed\s+by\s+vendor|vendor\s+viewed|download/i.test(l.action));
        const responseLog = rawLogs.find((l) => /response|replied|reply/i.test(l.action));
        const approvalLog = rawLogs.find((l) => /approv|reject|decision/i.test(l.action));

        const isActuallySent =
          Boolean(doc?.plateTimestamps?.sentDate) ||
          Boolean(sentLog) ||
          Boolean(doc?.plateStatus && (/sent\s+to\s+vendor|^sent\s+\d+/i.test(doc.plateStatus) && !/not\s*sent/i.test(doc.plateStatus))) ||
          Boolean(doc?.coatingPlateStatus && /^sent\s+\d+/i.test(doc.coatingPlateStatus)) ||
          Boolean(doc?.printingPlateStatus && /^sent\s+\d+/i.test(doc.printingPlateStatus));

        const sentDate =
          doc?.plateTimestamps?.sentDate ||
          sentLog?.timestamp ||
          (isActuallySent ? (doc?.updatedAt || doc?.createdAt) : null);

        const viewedDate =
          doc?.plateTimestamps?.viewedDate ||
          viewedLog?.timestamp ||
          (doc?.plateStatus && /viewed|seen/i.test(doc.plateStatus) ? doc.updatedAt : null) ||
          null;

        const vendorResponseDate =
          doc?.plateTimestamps?.vendorResponseDate ||
          doc?.vendorResponses?.[0]?.receivedAt ||
          responseLog?.timestamp ||
          null;

        const approvalDate =
          doc?.plateTimestamps?.approvalRejectionDate ||
          approvalLog?.timestamp ||
          null;

        let startDate = null;
        if (key === 'foils' || key === 'emboss') {
          startDate = doc?.createdAt || null;
        } else {
          // die-drawing, printing-plate, coating-plate: time it moved to process from jobsheet
          if (isMovedToProcess) {
            startDate = doc?.createdAt || jobSheet?.updatedAt || jobSheet?.createdAt || null;
          }
        }

        let plateStatus = 'Not Sent for Process Yet';
        let step = 0;
        let totalSteps = 4;
        let decision = null;

        if (workflowType === 'foils-emboss') {
          totalSteps = 3;
          const rawFe = String(doc?.foilsStatus || doc?.embossStatus || doc?.plateStatus || '').toLowerCase().trim();
          if (!isMovedToProcess) {
            plateStatus = 'Not Sent for Process Yet';
            step = 0;
          } else if (['complete', 'complete_child', 'completed', 'done'].includes(rawFe)) {
            plateStatus = 'Complete';
            step = 3;
          } else if (['draft', 'draft_child'].includes(rawFe)) {
            plateStatus = 'Draft';
            step = 2;
          } else {
            plateStatus = 'Ready to Send';
            step = 1;
          }
        } else if (workflowType === 'die-drawing') {
          totalSteps = 5;
          const rawDie = doc?.plateStatus || doc?.dieDrawingStatus;
          if (!isMovedToProcess) {
            plateStatus = 'Not Sent for Process Yet';
            step = 0;
          } else {
            const normDie = String(rawDie || '').toLowerCase().trim();
            if (!rawDie || normDie === 'not sent' || normDie === 'ready to send') {
              plateStatus = 'Ready to Send';
              step = 1;
            } else if (['sent to vendor', 'viewed', 'vendor response received', 'need corrections', 'approved', 'rejected'].includes(normDie) || Boolean(sentDate)) {
              plateStatus = rawDie;
              step = 2;
              if (['viewed', 'vendor response received', 'need corrections', 'approved', 'rejected'].includes(normDie) || Boolean(viewedDate)) {
                step = 3;
              }
              if (['vendor response received', 'need corrections', 'approved', 'rejected'].includes(normDie) || Boolean(vendorResponseDate)) {
                step = 4;
              }
              if (['approved', 'need corrections', 'rejected'].includes(normDie) || Boolean(approvalDate)) {
                step = 5;
                decision = ['approved', 'need corrections', 'rejected'].includes(normDie) ? rawDie : 'Approved';
              }
            } else {
              plateStatus = rawDie || 'Ready to Send';
              step = 1;
            }
          }
        } else {
          // Plate workflow (printing-plate, coating-plate)
          totalSteps = 4;
          const rawPlate = doc?.plateStatus || doc?.printingPlateStatus || doc?.coatingPlateStatus;
          const norm = String(rawPlate || '').toLowerCase().trim();
          const isPlateActuallySent = isActuallySent || (/sent\s+to\s+vendor|^sent\s+\d+/i.test(norm) && !/not\s*sent/i.test(norm));
          const isPlateViewed = Boolean(viewedDate) || (/viewed|seen/i.test(norm) && !/not\s*viewed/i.test(norm));

          if (!isMovedToProcess) {
            plateStatus = 'Not Sent for Process Yet';
            step = 0;
          } else if (['complete', 'completed', 'done'].includes(norm)) {
            plateStatus = 'Complete';
            step = 4;
          } else if (isPlateViewed) {
            plateStatus = 'Seen by Vendor';
            step = 3;
          } else if (isPlateActuallySent) {
            plateStatus = rawPlate && !/not\s*sent|ready|pending/i.test(rawPlate) ? rawPlate : 'Sent to Vendor';
            step = 2;
          } else {
            plateStatus = isSentFromJs ? 'Ready to Send' : 'Not Sent for Process Yet';
            step = isSentFromJs ? 1 : 0;
          }
        }

        const rawVendorId = String(doc?.vendorName?._id || doc?.vendorName || doc?.vendorId?._id || doc?.vendorId || '');
        const mappedVendor = vendorMap.get(rawVendorId);

        const vendorName =
          mappedVendor?.vendorName ||
          doc?.vendorName?.vendorName ||
          doc?.vendorName?.name ||
          doc?.vendorId?.vendorName ||
          doc?.vendorId?.name ||
          (typeof doc?.vendorName === 'string' && !mongoose.Types.ObjectId.isValid(doc.vendorName) ? doc.vendorName : null) ||
          (typeof doc?.vendorId === 'string' && !mongoose.Types.ObjectId.isValid(doc.vendorId) ? doc.vendorId : null) ||
          '-';

        const vendorEmail =
          mappedVendor?.email ||
          mappedVendor?.concernPersonEmail ||
          doc?.vendorEmail ||
          doc?.vendorName?.email ||
          doc?.vendorId?.email ||
          doc?.vendorName?.concernPersonEmail ||
          doc?.emailRecipients?.manualEmail ||
          '-';

        const designerName =
          (typeof doc?.designer === 'object' ? (doc?.designer?.name || doc?.designer?.userName) : null) ||
          (typeof doc?.designer === 'string' && doc.designer ? doc.designer : null) ||
          doc?.designerName ||
          defaultDesigner;

        const logs = Array.isArray(doc?.plateLogs) && doc.plateLogs.length > 0
          ? doc.plateLogs
            .map((l) => ({
              action: l.action,
              timestamp: l.timestamp,
              performedByName: l.performedByName || l.performedByRole || 'User',
              performedByRole: l.performedByRole || 'User',
              comments: l.comments || '',
              fileUrl: l.fileUrl || '',
            }))
            .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
          : [];

        // Synthesize activity log if plateLogs array is empty
        if (logs.length === 0) {
          if (step >= 5) {
            logs.push({
              action: plateStatus === 'Rejected' ? 'Rejected' : 'Approved',
              timestamp: doc?.plateTimestamps?.approvalRejectionDate || doc?.updatedAt || new Date(),
              performedByName: designerName !== '-' ? designerName : 'Designer',
              performedByRole: 'Designer',
              comments: doc?.designerCorrectionComments || 'Process Approved',
              fileUrl: doc?.plateFileUrl || '',
            });
          }
          if (step >= 4) {
            logs.push({
              action: 'Vendor Response Received',
              timestamp: doc?.plateTimestamps?.vendorResponseDate || doc?.updatedAt || new Date(),
              performedByName: vendorName !== '-' ? vendorName : 'Vendor',
              performedByRole: 'Vendor',
              comments: 'Vendor response received',
              fileUrl: '',
            });
          }
          if (step >= 3) {
            logs.push({
              action: 'Viewed',
              timestamp: doc?.plateTimestamps?.viewedDate || doc?.updatedAt || new Date(),
              performedByName: vendorName !== '-' ? vendorName : 'Vendor',
              performedByRole: 'Vendor',
              comments: 'Viewed / downloaded by vendor',
              fileUrl: '',
            });
          }
          if (step >= 2) {
            logs.push({
              action: 'Sent to Vendor',
              timestamp: doc?.plateTimestamps?.sentDate || doc?.sendingDate || doc?.createdAt || new Date(),
              performedByName: designerName !== '-' ? designerName : 'User',
              performedByRole: 'Designer',
              comments: doc?.plateRequirements || 'Plate email sent to vendor',
              fileUrl: doc?.plateFileUrl || '',
            });
          }
          if (isMovedToProcess) {
            logs.push({
              action: 'Moved to Process',
              timestamp: jobSheet.updatedAt || jobSheet.createdAt || new Date(),
              performedByName: designerName !== '-' ? designerName : 'System',
              performedByRole: 'System',
              comments: `Job Sheet (${jobSheet.jobCardNo || '-'}) prepared. Ready for ${name}.`,
              fileUrl: '',
            });
          }
        }

        // Build dynamic process technical specifications with parent Job Sheet fallbacks
        let specs = [];
        if (key === 'die-drawing') {
          specs = [
            { label: 'Mode', value: doc?.mode ? (doc.mode === 'new' ? 'New' : 'Repeat') : (jobSheet.jobCardFlag || 'New') },
            { label: 'Reference No', value: doc?.reference || jobSheet.jobCardNo || '-' },
            { label: 'Designer', value: designerName },
            { label: 'Die-Cut Required', value: isRequired ? 'Yes' : 'No' },
            { label: 'Die Ups', value: targetDetail?.ups || firstDetail?.ups || jobSheet.productInformation?.[0]?.ups || '-' },
            { label: 'Sheet Size', value: jobSheet.jobPaperSize || '-' },
          ];
        } else if (key === 'printing-plate') {
          const fcColors = doc?.printingFrontSide?.colors
            ? Object.entries(doc.printingFrontSide.colors).filter(([_, v]) => v).map(([k]) => k.toUpperCase()).join(', ')
            : '';
          const bcColors = doc?.printingBackSide?.colors
            ? Object.entries(doc.printingBackSide.colors).filter(([_, v]) => v).map(([k]) => k.toUpperCase()).join(', ')
            : '';
          specs = [
            { label: 'Printing Machine', value: doc?.printingPlateMachine || defaultMachine },
            { label: 'Plate Type', value: doc?.plateType || 'Printing Plate' },
            { label: 'Front Plates', value: doc?.noOfFrontPlate != null ? String(doc.noOfFrontPlate) : (jobSheet.frontColours != null ? String(jobSheet.frontColours) : '-') },
            { label: 'Back Plates', value: doc?.noOfBackPlate != null ? String(doc.noOfBackPlate) : (jobSheet.backColours != null ? String(jobSheet.backColours) : '-') },
            { label: 'Front Colors', value: fcColors || defaultFrontColors },
            { label: 'Back Colors', value: bcColors || defaultBackColors },
            { label: 'Designer', value: designerName },
            { label: 'Job Size', value: jobSheet.jobSize || '-' },
          ];
        } else if (key === 'coating-plate') {
          specs = [
            { label: 'Coating Machine', value: doc?.coatingPlateMachine || defaultMachine },
            { label: 'Plate Type', value: doc?.plateType || 'Coating Plate' },
            { label: 'No. of Plates', value: doc?.noOfPlate != null ? String(doc.noOfPlate) : (isCoatingPlateReq ? '1' : '-') },
            { label: 'Coating / Effect', value: doc?.colorCode || jobSheet.coating || jobSheet.spotUV || (isCoatingPlateReq ? 'Drip Effect / UV' : '-') },
            { label: 'Designer', value: designerName },
            { label: 'Job Size', value: jobSheet.jobSize || '-' },
          ];
        } else if (key === 'foils') {
          const foilTypeStr = Array.isArray(doc?.foilType) ? doc.foilType.join(', ') : (doc?.foilType || '-');
          specs = [
            { label: 'Foil Type', value: foilTypeStr !== '-' ? foilTypeStr : (jobSheet.foils || targetDetail?.frontFoils || targetDetail?.backFoils || firstDetail?.frontFoils || firstDetail?.backFoils || (isFoilsReq ? 'Foil' : '-')) },
            { label: 'Reference No', value: doc?.reference || doc?.referenceFront || doc?.referenceBack || jobSheet.jobCardNo || '-' },
            { label: 'Front Foil', value: doc?.foilsFront || targetDetail?.frontFoils || firstDetail?.frontFoils || (isFoilsReq ? 'Yes' : '-') },
            { label: 'Back Foil', value: doc?.foilsBack || targetDetail?.backFoils || firstDetail?.backFoils || '-' },
            { label: 'Front Ups', value: doc?.upsFoilsFront || targetDetail?.ups || firstDetail?.ups || '-' },
            { label: 'Designer', value: designerName },
          ];
        } else if (key === 'emboss') {
          specs = [
            { label: 'Reference No', value: doc?.reference || jobSheet.jobCardNo || '-' },
            { label: 'Emboss Front', value: doc?.embossFront || targetDetail?.emboss || firstDetail?.emboss || (isEmbossReq ? 'Yes' : '-') },
            { label: 'Emboss Back', value: doc?.embossBack || '-' },
            { label: 'Emboss Ups', value: doc?.ups || targetDetail?.ups || firstDetail?.ups || '-' },
            { label: 'Designer', value: designerName },
          ];
        }

        return {
          key,
          name,
          workflowType,
          isInHouse: false,
          isRequired,
          isMovedToProcess,
          plateStatus,
          step,
          totalSteps,
          decision,
          vendorName,
          vendorEmail,
          startDate,
          sentDate,
          viewedDate,
          vendorResponseDate,
          approvalDate,
          requirements: doc?.plateRequirements || '-',
          fileUrl: doc?.plateFileUrl || null,
          vendorRemarks: doc?.vendorResponses?.[0]?.comments || doc?.vendorRemarks || doc?.vendorComments || doc?.designerCorrectionComments || null,
          designerComments: doc?.designerCorrectionComments || null,
          specs,
          logs,
        };
      };

      const allProcesses = [
        formatProcess('Die Drawing', 'die-drawing', isDieCutReq, jobSheet.isDieDrawingSent === true, dieDrawingDoc),
        formatProcess('Printing Plate', 'printing-plate', isPrintPlateReq, jobSheet.isPrintingPlateSent === true, printPlateDoc),
        formatProcess('Coating Plate', 'coating-plate', isCoatingPlateReq, jobSheet.isCoatingPlateSent === true, coatingPlateDoc),
        formatProcess('Foils', 'foils', isFoilsReq, jobSheet.isFoilsSent === true, foilsDoc),
        formatProcess('Emboss', 'emboss', isEmbossReq, jobSheet.isEmbossSent === true, embossDoc),
      ];

      // Only include processes that are selected/required for this Job Card (or already moved to process)
      const selectedProcesses = allProcesses.filter((p) => p.isRequired || p.isMovedToProcess);
      const processes = selectedProcesses.length > 0 ? selectedProcesses : allProcesses;

      const availableJobCards = await buildAvailableJobCards();

      return {
        success: true,
        jobSheetId: jobSheet._id,
        jobCardNo: resolvedJobCardNo,
        jobSheetNo: jobSheet.jobCardNo || '-',
        hasJobCard: Boolean(resolvedJobCardNo),
        productName,
        clientName,
        sobNo: resolvedSobNo,
        products,
        processes,
        availableJobCards,
      };
    } catch (err) {
      logger.error('Error in getJobCardProcessTrack:', err);
      return {
        success: false,
        message: err.message || 'Error tracking Job Card processes',
        processes: [],
      };
    }
  }
}

const reportsService = new ReportsService();

// Pre-warm product-wise progress cache shortly after startup so initial user request is instant (<0.1ms)
setTimeout(() => {
  reportsService._rebuildProductWiseProgress().catch((err) => {
    logger.error('Initial pre-warm of product-wise progress failed:', err);
  });
}, 3000);

// Pre-warm pending quantity report cache shortly after startup so initial user request is instant (<40ms)
setTimeout(() => {
  reportsService.prewarmPendingQtyCache().catch((err) => {
    logger.error('Initial pre-warm of pending qty report failed:', err);
  });
}, 4000);

module.exports = reportsService;
