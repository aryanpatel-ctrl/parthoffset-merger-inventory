const fs = require('fs');
const filePath = 'frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx';
let content = fs.readFileSync(filePath, 'utf8');

const startTag = '{/* ===== Other Processes — category-aware ===== */}';
const endTag = '                </Box>\n              );\n\n              if (salesOrderBooking.processSide';

const startIdx = content.indexOf(startTag);
const endIdx = content.indexOf(endTag, startIdx);

if (startIdx === -1 || endIdx === -1) {
  console.log('Could not find Other Processes block', startIdx, endIdx);
  process.exit(1);
}

// Get the block (up to but not including the endTag)
let otherProcessesBlock = content.substring(startIdx, endIdx);

// We need to carefully extract it.
// In the current file:
/*
2248:             )}
2249: 
2250:           
2251:                 </Box>
2252:               );
2253: 
2254:               if (salesOrderBooking.processSide === "front") return renderSection("Front Process Selection", true, false);
2255:               if (salesOrderBooking.processSide === "back") return renderSection("Back Process Selection", false, true);
2256:               if (salesOrderBooking.processSide === "both") return (
2257:                 <>
2258:                   {renderSection("Front Process Selection", true, false)}
2259:                   <Divider my={6} borderColor="#275B9B" borderWidth="2px" opacity="0.3" />
2260:                   {renderSection("Back Process Selection", false, true)}
2261:                 </>
2262:               );
2263:               return null;
2264:             })()}
2265:           </ModalBody>
*/

// otherProcessesBlock is the exact text of Other Processes.
// We remove it from inside `renderSection`, and append it AFTER the `if (salesOrderBooking.processSide)` logic.

// Wait, the logic inside the IIFE `(() => { ... })()` RETURNS the JSX.
// So if we append it after the if statements, it won't be rendered unless we wrap the whole return!
/*
              return (
                <>
                  {salesOrderBooking.processSide === "front" && renderSection("Front Process Selection", true, false)}
                  {salesOrderBooking.processSide === "back" && renderSection("Back Process Selection", false, true)}
                  {salesOrderBooking.processSide === "both" && (
                    <>
                      {renderSection("Front Process Selection", true, false)}
                      <Divider my={6} borderColor="#275B9B" borderWidth="2px" opacity="0.3" />
                      {renderSection("Back Process Selection", false, true)}
                    </>
                  )}
                  {otherProcessesBlock}
                </>
              );
*/

const newReturnBlock = `
              return (
                <>
                  {salesOrderBooking.processSide === "front" && renderSection("Front Process Selection", true, false)}
                  {salesOrderBooking.processSide === "back" && renderSection("Back Process Selection", false, true)}
                  {salesOrderBooking.processSide === "both" && (
                    <>
                      {renderSection("Front Process Selection", true, false)}
                      <Divider my={6} borderColor="#275B9B" borderWidth="2px" opacity="0.3" />
                      {renderSection("Back Process Selection", false, true)}
                    </>
                  )}
                  ${otherProcessesBlock}
                </>
              );
`;

const ifLogicStart = content.indexOf('if (salesOrderBooking.processSide === "front")', endIdx);
const ifLogicEnd = content.indexOf('return null;', ifLogicStart) + 'return null;'.length;

let newContent = content.substring(0, startIdx) + content.substring(endIdx, ifLogicStart) + newReturnBlock + content.substring(ifLogicEnd);
fs.writeFileSync(filePath, newContent);
console.log('Moved Other Processes successfully');
// restored

