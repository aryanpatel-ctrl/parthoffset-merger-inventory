const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const EmbossSchema = new mongoose.Schema(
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
        selectedEmbossIds: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "Emboss",
        }],
        secondaryEmbossIds: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "Emboss",
        }],
        items: [{
            artWorkId: { type: mongoose.Schema.Types.ObjectId, ref: "ArtWork" },
            jobCardNo: { type: mongoose.Schema.Types.ObjectId, ref: "JobSheetPreparation" },
            productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
            productName: { type: String },
            sobNo: { type: String },
            ups: { type: String },
            upsEmboss: { type: String },
            reference: { type: String },
            referenceId: { type: String },
            embossType: [{ type: String }],
        }],
        mode: {
            type: String,
            default: 'new',
        },
        sendForBlockMaking: {
            type: Boolean,
        },
        reference: {
            type: String,
        },
        productId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
        },
        emboss: {
            type: String,
        },
        embossType: [{
            type: String,
        }],
        vendorId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Vendor",
        },
        vendorName: {
            type: String,
        },
        upsEmboss: {
            type: String,
        },
        designerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        designerName: {
            type: String,
        },
        date: {
            type: Date,
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        sendForBlock: {
            type: String,
        },
        embossDesc: {
            type: String,
        },
        embossStatus: {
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
        embossImage: {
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

EmbossSchema.index({ status: 1, createdAt: -1 });
EmbossSchema.index({ status: 1, updatedAt: -1 });
EmbossSchema.index({ artWorkId: 1, status: 1 });

EmbossSchema.plugin(auditPlugin, { modelName: 'Emboss' });

// Process records of a job sheet
EmbossSchema.index({ jobCardNo: 1 });
EmbossSchema.index({ artWorkId: 1 });

const Emboss = mongoose.model("Emboss", EmbossSchema);

module.exports = Emboss;
