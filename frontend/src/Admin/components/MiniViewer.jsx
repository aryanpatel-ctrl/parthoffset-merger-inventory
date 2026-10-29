import {
  Avatar,
  Center,
  IconButton,
  Image,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalHeader,
  ModalOverlay,
  Text,
  VStack,
  useDisclosure,
} from "@chakra-ui/react";
import { formatToDDMMYYYY } from "dtf_package";
import React, { useState } from "react";
import { BiShow } from "react-icons/bi";
const serverUrl = import.meta.env.VITE_SERVER_URL;
const photoUrl = import.meta.env.VITE_PHOTO_URL;

export default function MiniViewer({ document }) {
  const { isOpen, onClose, onOpen } = useDisclosure();
  const [roleName, setRoleName] = useState("");

  const getRoleByRoleId = async (roleId) => { };
  const stripHtml = (html) => {
    return html?.replace(/<\/?[^>]+(>|$)/g, "");
  };

  // useEffect(() => {
  //   getRoleByRoleId(document.roleId);
  // }, [document.roleId]);

  return (
    <>
      {document ? (
        <IconButton
          size={"xs"}
          // background={'transparent'}
          icon={<BiShow />}
          // _hover={''}
          onClick={() => {
            onOpen();
            if (document.roleId || document.roleId === 0)
              getRoleByRoleId(document.roleId);
          }}
        />
      ) : null}

      <Modal isOpen={isOpen} onClose={onClose}>
        <ModalOverlay />
        <ModalContent boxSizing="">
          <ModalHeader>{document?.name}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Center>
              <VStack w={"100%"}>
                {document &&
                  (Object.keys(document).includes("image") ||
                    Object.keys(document).includes("coverImage") ||
                    Object.keys(document).includes("thumbnail")) && (
                    <Image
                      src={`${photoUrl}/${document.coverImage}`}
                      alt={document.name}
                      fallbackSrc={`${serverUrl}/uploads/fallback.png`}
                      boxSize={"xs"}
                      maxW={"100px"}
                      maxH={"200px"}
                    />
                  )}
                {document && Object.keys(document).includes("avatar") && (
                  <Avatar
                    src={`${photoUrl}/${document.avatar}`}
                    alt={document.name}
                    name={document.name}
                    size={"xl"}
                  />
                )}
                <VStack w={"100%"} alignItems={"flex-start"}>
                  {document && Object.keys(document).includes("name") && (
                    <Text>
                      <strong>Name:</strong> {document.name}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("email") && (
                    <Text>
                      <strong>Email:</strong> {document.email}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("phone") && (
                    <Text>
                      <strong>Phone:</strong> {document.phone}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("dob") && (
                    <Text>
                      <strong>DOB:</strong>{" "}
                      {formatToDDMMYYYY(new Date(document.dob))}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("roleId") && (
                    <Text>
                      <strong>RoleId:</strong> {roleName}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("content") && (
                    <Text>
                      <strong>Content:</strong> {document.content}
                    </Text>
                  )}
                  {document && Object.keys(document).includes("price") && (
                    <Text>
                      <strong>Price: ₹</strong> {document.price}
                    </Text>
                  )}
                  {document &&
                    Object.keys(document).includes("currentPrice") && (
                      <Text>
                        <strong>Current Price: ₹</strong>{" "}
                        {document.currentPrice}
                      </Text>
                    )}
                  {document &&
                    Object.keys(document).includes("description") && (
                      <Text>
                        <strong>Description:</strong>{" "}
                        {stripHtml(document.description)}
                      </Text>
                    )}

                  {document && Object.keys(document).includes("permalink") && (
                    <Text>
                      <strong>Permalink: </strong> {document.permalink}
                    </Text>
                  )}
                </VStack>
              </VStack>
            </Center>
          </ModalBody>
        </ModalContent>
      </Modal>
    </>
  );
}
