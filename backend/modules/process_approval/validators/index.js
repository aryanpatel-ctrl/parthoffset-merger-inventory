/**
 * Process Approval Module Validators
 * Exports all validators for the process_approval module
 */

module.exports = {
  coatingPlate: require('./coatingPlate.validator'),
  dieDrawing: require('./dieDrawing.validator'),
  emboss: require('./emboss.validator'),
  foils: require('./foils.validator'),
  printingPlate: require('./printingPlate.validator'),
  jobCardGenerate: require('./jobCardGenerate.validator'),
};
