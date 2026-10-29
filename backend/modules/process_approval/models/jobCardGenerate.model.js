const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const artWorkBatchSchema = new mongoose.Schema(
  {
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
    completedProductionQty: {
      type: Number,
      default: 0,
    },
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
    nvz: {
      type: [String],
      default: [],
    },
    otherNvz: {
      type: String,
      default: "",
    },
    paper: {
      type: String,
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
    completedProductionQty: {
      type: Number,
      default: 0,
    },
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
    markAsFinalRevision: {
      type: Boolean,
      default: false,
    },
    artWorkStatus: {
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
  },
  {
    timestamps: true,
  }
);



const JobCardGenerateSchema = new mongoose.Schema(
  {
    jobCardNo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "JobSheetPreparation",
    },
    artWorkDetails: [artWorkDetailsSchema],
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
    },
    date: {
      type: Date,
    },
    paperType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    },
    gsm: {
      type: Number,
    },
    quality: {
      type: String,
    },
    mill: {
      type: String,
    },
    sheetSize: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    jobSheetQuantity: {
      // type: mongoose.Schema.Types.ObjectId,
      // ref: "JobSheetPreparation",
      type: Number,
    },
    wastage: {
      type: Number,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    jobSize: {
      type: String,
    },
    totalSheet: {
      //   type: mongoose.Schema.Types.ObjectId,
      //   ref: "JobSheetPreparation",
      type: Number,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    paperCut: {
      type: Number,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    trimWaste: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    sheetQuantity: {
      type: Number,
    },
    paperSheetQty: {
      type: Number,
    },
    totalJobSheetQty: {
      type: Number,
    },
    printingFrontSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    printingBackSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    frontColours: {
      type: Number,
    },
    backColours: {
      type: Number,
    },
    frontPlates: {
      type: Number,
    },
    backPlates: {
      type: Number,
    },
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
    frontLamination: {
      type: String,
    },
    backLamination: {
      type: String,
    },
    frontFoils: {
      type: String,
    },
    backFoils: {
      type: String,
    },
    frontUv: {
      type: String,
    },
    backUv: {
      type: String,
    },
    emboss: {
      type: String,
    },
    dieCut: {
      type: String,
    },
    dieCutEmboss: {
      type: String,
    },
    cutting: {
      type: String,
    },
    folding: {
      type: String,
    },
    binding: {
      type: String,
    },
    frontFoilsDetails: [{
      type: String,
    }],
    backFoilsDetails: [{
      type: String,
    }],
    nvz: {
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
    processDetails: {
      type: String,
    },
    jobCardStatus: {
      type: String,
      enum: ['pending', 'stock_available', 'stock_shortfall', 'complete'],
      default: 'pending',
    },
    // Stock Verification Fields
    stockVerifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    stockVerifiedAt: {
      type: Date,
    },
    stockRemarks: {
      type: String,
      maxlength: [500, "maximum 500 characters allowed"],
    },
    stockVerificationResult: {
      type: String,
      enum: ['all_available', 'partial_shortfall', 'not_verified'],
      default: 'not_verified',
    },
    shortfallItems: [{
      itemType: {
        type: String,
        enum: ['paper', 'ink', 'films', 'packing', 'other'],
      },
      item: {
        type: mongoose.Schema.Types.ObjectId,
        refPath: 'shortfallItems.itemModel',
      },
      itemModel: {
        type: String,
        enum: ['Paper', 'InkAndChemical'],
      },
      itemName: { type: String },
      required: { type: Number },
      available: { type: Number },
      shortfall: { type: Number },
      unit: { type: String },
    }],
    // Material Requisition linkage (Phase 1)
    mrCreated: {
      type: Boolean,
      default: false,
    },
    materialRequisitionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MaterialRequisition',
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
  { timestamps: true }
);

JobCardGenerateSchema.index({ status: 1, createdAt: -1 });
JobCardGenerateSchema.index({ status: 1, updatedAt: -1 });
JobCardGenerateSchema.index({ jobCardNo: 1 });
JobCardGenerateSchema.index({ 'artWorkDetails.artWorkId': 1 });

JobCardGenerateSchema.plugin(auditPlugin, { modelName: 'JobCardGenerate' });

// Job card of a job sheet / of an MR
JobCardGenerateSchema.index({ materialRequisitionId: 1 });

const JobCardGenerate = mongoose.model(
  "JobCardGenerate",
  JobCardGenerateSchema
);

module.exports = JobCardGenerate;
