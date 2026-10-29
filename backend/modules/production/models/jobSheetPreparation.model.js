const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const artWorkBatchSchema = new mongoose.Schema(
  {
    batchId: {
      type: String,
    },
    batchName: {
      type: String,
    },
    orderQty: {
      type: Number,
    },
    productionQty: {
      type: Number,
    },
    pendingQty: {
      type: Number,
    },
    openingPendingQty: {
      type: Number,
      default: null,
    },
    completedProductionQty: {
      type: Number,
      default: 0,
    },
    pendingQtyManuallyClosed: {
      type: Boolean,
      default: false,
    },
    pendingQtyManuallyClosedReason: {
      type: String,
      default: "",
    },
    setToZeroReason: { type: String, default: null },
    setToZeroReasonUser: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    setToZeroReasonText: { type: String, default: null },
    setToZeroDisplayReason: { type: String, default: null },
    setToZeroAt: { type: Date, default: null },
    setToZeroBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    setToZeroPreviousPendingQty: { type: Number, default: null },
    ups: {
      type: Number,
    },
  },
  {
    _id: false,
  }
);

const artWorkDetailsSchema = new mongoose.Schema(
  {
    artWorkId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ArtWork",
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    },
    sobNo: {
      type: String,
    },
    artWorkNo: {
      type: String,
    },
    artWork: {
      type: String,
    },
    jobType: {
      type: String,
    },
    clientName: {
      type: String,
    },
    poNo: {
      type: String,
    },
    productName: {
      type: String,
    },
    paper: {
      type: String,
    },
    nvz: {
      type: [String],
      default: [],
    },
    otherNvz: {
      type: String,
      default: "",
    },
    gsm: {
      type: Number,
    },
    ups: {
      type: Number,
    },
    orderQuantity: {
      type: Number,
    },
    productionQty: {
      type: Number,
    },
    pendingQty: {
      type: Number,
    },
    openingPendingQty: {
      type: Number,
      default: null,
    },
    completedProductionQty: {
      type: Number,
      default: 0,
    },
    pendingQtyManuallyClosed: {
      type: Boolean,
      default: false,
    },
    pendingQtyManuallyClosedReason: {
      type: String,
      default: "",
    },
    setToZeroReason: { type: String, default: null },
    setToZeroReasonUser: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    setToZeroReasonText: { type: String, default: null },
    setToZeroDisplayReason: { type: String, default: null },
    setToZeroAt: { type: Date, default: null },
    setToZeroBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    setToZeroPreviousPendingQty: { type: Number, default: null },
    artWorkBatches: [artWorkBatchSchema],
    printingFrontSide: {
      type: Object,
    },
    frontPantoneInkCode: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "InkAndChemical",
      },
    ],
    printingBackSide: {
      type: Object,
    },
    backPantoneInkCode: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "InkAndChemical",
      },
    ],
    frontCoating: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Coating",
      },
    ],
    backCoating: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Coating",
      },
    ],
    frontUv: {
      type: String,
    },
    backUv: {
      type: String,
    },
    frontFoils: {
      type: String,
    },
    frontFoilsDetails: [{
      type: String,
    }],
    backFoils: {
      type: String,
    },
    backFoilsDetails: [{
      type: String,
    }],
    emboss: {
      type: String,
    },
    dieCut: {
      type: String,
    },
    dieCutEmboss: {
      type: String,
    },
    pesting: {
      type: String,
    },
    backToBackPesting: {
      type: String,
    },
    windowPesting: {
      type: String,
    },
    frontLamination: [{
      type: String,
    }],
    backLamination: [{
      type: String,
    }],
    cutting: {
      type: String,
    },
    folding: {
      type: String,
    },
    binding: {
      type: String,
    },
    artWorkStatus: {
      type: String,
    },
    markAsFinalRevision: {
      type: Boolean,
      default: false,
    },
    sendForApprovalStatus: {
      type: String,
    },
    correctionRequire: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

const jobSheetPreparationSchema = new mongoose.Schema(
  {
    jobCardNo: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      default: null,
    },
    paperType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    },
    paperTypes: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "PaperType",
      },
    ],
    artWork: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ArtWork",
      },
    ],
    jobPaperSize: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    jobSheetQuantity: {
      type: String,
    },
    frontImage: {
      type: String,
    },
    backImage: {
      type: String,
    },
    designer: {
      type: String,
    },
    machineName: {
      type: String,
    },
    quality: {
      type: String,
    },
    mill: {
      type: String,
    },
    wastage: {
      type: Number,
    },
    jobSize: {
      type: String,
    },
    totalSheet: {
      type: Number,
    },
    paperCut: {
      type: Number,
    },
    trimWaste: {
      type: String,
    },
    sheetQuantity: {
      type: Number,
    },
    frontColours: {
      type: Number,
    },
    backColours: {
      type: Number,
    },
    printingFrontSide: {
      type: Object,
    },
    printingBackSide: {
      type: Object,
    },
    coating: {
      type: String,
    },
    foils: {
      type: String,
    },
    spotUV: {
      type: String,
    },
    emboss: {
      type: String,
    },

    nvz: {
      type: String,
    },
    pesting: {
      type: String,
    },
    backToBackPesting: {
      type: String,
    },
    window: {
      type: String,
    },
    frontLamination: {
      type: String,
    },
    backLamination: {
      type: String,
    },
    processDetails: {
      type: String,
    },
    productInformation: [
      {
        product: { type: String },
        ups: { type: String },
        orderQty: { type: Number },
        artwork: { type: String },
        soNumber: { type: String },
      },
    ],
    artWorkDetails: [artWorkDetailsSchema],
    jobSheetStatus: {
      type: String,
    },
    completedAt: {
      type: Date,
    },
    jobCardFlag: {
      type: String,
    },
    isDieDrawingSent: {
      type: Boolean,
      default: false,
    },
    isPrintingPlateSent: {
      type: Boolean,
      default: false,
    },
    isCoatingPlateSent: {
      type: Boolean,
      default: false,
    },
    isFoilsSent: {
      type: Boolean,
      default: false,
    },
    isEmbossSent: {
      type: Boolean,
      default: false,
    },
    extraNotes: {
      type: String,
      maxlength: [500, "maximum 500 characters allowed"],
    },
    poDate: {
      type: Date,
    },
    status: {
      type: Number,
      required: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

jobSheetPreparationSchema.plugin(auditPlugin, { modelName: 'JobSheetPreparation' });

jobSheetPreparationSchema.index({ status: 1, createdAt: -1 });
jobSheetPreparationSchema.index({ status: 1, updatedAt: -1 });
jobSheetPreparationSchema.index({ jobSheetNo: 1 });
jobSheetPreparationSchema.index({ jobCardNo: 1 });
jobSheetPreparationSchema.index({ status: 1, 'artWorkDetails.artWorkId': 1 });
jobSheetPreparationSchema.index({ status: 1, artwork: 1 });
jobSheetPreparationSchema.index({ status: 1, jobSheetStatus: 1 });
jobSheetPreparationSchema.index({ status: 1, jobCardFlag: 1 });
// Job sheets of an artwork
jobSheetPreparationSchema.index({ artWork: 1 });

const JobSheetPreparation = mongoose.model(
  "JobSheetPreparation",
  jobSheetPreparationSchema
);

module.exports = JobSheetPreparation;
