const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const FoilsSchema = new mongoose.Schema(
    {
         artWorkId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ArtWork",
        },
        jobCardNo: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "JobSheetPreparation",
        },
        jobCardNos: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "JobSheetPreparation",
        }],
        selectedFoilIds: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "Foils",
        }],
        secondaryFoilIds: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "Foils",
        }],
        items: [{
            artWorkId: { type: mongoose.Schema.Types.ObjectId, ref: "ArtWork" },
            jobCardNo: { type: mongoose.Schema.Types.ObjectId, ref: "JobSheetPreparation" },
            productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
            productName: { type: String },
            sobNo: { type: String },
            ups: { type: String },
            upsFoilsFront: { type: String },
            upsFoilsBack: { type: String },
            reference: { type: String },
            referenceFront: { type: String },
            referenceBack: { type: String },
            foilType: [String],
            foilsFront: { type: String },
            foilsBack: { type: String },
        }],
        mode: {
            type: String,
        },
        modeFront: {
            type: String,
            default: 'new',
        },
        modeBack: {
            type: String,
            default: 'new',
        },
        sendForBlockMaking: {
            type: Boolean,
        },
        reference: {
            type: String,
        },
        referenceFront: {
            type: String,
        },
        referenceBack: {
            type: String,
        },
        productId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
        },
        foilsFront: {
            type: String,
        },
        foilsBack: {
            type: String,
        },
        vendorName: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Vendor",
        },
        designerName: {
            type: String,
        },
        upsFoilsFront: {
            type: String,
        },
        upsFoilsBack: {
            type: String,
        },
        date: {
            type: Date,
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        foilsFrontDesc: {
            type: String,
        },
        foilsBackDesc: {
            type: String,
        },
        foilsColorFront: {
            type: String,
        },
        foilsColorBack: {
            type: String,
        },
        foilsStatus: {
            type: String,
        },
        sendPlate: {
            type: String,
            enum: ["Yes", "No"],
            default: "No",
        },
        plateStatus: {
            type: String,
            default: "Not Sent",
        },
        plateFileUrl: {
            type: String,
        },
        foilsImage: {
            type: String,
        },
        plateRequirements: {
            type: String,
        },
        emailRecipients: {
            sendToVendor: { type: Boolean, default: false },
            sendToManual: { type: Boolean, default: false },
            manualEmail: { type: String, trim: true },
        },
        plateLogs: [
            {
                action: { type: String, required: true },
                timestamp: { type: Date, default: Date.now },
                performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
                performedByName: { type: String },
                performedByRole: { type: String },
                comments: { type: String },
                fileUrl: { type: String },
                token: { type: String },
            },
        ],
        plateToken: {
            type: String,
        },
        plateMessageId: {
            type: String,
        },
        vendorResponses: [
            {
                fileUrl: { type: String },
                comments: { type: String },
                emailFrom: { type: String },
                emailMessageId: { type: String },
                receivedAt: { type: Date, default: Date.now },
            },
        ],
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        status: {
            type: Number,
            required: true,
        }
    },
    {
        timestamps: true,
    }
);

FoilsSchema.index({ status: 1, createdAt: -1 });
FoilsSchema.index({ status: 1, updatedAt: -1 });
FoilsSchema.index({ artWorkId: 1, status: 1 });

FoilsSchema.plugin(auditPlugin, { modelName: 'Foils' });

// Process records of a job sheet
FoilsSchema.index({ jobCardNo: 1 });
FoilsSchema.index({ artWorkId: 1 });

const Foils = mongoose.model("Foils", FoilsSchema);

module.exports = Foils;
