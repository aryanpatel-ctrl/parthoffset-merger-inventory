/**
 * Master Module - Models Index
 */

module.exports = {
  Department: require('./department.model'),
  Designation: require('./designation.model'),
  Client: require('./client.model'),
  Vendor: require('./vendor.model'),
  Supplier: require('./supplier.model'),
  Product: require('./product.model'),
  Machine: require('./machine.model'),
  Category: require('./category.model'),
  Paper: require('./paper.model'),
  PaperType: require('./paperType.model'),
  InkAndChemical: require('./inkAndChemical.model'),
  OffsetDie: require('./offsetDie.model'),
  EmbossBlock: require('./embossBlock.model'),
  FoilsBlock: require('./foilsBlock.model'),
  Coating: require('./coating.model'),
  Lamination: require('./lamination.model'),
  Pesting: require('./pesting.model'),
  Binding: require('./binding.model'),
  OrderMode: require('./orderMode.model'),
};
