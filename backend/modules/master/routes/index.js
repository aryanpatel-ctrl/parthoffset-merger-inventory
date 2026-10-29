/**
 * Master Module - Routes Index
 */

const express = require('express');
const router = express.Router();

// Import all routes
const bindingRoutes = require('./binding.routes');
const categoryRoutes = require('./category.routes');
const clientRoutes = require('./client.routes');
const coatingRoutes = require('./coating.routes');
const departmentRoutes = require('./department.routes');
const designationRoutes = require('./designation.routes');
const embossBlockRoutes = require('./embossBlock.routes');
const foilsBlockRoutes = require('./foilsBlock.routes');
const inkAndChemicalRoutes = require('./inkAndChemical.routes');
const laminationRoutes = require('./lamination.routes');
const machineRoutes = require('./machine.routes');
const offsetDieRoutes = require('./offsetDie.routes');
const orderModeRoutes = require('./orderMode.routes');
const paperRoutes = require('./paper.routes');
const paperTypeRoutes = require('./paperType.routes');
const pestingRoutes = require('./pesting.routes');
const productRoutes = require('./product.routes');
const supplierRoutes = require('./supplier.routes');
const vendorRoutes = require('./vendor.routes');
const locationRoutes = require('./location.routes');

// Mount routes
router.use('/binding', bindingRoutes);
router.use('/category', categoryRoutes);
router.use('/client', clientRoutes);
router.use('/coating', coatingRoutes);
router.use('/department', departmentRoutes);
router.use('/designation', designationRoutes);
router.use('/emboss-block', embossBlockRoutes);
router.use('/foils-block', foilsBlockRoutes);
router.use('/ink-and-chemical', inkAndChemicalRoutes);
router.use('/lamination', laminationRoutes);
router.use('/machine', machineRoutes);
router.use('/offset-die', offsetDieRoutes);
router.use('/order-mode', orderModeRoutes);
router.use('/paper', paperRoutes);
router.use('/paper-type', paperTypeRoutes);
router.use('/pesting', pestingRoutes);
router.use('/product', productRoutes);
router.use('/supplier', supplierRoutes);
router.use('/vendor', vendorRoutes);
router.use('/location', locationRoutes);

module.exports = router;
