/**
 * Master Module - Validators Index
 */

const bindingValidator = require('./binding.validator');
const categoryValidator = require('./category.validator');
const clientValidator = require('./client.validator');
const coatingValidator = require('./coating.validator');
const departmentValidator = require('./department.validator');
const designationValidator = require('./designation.validator');
const embossBlockValidator = require('./embossBlock.validator');
const foilsBlockValidator = require('./foilsBlock.validator');
const inkAndChemicalValidator = require('./inkAndChemical.validator');
const laminationValidator = require('./lamination.validator');
const machineValidator = require('./machine.validator');
const offsetDieValidator = require('./offsetDie.validator');
const orderModeValidator = require('./orderMode.validator');
const paperValidator = require('./paper.validator');
const paperTypeValidator = require('./paperType.validator');
const pestingValidator = require('./pesting.validator');
const productValidator = require('./product.validator');
const supplierValidator = require('./supplier.validator');
const vendorValidator = require('./vendor.validator');

module.exports = {
  bindingValidator,
  categoryValidator,
  clientValidator,
  coatingValidator,
  departmentValidator,
  designationValidator,
  embossBlockValidator,
  foilsBlockValidator,
  inkAndChemicalValidator,
  laminationValidator,
  machineValidator,
  offsetDieValidator,
  orderModeValidator,
  paperValidator,
  paperTypeValidator,
  pestingValidator,
  productValidator,
  supplierValidator,
  vendorValidator,
};
