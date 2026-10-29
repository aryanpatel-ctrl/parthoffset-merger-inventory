import {
  Box,
  Divider,
  Stack,
  Input,
  Text,
  VStack,
  useColorModeValue,
  Button,
  Avatar,
  Center,
  IconButton,
  Icon,
  Flex,
  FormErrorMessage,
  FormControl,
} from "@chakra-ui/react";
import PageHeader from "../../../Admin/components/PageHeader";
import { authService, userService } from "../../../api/services";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BiSolidPencil } from "react-icons/bi";
import { fileUpload } from "../../../Admin/utils/fileUpload";
import { useUser } from "../../../Admin/context/UserContext";
import PasswordFields from "../../../Admin/components/PasswordFields";
import { useCustomToast } from "../../../hooks/useCustomToast";

const photoUrl = import.meta.env.VITE_PHOTO_URL;

export default function Profile() {
  const { updateUser, permission } = useUser();
  const { showSuccess, showError } = useCustomToast();
  const [user, setUser] = useState({});
  const [errors, setErrors] = useState({});
  const navigate = useNavigate();

  const labelColor = useColorModeValue("gray.800", "gray.200");
  const inputBg = useColorModeValue("white", "gray.800");

  useEffect(() => {
    const getCurrentUser = async () => {
      try {
        const response = await authService.getCurrentUser();
        const currentUser = response?.data?.data || response?.data;
        if (response.status === true && currentUser) {
          setUser(currentUser);
        }
      } catch (error) {
        console.error("Error fetching current user:", error);
      }
    };
    getCurrentUser();
  }, []);

  const validate = () => {
    const newErrors = {};

    if (!user.name || !String(user.name).trim()) {
      newErrors.name = "Name is required";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handlePasswordFieldChange = (name, value, error) => {
    setUser((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => ({ ...prev, [name]: error }));
  };

  const handleUpdate = async () => {
    try {
      if (!validate()) return;

      const userData = {
        name: user.name,
        email: user.email,
        number: user.number,
        profileImage: user.profileImage || null,
      };

      if (user.password) {
        userData.password = user.password;
        userData.confirmPassword = user.confirmPassword;
      }

      const response = await userService.update(user._id, userData);
      if (response.status === true && response.data) {
        const updatedData = response.data?.data || response.data;
        const mergedUser = { ...user, ...updatedData };
        setUser(mergedUser);
        updateUser(mergedUser);
        showSuccess("Profile Updated", "Your profile has been updated successfully.");
      }
    } catch (error) {
      showError("Error", error?.message || "Failed to update profile.");
    }
  };

  return (
    <Box>
      {/* <PageHeader
        pageTitle="My Profile"
        title="My Profile"
        subtitle="Update your personal information"
      /> */}

      <VStack spacing={6} align="stretch">
        
        {/* Profile Image */}
        <Flex direction={{ base: "column", md: "row" }} gap={4} align="center">
          <Box minW="150px">
            <Text fontWeight="medium" color={labelColor}>
              Profile Image
            </Text>
          </Box>
          <Box position="relative">
            <Avatar
              borderRadius="md"
              bg="#ECF4FF"
              size="xl"
              boxShadow="md"
              src={user.profileImage ? `${photoUrl}/${user.profileImage}` : undefined}
              cursor="pointer"
              onClick={() => document.getElementById("profileImage").click()}
            />
            <Center
              position="absolute"
              bgColor="white"
              top={-2}
              right={-2}
              padding="3px"
              borderRadius="full"
              boxShadow="md"
            >
              <IconButton
                icon={<Icon as={BiSolidPencil} color="gray.600" />}
                size="xs"
                borderRadius="full"
                variant="ghost"
                title="Click to upload profile image"
                onClick={() => document.getElementById("profileImage").click()}
              />
              <Input
                type="file"
                accept="image/*"
                id="profileImage"
                display="none"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;

                  try {
                    const response = await fileUpload(file, "users");

                    if (response && response[0]) {
                      setUser((prev) => ({
                        ...prev,
                        profileImage: response[0],
                      }));
                    }
                  } catch (error) {
                    console.error("Error uploading profile image:", error);
                  }
                }}
              />
            </Center>
          </Box>
        </Flex>

        {/* Name */}
        <Flex direction={{ base: "column", md: "row" }} gap={2}>
          <Box minW="150px">
            <Text fontWeight="medium" color={labelColor}>
              Name
            </Text>
          </Box>
          <FormControl isInvalid={errors.name} maxW="260px">
            <Input
              borderRadius="md"
              size="sm"
              bg={inputBg}
              placeholder="Enter Your Name"
              value={user.name || ""}
              onChange={(e) => setUser({ ...user, name: e.target.value })}
            />
            {errors.name && (
              <FormErrorMessage fontSize="xs">{errors.name}</FormErrorMessage>
            )}
          </FormControl>
        </Flex>

        {/* Email */}
        <Flex direction={{ base: "column", md: "row" }} gap={2}>
          <Box minW="150px">
            <Text fontWeight="medium" color={labelColor}>
              Email
            </Text>
          </Box>
          <FormControl maxW="260px">
            <Input
              borderRadius="md"
              size="sm"
              bg={inputBg}
              type="email"
              value={user.email || ""}
              isDisabled
              cursor="not-allowed"
              _focus={{ boxShadow: "none", borderColor: "inherit" }}
            />
          </FormControl>
        </Flex>

        {/* Contact Info Label */}
        <Box>
          <Text fontSize="sm" fontWeight="semibold" color={labelColor}>
            Contact Info
          </Text>
        </Box>

        {/* Contact Number */}
        <Flex direction={{ base: "column", md: "row" }} gap={2}>
          <Box minW="150px">
            <Text fontWeight="medium" color={labelColor}>
              Contact Number
            </Text>
          </Box>
          <FormControl isInvalid={errors.number} maxW="260px">
            <Input
              borderRadius="md"
              size="sm"
              bg={inputBg}
              placeholder="Enter Your Contact Number"
              maxLength={10}
              value={user.number || ""}
              isDisabled
              cursor="not-allowed"
            />
            {errors.number && (
              <FormErrorMessage fontSize="xs">{errors.number}</FormErrorMessage>
            )}
          </FormControl>
        </Flex>

        {/* Change Password Section */}
        <Box>
          {/* <Text fontSize="sm" fontWeight="semibold" color={labelColor}>
            Change Password
          </Text> */}
          {/* <Text fontSize="xs" color="#B5B5C3">
            Leave blank if you don't want to change it.
          </Text> */}
        </Box>

        {/* <PasswordFields
          onChange={handlePasswordFieldChange}
          errors={errors}
          values={{ password: user.password, confirmPassword: user.confirmPassword }}
          // We don't need to pass token here because backend will use session auth if token is missing
        /> */}
      </VStack>

      <Divider my={2} />

      <Stack direction="row" spacing={2}>
        <Button
          bg="#275B9B"
          color="white"
          size="xs"
          borderRadius="md"
          _hover={{
            bgColor: "transparent",
            color: "#275B9B",
            border: "1px solid #275B9B",
          }}
          onClick={handleUpdate}
        >
          Update
        </Button>
        <Button
          variant="outline"
          color="white"
          bg={"#3F4254"}
          _hover={{
            color: "#3F4254",
            background: "transparent",
            border: "1px solid #3F4254",
          }}
          size="xs"
          borderRadius="md"
          onClick={() => navigate(-1)}
        >
          Cancel
        </Button>
      </Stack>
    </Box>
  );
}
