import { HStack, Text, Stack } from "@chakra-ui/react";
import { IoMdArrowForward, IoMdArrowBack } from "react-icons/io";
import CustomIconButton from "../../shared/components/forms/CustomIconButton";
import CustomButton from "../../shared/components/forms/CustomButton";
import CustomSelect from "../../shared/components/forms/CustomSelect";
import { useTheme } from "../context/ThemeContext";

const Pagination = ({
  page,
  setPage,
  lastPage,
  totalDocs,
  limit,
  setLimit,
}) => {
  const { getStyles } = useTheme();
  const startEntry = totalDocs === 0 ? 0 : (page - 1) * limit + 1;
  const endEntry = Math.min(page * limit, totalDocs);

  return (
    <Stack
      direction={{ base: "column", md: "row" }}
      justifyContent="space-between"
      alignItems={{ base: "flex-start", md: "center" }}
      w="100%"
      p={2}
      background="#ECF4FF"
      borderRadius="md"
      gap={2}
    >
      {/* Left: Rows per page + Showing info */}
      <Stack
        direction={{ base: "column", sm: "row" }}
        alignItems="center"
        spacing={3}
        minWidth="350px"
      >
        <Text fontSize={{ base: "xs", sm: "sm" }} color="#3F4254">
          Rows per page
        </Text>

        <CustomSelect
          size="xs"
          onChange={(e) => {
            const newLimit = parseInt(e.target.value);
            setLimit(newLimit);
            if (setPage) setPage(1);
          }}
          value={limit.toString()}
          width="80px"
          minW="80px"
          borderRadius="md"
          border="1px solid #4C585B"
          fontSize="sm"
          textAlign="center"
        >
          {[5, 10, 20, 50, 100].map((num) => (
            <option key={num} value={num}>
              {num}
            </option>
          ))}
        </CustomSelect>

        <Text fontSize={{ base: "xs", sm: "sm" }} color="#3F4254">
          Showing {startEntry} to {endEntry} of {totalDocs} entries
        </Text>
      </Stack>

      {/* Right: Pagination Controls */}
      <Stack
        direction="row"
        wrap="wrap"
        spacing={2}
        justifyContent={{ base: "center", md: "flex-end" }}
        alignItems="center"
        display="flex"
      >
        <CustomButton
          color="#3F4254"
          bg="transparent"
          fontSize="small"
          borderRadius="md"
          disabled={page <= 1 || lastPage <= 0}
          onClick={() => setPage(page - 1)}
        >
          <IoMdArrowBack />
          &nbsp; Previous
        </CustomButton>

        {/* Page Numbers */}
        {lastPage <= 5 ? (
          Array.from({ length: lastPage }, (_, index) => index + 1).map(
            (pageNumber) => (
              <CustomButton
                key={pageNumber}
                bg={page === pageNumber ? "#3F4254" : "transparent"}
                color={page === pageNumber ? "white" : "black"}
                borderRadius="md"
                border="1px solid gray"
                size="xs"
                fontSize="small"
                onClick={() => setPage(pageNumber)}
                _hover={{
                  bg: page === pageNumber ? "#275B9B" : "gray.200",
                }}
              >
                {pageNumber}
              </CustomButton>
            )
          )
        ) : (
          <>
            <CustomButton
              borderRadius="md"
              border="1px solid gray"
              size="xs"
              fontSize="small"
              bg={page === 1 ? "#3F4254" : "transparent"}
              color={page === 1 ? "white" : "black"}
              onClick={() => setPage(1)}
              _hover={{ bg: page === 1 ? "#275B9B" : "gray.200" }}
            >
              1
            </CustomButton>

            {page > 3 && <Text fontSize="sm">...</Text>}

            {page > 2 && page < lastPage - 1 && (
              <CustomButton
                borderRadius="md"
                border="1px solid gray"
                size="xs"
                fontSize="small"
                bg="transparent"
                color="black"
                onClick={() => setPage(page - 1)}
                _hover={{ bg: "gray.200" }}
              >
                {page - 1}
              </CustomButton>
            )}

            {page !== 1 && page !== lastPage && (
              <CustomButton
                borderRadius="md"
                border="1px solid gray"
                size="xs"
                fontSize="small"
                bg="#3F4254"
                color="white"
              >
                {page}
              </CustomButton>
            )}

            {page < lastPage - 1 && (
              <CustomButton
                borderRadius="md"
                border="1px solid gray"
                size="xs"
                fontSize="small"
                bg="transparent"
                color="black"
                onClick={() => setPage(page + 1)}
                _hover={{ bg: "gray.200" }}
              >
                {page + 1}
              </CustomButton>
            )}

            {page < lastPage - 2 && <Text fontSize="sm">...</Text>}

            <CustomButton
              borderRadius="md"
              border="1px solid gray"
              size="xs"
              fontSize="small"
              bg={page === lastPage ? "#3F4254" : "transparent"}
              color={page === lastPage ? "white" : "black"}
              onClick={() => setPage(lastPage)}
              _hover={{ bg: page === lastPage ? "#275B9B" : "gray.200" }}
            >
              {lastPage}
            </CustomButton>
          </>
        )}

        <CustomButton
          color="#3F4254"
          bg="transparent"
          fontSize="small"
          disabled={page >= lastPage || lastPage <= 1}
          onClick={() => setPage(page + 1)}
        >
          Next &nbsp;
          <IoMdArrowForward />
        </CustomButton>
      </Stack>
    </Stack>
  );
};

export default Pagination;

// import { HStack, Text, Stack } from "@chakra-ui/react";
// import { IoMdArrowForward, IoMdArrowBack } from "react-icons/io";
// import CustomIconButton from "../../shared/components/forms/CustomIconButton";
// import CustomButton from "../../shared/components/forms/CustomButton";
// import CustomSelect from "../../shared/components/forms/CustomSelect";
// import { useTheme } from "../context/ThemeContext";

// const Pagination = ({
//   page,
//   setPage,
//   lastPage,
//   totalDocs,
//   limit,
//   setLimit,
// }) => {
//   const { getStyles } = useTheme();
//   const startEntry = totalDocs === 0 ? 0 : (page - 1) * limit + 1;
//   const endEntry = Math.min(page * limit, totalDocs);

//   return (
//     <Stack
//       direction={{ base: "column", md: "row" }}
//       justifyContent="space-between"
//       alignItems={{ base: "flex-start", md: "center" }}
//       w="100%"
//       p={2}
//       background="#ECF4FF"
//       borderRadius="md"
//       gap={2}
//     >
//       {/* Left: Rows per page + Showing info */}
//       <Stack
//         direction={{ base: "column", sm: "row" }}
//         alignItems="center"
//         spacing={3}
//         minWidth="350px"
//       >
//         <Text fontSize={{ base: "xs", sm: "sm" }} color="#3F4254">
//           Rows per page
//         </Text>

//         <CustomSelect
//           size="xs"
//           onChange={(e) => setLimit(parseInt(e.target.value))}
//           value={limit.toString()}
//           width="80px"
//           borderRadius="md"
//           border="1px solid #4C585B"
//           fontSize="sm"
//           textAlign="center"
//         >
//           {[5, 10, 20, 50, 100].map((num) => (
//             <option key={num} value={num}>
//               {num}
//             </option>
//           ))}
//         </CustomSelect>

//         <Text fontSize={{ base: "xs", sm: "sm" }} color="#3F4254">
//           Showing {startEntry} to {endEntry} of {totalDocs} entries
//         </Text>
//       </Stack>

//       {/* Right: Pagination Controls */}
//       <Stack
//         direction="row"
//         wrap="wrap"
//         spacing={2}
//         justifyContent={{ base: "center", md: "flex-end" }}
//         alignItems="center"
//         display="flex"
//       >
//         <CustomButton
//           color="#3F4254"
//           bg="transparent"
//           fontSize="small"
//           borderRadius="md"
//           disabled={page === 1}
//           onClick={() => setPage(page - 1)}
//         >
//           <IoMdArrowBack />
//           &nbsp; Previous
//         </CustomButton>

//         {/* Page Numbers */}
//         {lastPage <= 5 ? (
//           Array.from({ length: lastPage }, (_, index) => index + 1).map(
//             (pageNumber) => (
//               <CustomButton
//                 key={pageNumber}
//                 bg={page === pageNumber ? "#3F4254" : "transparent"}
//                 color={page === pageNumber ? "white" : "black"}
//                 borderRadius="md"
//                 border="1px solid gray"
//                 size="xs"
//                 fontSize="small"
//                 onClick={() => setPage(pageNumber)}
//                 _hover={{
//                   bg: page === pageNumber ? "#275B9B" : "gray.200",
//                 }}
//               >
//                 {pageNumber}
//               </CustomButton>
//             )
//           )
//         ) : (
//           <>
//             <CustomButton
//               borderRadius="md"
//               border="1px solid gray"
//               size="xs"
//               fontSize="small"
//               bg={page === 1 ? "#3F4254" : "transparent"}
//               color={page === 1 ? "white" : "black"}
//               onClick={() => setPage(1)}
//               _hover={{ bg: page === 1 ? "#275B9B" : "gray.200" }}
//             >
//               1
//             </CustomButton>

//             {page > 3 && <Text fontSize="sm">...</Text>}

//             {page > 2 && page < lastPage - 1 && (
//               <CustomButton
//                 borderRadius="md"
//                 border="1px solid gray"
//                 size="xs"
//                 fontSize="small"
//                 bg="transparent"
//                 color="black"
//                 onClick={() => setPage(page - 1)}
//                 _hover={{ bg: "gray.200" }}
//               >
//                 {page - 1}
//               </CustomButton>
//             )}

//             {page !== 1 && page !== lastPage && (
//               <CustomButton
//                 borderRadius="md"
//                 border="1px solid gray"
//                 size="xs"
//                 fontSize="small"
//                 bg="#3F4254"
//                 color="white"
//               >
//                 {page}
//               </CustomButton>
//             )}

//             {page < lastPage - 1 && (
//               <CustomButton
//                 borderRadius="md"
//                 border="1px solid gray"
//                 size="xs"
//                 fontSize="small"
//                 bg="transparent"
//                 color="black"
//                 onClick={() => setPage(page + 1)}
//                 _hover={{ bg: "gray.200" }}
//               >
//                 {page + 1}
//               </CustomButton>
//             )}

//             {page < lastPage - 2 && <Text fontSize="sm">...</Text>}

//             <CustomButton
//               borderRadius="md"
//               border="1px solid gray"
//               size="xs"
//               fontSize="small"
//               bg={page === lastPage ? "#3F4254" : "transparent"}
//               color={page === lastPage ? "white" : "black"}
//               onClick={() => setPage(lastPage)}
//               _hover={{ bg: page === lastPage ? "#275B9B" : "gray.200" }}
//             >
//               {lastPage}
//             </CustomButton>
//           </>
//         )}

//         <CustomButton
//           color="#3F4254"
//           bg="transparent"
//           fontSize="small"
//           disabled={page === lastPage}
//           onClick={() => setPage(page + 1)}
//         >
//           Next &nbsp;
//           <IoMdArrowForward />
//         </CustomButton>
//       </Stack>
//     </Stack>
//   );
// };

// export default Pagination;
