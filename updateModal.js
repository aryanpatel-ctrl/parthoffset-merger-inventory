const fs = require('fs');
const filePath = 'frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx';
let content = fs.readFileSync(filePath, 'utf8');

const startTag = '<ModalBody py={4}>';
const endTag = '</ModalBody>';
const startIdx = content.indexOf(startTag);
const endIdx = content.indexOf(endTag, startIdx);

if (startIdx === -1 || endIdx === -1) {
  console.log('Could not find ModalBody');
  process.exit(1);
}

let modalBody = content.substring(startIdx + startTag.length, endIdx);

modalBody = modalBody.replace(/templateColumns="260px 110px 110px"/g, 'templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"}');
modalBody = modalBody.replace(/templateColumns="150px 1fr 1fr"/g, 'templateColumns={showFront && showBack ? "150px 1fr 1fr" : "150px 1fr"}');

const headerRowRegex = /\{\/\* Header row \*\/\}[\s\S]*?<\/Grid>/;
modalBody = modalBody.replace(headerRowRegex, '{title && <Heading size="md" color="#275B9B" mb={4} borderBottom="2px solid #275B9B" pb={2}>{title}</Heading>}');

// Find all Front and Back specific blocks.
// Looking at the code, for Colors, we have:
// <Box display="flex" justifyContent="center"> <Checkbox ...Front /> </Box>
// <Box display="flex" justifyContent="center"> <Checkbox ...Back /> </Box>
// We can use regex to replace these instances!
// However, the cleanest way is just to wrap the first Box in {showFront && (...)} and the second in {showBack && (...)}.
// But there are many such boxes.
// Let's use a trick: `display={showFront ? "flex" : "none"}` and `display={showBack ? "flex" : "none"}`
// It is easier to write a React replacement.

const replacement = `
          <ModalBody py={4}>
            {(() => {
              const renderSection = (title, showFront, showBack) => (
                <Box mb={8}>
                  ${modalBody}
                </Box>
              );

              if (salesOrderBooking.processSide === "front") return renderSection("Front Process Selection", true, false);
              if (salesOrderBooking.processSide === "back") return renderSection("Back Process Selection", false, true);
              if (salesOrderBooking.processSide === "both") return (
                <>
                  {renderSection("Front Process Selection", true, false)}
                  {renderSection("Back Process Selection", false, true)}
                </>
              );
              return null;
            })()}
          </ModalBody>
`;

const newContent = content.substring(0, startIdx) + replacement + content.substring(endIdx + endTag.length);
fs.writeFileSync(filePath, newContent);
console.log('Replaced ModalBody with renderSection');
// restored

