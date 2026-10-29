const shippingLabelService = require('../services/shippingLabel.service');
const generateShippingLabelPdf = require('../utils/generateShippingLabelPdf');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');

/**
 * Get all shipping labels (paginated, sorted by createdAt desc)
 * GET /admin/shipping-label
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await shippingLabelService.getAll(req.query);
  ApiResponse.success('Shipping labels fetched successfully', result).send(res);
});

/**
 * Get single shipping label by ID
 * GET /admin/shipping-label/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const doc = await shippingLabelService.getById(req.params.id);
  if (!doc) {
    throw ApiError.notFound('Shipping label record not found');
  }
  ApiResponse.success('Shipping label fetched successfully', doc).send(res);
});

const validateNosAndBundle = (nos, bundle, quantityStr) => {
  const hasNos = nos != null && nos !== '';
  const hasBundle = bundle != null && bundle !== '';

  if (hasNos && !hasBundle) {
    throw ApiError.badRequest('Please provide both NOS and Bundle, or leave both empty.');
  }
  if (!hasNos && hasBundle) {
    throw ApiError.badRequest('Please provide both NOS and Bundle, or leave both empty.');
  }

  if (hasNos && hasBundle) {
    const nosNum = Number(nos);
    const bundleNum = Number(bundle);

    if (isNaN(nosNum) || nosNum < 1) {
      throw ApiError.badRequest('NOS must be a valid number greater than 0.');
    }
    if (isNaN(bundleNum) || bundleNum < 1) {
      throw ApiError.badRequest('Bundle must be a valid number greater than 0.');
    }
  }
};

/**
 * Create a new shipping label and stream generated PDF back
 * POST /admin/shipping-label
 */
exports.create = asyncHandler(async (req, res) => {
  const { companyName, senderCompanyName, contact, productName, packing, quantity, shippingAddress, deliveryAtType, consigneeName, consigneeAddress, consigneeGst, billingAddress, totalBoxes, partialShipperHandling, nos, bundle, shipperDimension, netWt, grossWt } = req.body;

  if (!companyName || !shippingAddress || !billingAddress || totalBoxes === undefined || totalBoxes === null) {
    throw ApiError.badRequest('Please provide all required fields: companyName, shippingAddress, billingAddress, totalBoxes');
  }

  const parsedBoxes = Number(totalBoxes);
  if (isNaN(parsedBoxes) || parsedBoxes < 1) {
    throw ApiError.badRequest('Total boxes must be a valid number greater than or equal to 1');
  }

  // Validate NOS x Bundle matches Quantity if provided
  validateNosAndBundle(nos, bundle, quantity);

  // Save record to DB
  const doc = await shippingLabelService.create({
    companyName: String(companyName).trim(),
    senderCompanyName: senderCompanyName ? String(senderCompanyName).trim() : '',
    contact: contact ? String(contact).trim() : '',
    productName: productName ? String(productName).trim() : '',
    packing: packing ? String(packing).trim() : '',
    quantity: quantity ? String(quantity).trim() : '',
    shippingAddress: String(shippingAddress).trim(),
    deliveryAtType: deliveryAtType ? String(deliveryAtType).trim() : 'office',
    consigneeName: consigneeName ? String(consigneeName).trim() : '',
    consigneeAddress: consigneeAddress ? String(consigneeAddress).trim() : '',
    consigneeGst: consigneeGst ? String(consigneeGst).trim() : '',
    billingAddress: String(billingAddress).trim(),
    totalBoxes: parsedBoxes,
    partialShipperHandling: partialShipperHandling ? String(partialShipperHandling).trim() : '',
    nos: nos != null && nos !== '' ? Number(nos) : null,
    bundle: bundle != null && bundle !== '' ? Number(bundle) : null,
    shipperDimension: shipperDimension ? String(shipperDimension).trim() : '',
    netWt: netWt ? String(netWt).trim() : '',
    grossWt: grossWt ? String(grossWt).trim() : '',
  }, req.user);

  if (req.query.download === 'true') {
    const pdfBuffer = await generateShippingLabelPdf({
      companyName: doc.companyName,
      senderCompanyName: doc.senderCompanyName,
      contact: doc.contact,
      productName: doc.productName,
      packing: doc.packing,
      quantity: doc.quantity,
      nos: doc.nos,
      bundle: doc.bundle,
      shipperDimension: doc.shipperDimension,
      netWt: doc.netWt,
      grossWt: doc.grossWt,
      shippingAddress: doc.shippingAddress,
      billingAddress: doc.billingAddress,
      totalBoxes: doc.totalBoxes,
      partialShipperHandling: doc.partialShipperHandling,
    });

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="shipping_labels_${doc.totalBoxes}_boxes.pdf"`,
      'Content-Length': pdfBuffer.length,
      'X-Shipping-Label-Id': doc._id.toString(),
    });

    return res.send(pdfBuffer);
  }

  res.status(201).json(new ApiResponse(201, doc, 'Shipping label created successfully'));
});

/**
 * Update an existing shipping label
 * PUT /admin/shipping-label/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const { companyName, senderCompanyName, contact, productName, packing, quantity, shippingAddress, deliveryAtType, consigneeName, consigneeAddress, consigneeGst, billingAddress, totalBoxes, partialShipperHandling, nos, bundle, shipperDimension, netWt, grossWt } = req.body;

  const existingDoc = await shippingLabelService.getById(req.params.id);
  if (!existingDoc) {
    throw ApiError.notFound('Shipping label record not found');
  }

  const finalNos = nos !== undefined ? nos : existingDoc.nos;
  const finalBundle = bundle !== undefined ? bundle : existingDoc.bundle;
  const finalQty = quantity !== undefined ? quantity : existingDoc.quantity;

  validateNosAndBundle(finalNos, finalBundle, finalQty);

  const updateData = {};
  if (companyName !== undefined) updateData.companyName = String(companyName).trim();
  if (senderCompanyName !== undefined) updateData.senderCompanyName = String(senderCompanyName).trim();
  if (contact !== undefined) updateData.contact = String(contact).trim();
  if (productName !== undefined) updateData.productName = String(productName).trim();
  if (packing !== undefined) updateData.packing = String(packing).trim();
  if (quantity !== undefined) updateData.quantity = String(quantity).trim();
  if (nos !== undefined) updateData.nos = nos != null && nos !== '' ? Number(nos) : null;
  if (bundle !== undefined) updateData.bundle = bundle != null && bundle !== '' ? Number(bundle) : null;
  if (shipperDimension !== undefined) updateData.shipperDimension = String(shipperDimension).trim();
  if (netWt !== undefined) updateData.netWt = String(netWt).trim();
  if (grossWt !== undefined) updateData.grossWt = String(grossWt).trim();
  if (shippingAddress !== undefined) updateData.shippingAddress = String(shippingAddress).trim();
  if (deliveryAtType !== undefined) updateData.deliveryAtType = String(deliveryAtType).trim();
  if (consigneeName !== undefined) updateData.consigneeName = String(consigneeName).trim();
  if (consigneeAddress !== undefined) updateData.consigneeAddress = String(consigneeAddress).trim();
  if (consigneeGst !== undefined) updateData.consigneeGst = String(consigneeGst).trim();
  if (billingAddress !== undefined) updateData.billingAddress = String(billingAddress).trim();
  if (partialShipperHandling !== undefined) updateData.partialShipperHandling = String(partialShipperHandling).trim();
  if (totalBoxes !== undefined && totalBoxes !== null) {
    const parsed = Number(totalBoxes);
    if (isNaN(parsed) || parsed < 1) {
      throw ApiError.badRequest('Total boxes must be a valid number greater than or equal to 1');
    }
    updateData.totalBoxes = parsed;
  }

  const doc = await shippingLabelService.update(req.params.id, updateData, req.user);
  if (!doc) {
    throw ApiError.notFound('Shipping label record not found');
  }

  // If query parameter download=true, stream regenerated PDF back
  if (req.query.download === 'true') {
    const pdfBuffer = await generateShippingLabelPdf({
      companyName: doc.companyName,
      senderCompanyName: doc.senderCompanyName,
      contact: doc.contact,
      productName: doc.productName,
      packing: doc.packing,
      quantity: doc.quantity,
      nos: doc.nos,
      bundle: doc.bundle,
      shipperDimension: doc.shipperDimension,
      netWt: doc.netWt,
      grossWt: doc.grossWt,
      shippingAddress: doc.shippingAddress,
      billingAddress: doc.billingAddress,
      totalBoxes: doc.totalBoxes,
      partialShipperHandling: doc.partialShipperHandling,
    });

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="shipping_labels_${doc.totalBoxes}_boxes.pdf"`,
      'Content-Length': pdfBuffer.length,
    });

    return res.send(pdfBuffer);
  }

  ApiResponse.success('Shipping label updated successfully', doc).send(res);
});

/**
 * Delete a shipping label by ID
 * DELETE /admin/shipping-label/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  const doc = await shippingLabelService.delete(req.params.id, req.user);
  if (!doc) {
    throw ApiError.notFound('Shipping label record not found');
  }
  ApiResponse.success('Shipping label deleted successfully', doc).send(res);
});

/**
 * Download PDF by shipping label ID
 * GET /admin/shipping-label/:id/download
 */
exports.downloadById = asyncHandler(async (req, res) => {
  const doc = await shippingLabelService.getById(req.params.id);

  if (!doc) {
    throw ApiError.notFound('Shipping label record not found');
  }

  const pdfBuffer = await generateShippingLabelPdf({
    companyName: doc.companyName,
    senderCompanyName: doc.senderCompanyName,
    contact: doc.contact,
    productName: doc.productName,
    packing: doc.packing,
    quantity: doc.quantity,
    nos: doc.nos,
    bundle: doc.bundle,
    shipperDimension: doc.shipperDimension,
    netWt: doc.netWt,
    grossWt: doc.grossWt,
    shippingAddress: doc.shippingAddress,
    billingAddress: doc.billingAddress,
    totalBoxes: doc.totalBoxes,
    partialShipperHandling: doc.partialShipperHandling,
  });

  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="shipping_labels_${doc.totalBoxes}_boxes.pdf"`,
    'Content-Length': pdfBuffer.length,
  });

  res.send(pdfBuffer);
});
