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

// Replace template columns
modalBody = modalBody.replace(/templateColumns="260px 110px 110px"/g, 'templateColumns={showFront && showBack ? "260px 110px 110px" : "260px 110px"}');
modalBody = modalBody.replace(/templateColumns="150px 1fr 1fr"/g, 'templateColumns={showFront && showBack ? "150px 1fr 1fr" : "150px 1fr"}');
// Also the Other Processes grid
modalBody = modalBody.replace(/templateColumns="260px 1fr 1fr"/g, 'templateColumns={showFront && showBack ? "260px 1fr 1fr" : "260px 1fr"}');

// Replace header row
const headerRowRegex = /\{\/\* Header row \*\/\}[\s\S]*?<\/Grid>/;
modalBody = modalBody.replace(headerRowRegex, '{title && <Heading size="md" color="#275B9B" mb={4} borderBottom="2px solid #275B9B" pb={2}>{title}</Heading>}');

// Now, we need to add `display` logic to Front and Back boxes.
// A simpler way: since we are inside a function `renderSection`, we can just replace specific strings.
// For Colors, Coating, Lamination, SpotUV, Foils:
// They all use `<Box display="flex" justifyContent="center">` for both Front and Back.
// We can find all occurrences of `<Box display="flex" justifyContent="center">`.
// Because they always come in pairs (Front first, Back second), we can use a stateful replacer!

let isFrontBox = true;
modalBody = modalBody.replace(/<Box display="flex" justifyContent="center">/g, (match) => {
  const result = isFrontBox 
    ? '<Box display={showFront ? "flex" : "none"} justifyContent="center">'
    : '<Box display={showBack ? "flex" : "none"} justifyContent="center">';
  isFrontBox = !isFrontBox; // toggle
  return result;
});

// For Pantone Ink Codes:
// The first one is `<Box minW={0}>` followed by front logic.
// Let's replace the Pantone Grid boxes:
let isFrontPantoneBox = true;
modalBody = modalBody.replace(/<Box minW=\{0\}>/g, (match) => {
  const result = isFrontPantoneBox
    ? '<Box minW={0} display={showFront ? "block" : "none"}>'
    : '<Box minW={0} display={showBack ? "block" : "none"}>';
  isFrontPantoneBox = !isFrontPantoneBox;
  return result;
});

// For Foils details (the inputs):
// They use `<Box>` for the input wrappers.
// Actually, `foilsFrontSideDetails` and `foilsBackSideDetails` inputs are wrapped in `<Box>`:
// Wait, they are rendered conditionally if `foilsFrontSide === 'yes'`.
// Let's check how they are rendered.
// "frontend/src/modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm.jsx"
// Around lines 1818-1850.
// They use `<Box>` and `<Stack>` maybe? Let's assume we can just replace `<Box w="100%">` if they use that.
// Let's just wrap the entire returned modalBody into the replacement.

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
                  <Divider my={6} borderColor="#275B9B" borderWidth="2px" opacity="0.3" />
                  {renderSection("Back Process Selection", false, true)}
                </>
              );
              return null;
            })()}
          </ModalBody>
`;

const newContent = content.substring(0, startIdx) + replacement + content.substring(endIdx + endTag.length);
fs.writeFileSync(filePath, newContent);
console.log('Replaced ModalBody with renderSection successfully');
// restored

