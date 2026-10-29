const PDFDocument = require('pdfkit');

/**
 * Generate Multi-page A4 Shipping Label PDF Buffer (2x4 Grid layout on A4 page)
 * Fixed label size per box: 95mm x 67mm with 5mm gaps.
 * Slightly larger, ultra-clear font sizes for professional printing readability.
 * @param {Object} data - { companyName, contact, productName, packing, quantity, nos, bundle, shipperDimension, netWt, grossWt, shippingAddress, billingAddress, totalBoxes }
 * @returns {Promise<Buffer>}
 */
function generateShippingLabelPdf(data) {
  return new Promise((resolve, reject) => {
    try {
      const totalBoxes = Number(String(data.totalBoxes || '1').replace(/[^0-9]/g, '')) || 1;
      const companyName = (data.companyName || '').trim();
      const contact = (data.contact || '').trim();
      const productName = (data.productName || '').trim();
      const packing = (data.packing || '').trim();
      const totalQuantityStr = (data.quantity || '').trim();
      const totalQuantityNum = Number(totalQuantityStr);
      const nosNum = data.nos != null && data.nos !== '' ? Number(data.nos) : null;
      const bundleNum = data.bundle != null && data.bundle !== '' ? Number(data.bundle) : null;
      const shippingAddress = (data.shippingAddress || '').trim();
      const billingAddress = (data.billingAddress || '').trim();

      // Conversion factor: 1 mm = 2.834645669 pt
      const mmToPt = 2.834645669;

      // Fixed Label Dimensions per box: 95mm x 67mm
      const boxWidth = 95 * mmToPt;  // 269.29 pt
      const boxHeight = 67 * mmToPt; // 189.92 pt

      // Gaps between labels: 5mm
      const gapX = 5 * mmToPt; // 14.17 pt
      const gapY = 5 * mmToPt; // 14.17 pt

      // A4 Dimensions: 210mm x 297mm (595.28 pt x 841.89 pt)
      const columns = 2;
      const rows = 4;
      const boxesPerPage = columns * rows; // 8 boxes per A4 page

      // Center the 2x4 grid on A4 page
      const gridTotalWidth = columns * boxWidth + (columns - 1) * gapX;   // 195mm (552.76 pt)
      const gridTotalHeight = rows * boxHeight + (rows - 1) * gapY;       // 283mm (802.21 pt)

      const pageMarginX = (595.28 - gridTotalWidth) / 2;  // ~21.26 pt (~7.5mm)
      const pageMarginY = (841.89 - gridTotalHeight) / 2; // ~19.84 pt (~7mm)

      const totalPages = Math.ceil(totalBoxes / boxesPerPage);

      const doc = new PDFDocument({
        size: 'A4',
        margin: 0,
        bufferPages: true,
      });

      const buffers = [];
      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => {
        const pdfBuffer = Buffer.concat(buffers);
        resolve(pdfBuffer);
      });
      doc.on('error', (err) => reject(err));

      const perBoxQty = (nosNum != null && nosNum > 0 && bundleNum != null && bundleNum > 0)
        ? nosNum * bundleNum
        : null;

      const fullBoxesCount = (perBoxQty != null && !isNaN(totalQuantityNum) && totalQuantityNum > 0)
        ? Math.floor(totalQuantityNum / perBoxQty)
        : null;

      const remainderQty = (perBoxQty != null && !isNaN(totalQuantityNum) && totalQuantityNum > 0)
        ? totalQuantityNum % perBoxQty
        : 0;

      for (let p = 0; p < totalPages; p++) {
        if (p > 0) {
          doc.addPage({ size: 'A4', margin: 0 });
        }

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < columns; c++) {
            const boxIndex = p * boxesPerPage + r * columns + c;
            if (boxIndex >= totalBoxes) break;

            const boxNumber = boxIndex + 1;
            const x = pageMarginX + c * (boxWidth + gapX);
            const y = pageMarginY + r * (boxHeight + gapY);

            // Determine individual box quantity & packing strings (Full Shippers vs Partial Shipper)
            let boxQuantityStr = totalQuantityStr;
            let boxPackingStr = packing || (nosNum && bundleNum ? `${nosNum} Nos x ${bundleNum} Bundle` : '');

            const partialOption = data.partialShipperHandling || 'separate';

            if (perBoxQty != null && fullBoxesCount != null) {
              if (remainderQty > 0 && partialOption === 'add_to_last') {
                // Option 2: Add leftover pieces into the last shipper
                if (boxIndex < totalBoxes - 1) {
                  boxQuantityStr = String(perBoxQty);
                  boxPackingStr = packing || (nosNum && bundleNum ? `${nosNum} Nos x ${bundleNum} Bundle` : '');
                } else {
                  const lastBoxQty = (fullBoxesCount > 0) ? (perBoxQty + remainderQty) : totalQuantityNum;
                  if (nosNum != null && nosNum > 0) {
                    const wholeBundle = Math.floor(remainderQty / nosNum);
                    const extraBox = remainderQty - (wholeBundle * nosNum);
                    const totalBundles = (bundleNum || 0) + wholeBundle;
                    const bundleTotal = nosNum * totalBundles;

                    if (extraBox > 0) {
                      boxPackingStr = `${nosNum} Nos x ${totalBundles} Bundle + ${extraBox} Box`;
                      boxQuantityStr = `${bundleTotal} + ${extraBox} = ${lastBoxQty}`;
                    } else {
                      boxPackingStr = `${nosNum} Nos x ${totalBundles} Bundle`;
                      boxQuantityStr = String(lastBoxQty);
                    }
                  } else {
                    boxQuantityStr = String(lastBoxQty);
                  }
                }
              } else {
                // Option 1 ('separate' or default): Create a separate partial shipper for leftover pieces
                if (boxIndex < fullBoxesCount) {
                  boxQuantityStr = String(perBoxQty);
                  boxPackingStr = packing || (nosNum && bundleNum ? `${nosNum} Nos x ${bundleNum} Bundle` : '');
                } else if (boxIndex === fullBoxesCount && remainderQty > 0) {
                  boxQuantityStr = String(remainderQty);
                  if (nosNum != null && nosNum > 0) {
                    const wholeBundle = Math.floor(remainderQty / nosNum);
                    const extraBox = remainderQty - (wholeBundle * nosNum);
                    if (extraBox > 0) {
                      boxPackingStr = `${nosNum} Nos x ${wholeBundle} Bundle + ${extraBox} Box`;
                    } else {
                      boxPackingStr = `${nosNum} Nos x ${wholeBundle} Bundle`;
                    }
                  }
                } else {
                  boxQuantityStr = String(perBoxQty);
                  boxPackingStr = packing || (nosNum && bundleNum ? `${nosNum} Nos x ${bundleNum} Bundle` : '');
                }
              }
            }

            drawShippingBox(
              doc,
              x,
              y,
              boxWidth,
              boxHeight,
              boxNumber,
              totalBoxes,
              {
                companyName,
                senderCompanyName: (data.senderCompanyName || '').trim(),
                contact,
                productName,
                packing: boxPackingStr,
                quantity: boxQuantityStr,
                shipperDimension: (data.shipperDimension || '').trim(),
                netWt: (data.netWt || '').trim(),
                grossWt: (data.grossWt || '').trim(),
                shippingAddress,
                billingAddress,
              }
            );
          }
        }
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function drawShippingBox(doc, x, y, width, height, boxNumber, totalBoxes, data) {
  const padX = 8;
  const padY = 7;
  const contentWidth = width - 2 * padX;
  const startX = x + 10; // Unified exact left-X coordinate for ALL text lines!

  let currY = y + padY;

  // 1. Product Line
  doc.font('Helvetica-Bold')
    .fontSize(9.5)
    .fillColor('#000000')
    .text('Product: ', startX, currY, { continued: true });

  doc.font('Helvetica-Bold')
    .fontSize(9.5)
    .fillColor('#000000')
    .text(data.productName || '', { width: contentWidth - 4 });

  currY = Math.max(currY + 15, doc.y + 4);

  // 1b. Batch No Line
  if (data.contact) {
    doc.font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#000000')
      .text('Batch No: ', startX, currY, { continued: true });

    doc.font('Helvetica')
      .fontSize(8.5)
      .fillColor('#000000')
      .text(data.contact, { width: contentWidth - 4 });

    currY = Math.max(currY + 13, doc.y + 3);
  } else {
    currY += 2;
  }

  // 2. Inner Table (Packing, Qty, Shipper Size, Box)
  const tableX = x + padX;
  const tableY = currY;
  const tableW = contentWidth;
  const col1W = 166; // Left column width (Packing & Shipper Size)
  const col2X = tableX + col1W; // Vertical line position X
  const rowHeight = 16.5; // Cell height for larger text

  // Row 1: Packing & Qty
  if (data.packing) {
    const packText = String(data.packing);
    const packFontSize = packText.length > 24 ? 7.5 : 8.5;
    doc.font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#000000')
      .text('Packing: ', startX, tableY + 3.5, { continued: true });
    doc.font('Helvetica')
      .fontSize(packFontSize)
      .fillColor('#000000')
      .text(packText);
  }

  if (data.quantity) {
    const qtyText = String(data.quantity);
    const qtyFontSize = qtyText.length > 15 ? 7.0 : qtyText.length > 10 ? 7.5 : 8.5;
    doc.font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#000000')
      .text('Qty: ', col2X + 4, tableY + 3.5, { continued: true });
    doc.font('Helvetica')
      .fontSize(qtyFontSize)
      .fillColor('#000000')
      .text(qtyText);
  }

  // Line under Row 1
  const line1Y = tableY + rowHeight;
  doc.lineWidth(0.6)
    .strokeColor('#000000')
    .moveTo(tableX, line1Y)
    .lineTo(tableX + tableW, line1Y)
    .stroke();

  // Row 2: Shipper Size & Box X of Y
  let dimStr = (data.shipperDimension || '').trim();
  dimStr = dimStr.replace(/\s*[*xX]\s*/g, 'x').replace(/\s*cm$/gi, '');
  if (dimStr) {
    dimStr = `${dimStr} Cm`;
  }

  if (dimStr) {
    doc.font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor('#000000')
      .text('Shipper Size : ', startX, line1Y + 3.5, { continued: true });
    doc.font('Helvetica')
      .fontSize(8.5)
      .fillColor('#000000')
      .text(dimStr);
  }

  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text('Box : ', col2X + 4, line1Y + 3.5, { continued: true });
  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text(`${boxNumber} of ${totalBoxes}`);

  // Line under Row 2
  const line2Y = line1Y + rowHeight;
  doc.lineWidth(0.6)
    .strokeColor('#000000')
    .moveTo(tableX, line2Y)
    .lineTo(tableX + tableW, line2Y)
    .stroke();

  // Vertical line separating Left and Right columns
  doc.lineWidth(0.6)
    .strokeColor('#000000')
    .moveTo(col2X, tableY)
    .lineTo(col2X, line2Y)
    .stroke();

  currY = line2Y + 4;

  // 3. Net Wt & Gross Wt Line
  const wtY = currY;
  let netVal = (data.netWt || '').trim().replace(/\s*kgs?\.?/gi, '');
  let netStr = netVal ? `${netVal} Kg` : '';

  let grossVal = (data.grossWt || '').trim().replace(/\s*kgs?\.?/gi, '');
  let grossStr = grossVal ? `${grossVal} Kg` : '';

  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text('Net Wt: ', startX, wtY, { continued: true });
  doc.font('Helvetica')
    .fontSize(8.5)
    .fillColor('#000000')
    .text(netStr ? `${netStr}  |  ` : '  |  ', { continued: true });
  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text('Gross Wt: ', { continued: true });
  doc.font('Helvetica')
    .fontSize(8.5)
    .fillColor('#000000')
    .text(grossStr);

  currY = wtY + 13;

  // 4. Dotted Separator Line
  doc.lineWidth(0.5)
    .strokeColor('#888888')
    .dash(1.5, { space: 1.5 })
    .moveTo(tableX, currY)
    .lineTo(tableX + tableW, currY)
    .stroke()
    .undash();

  currY += 5;

  // 5. Receiver Section
  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text('Receiver : ', startX, currY, { continued: true });

  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text(data.companyName || '', { width: tableW - 50 });

  currY = Math.max(currY + 11, doc.y + 2);

  if (data.shippingAddress) {
    const formattedShip = cleanAddressStr(data.shippingAddress);
    doc.font('Helvetica')
      .fontSize(7.5)
      .fillColor('#000000')
      .text(formattedShip, startX, currY, {
        width: tableW - 4,
        lineGap: 0.5,
      });

    currY = doc.y + 4;
  } else {
    currY += 4;
  }

  // 6. Sender Section
  let senderName = (data.senderCompanyName || '').trim();
  let senderAddr = (data.billingAddress || '').trim();

  if (!senderName) {
    senderName = 'PARTHOFFSET';
  }

  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text('Sender : ', startX, currY, { continued: true });
  doc.font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor('#000000')
    .text(senderName);

  currY = Math.max(currY + 11, doc.y + 2);

  if (senderAddr) {
    const formattedBill = cleanAddressStr(senderAddr);
    doc.font('Helvetica')
      .fontSize(7.5)
      .fillColor('#000000')
      .text(formattedBill, startX, currY, {
        width: tableW - 4,
        lineGap: 0.5,
      });
  }

  // 7. Outer Border Box around 95mm x 67mm label
  doc.lineWidth(0.75)
    .strokeColor('#000000')
    .rect(x, y, width, height)
    .stroke();
}

function cleanAddressStr(raw) {
  if (!raw) return '';
  return raw
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ');
}

module.exports = generateShippingLabelPdf;
