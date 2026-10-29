const mongoose = require('mongoose');
const auditPlugin = require("../../../utils/auditPlugin");

const coatingPlateSchema = new mongoose.Schema({
    jobCardNo: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "JobSheetPreparation",
    },
    designerName: {
        type: String,
    },
    plateType: {
        type: String,
    },
    vendorName: {
        type: String,
    },
    coatingPlateMachine: {
        type: String,
    },
    date: {
        type: Date,
    },
    noOfPlate: {
        type: Number,
    },
    extraPlate: {
        type: Boolean,
    },
    noOfExtraPlates: {
        type: Number,
        default: 0,
    },
    colorCode: {
        type: String,
    },
    extraPlateReason: {
        type: String,
    },
    otherReason: {
        type: String,
    },
    extraPlateDate: {
        type: Date,
    },
    coatingPlateStatus: {
        type: String,
    },
    previousStatus: {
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
}, { timestamps: true });

coatingPlateSchema.index({ status: 1, createdAt: -1 });
coatingPlateSchema.index({ status: 1, updatedAt: -1 });
coatingPlateSchema.index({ artWorkId: 1, status: 1 });

coatingPlateSchema.plugin(auditPlugin, { modelName: 'CoatingPlate' });

// Process records of a job sheet
coatingPlateSchema.index({ jobCardNo: 1 });

const CoatingPlate = mongoose.model("CoatingPlate", coatingPlateSchema);

module.exports = CoatingPlate;

