import React, { useState, useRef, useEffect } from "react";
import {
    FormControl,
    FormLabel,
    Input,
    InputGroup,
    InputRightElement,
    Button,
    FormErrorMessage,
    VStack,
} from "@chakra-ui/react";
import { ViewIcon, ViewOffIcon } from "@chakra-ui/icons";
import { authService } from "../../api/services";
import debounce from "lodash/debounce";

export default function PasswordFields({ onChange, errors, values, token }) {
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    const passwordRules = {
        length: (pwd) => pwd.length >= 8,
        uppercase: (pwd) => /[A-Z]/.test(pwd),
        special: (pwd) => /[@#$%&!*()_+=\-\[\]{};:'",.<>?/\\|`~]/.test(pwd),
        noSpace: (pwd) => !/\s/.test(pwd),
    };

    const validatePassword = (pwd) => {
        if (!pwd) return "";
        if (!passwordRules.length(pwd)) return "Password must be at least 8 - 12 characters";
        if (!passwordRules.uppercase(pwd)) return "Must include at least one uppercase letter";
        if (!passwordRules.special(pwd)) return "Must include at least one special character";
        return "";
    };

    const debouncedCheckOldPassword = useRef(
        debounce(async (pwd) => {
            if (!pwd || pwd.length < 8) return;
            try {
                const response = await authService.checkPassword({ password: pwd, token });
                if (response.status && response.data.isSame) {
                    onChange("password", pwd, "New password cannot be the same as the old password");
                }
            } catch (error) {
                console.error("Error checking old password:", error);
            }
        }, 500)
    ).current;

    // Synchronize confirmation error when either field changes
    useEffect(() => {
        if (values.confirmPassword) {
            const error = values.password === values.confirmPassword ? "" : "Passwords do not match";
            if (errors.confirmPassword !== error) {
                onChange("confirmPassword", values.confirmPassword, error);
            }
        }
    }, [values.password, values.confirmPassword]);

    const handlePasswordChange = async (e) => {
        const val = e.target.value.replace(/\s/g, "");
        const error = validatePassword(val);
        onChange("password", val, error);
        
        if (!error && val) {
            debouncedCheckOldPassword(val);
        }
    };

    const handleConfirmChange = (e) => {
        const val = e.target.value.replace(/\s/g, "");
        const error = val === values.password ? "" : "Passwords do not match";
        onChange("confirmPassword", val, error);
    };

    return (
        <VStack spacing={4} align="stretch" w="full">
            <FormControl isInvalid={!!errors.password} isRequired>
                <FormLabel fontSize="sm" fontWeight="medium">New Password</FormLabel>
                <InputGroup size="sm">
                    <Input
                        type={showPassword ? "text" : "password"}
                        placeholder="Enter new password"
                        value={values.password || ""}
                        onChange={handlePasswordChange}
                        borderRadius="md"
                    />
                    <InputRightElement h="full">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowPassword(!showPassword)}
                        >
                            {showPassword ? <ViewOffIcon /> : <ViewIcon />}
                        </Button>
                    </InputRightElement>
                </InputGroup>
                {errors.password && <FormErrorMessage fontSize="xs">{errors.password}</FormErrorMessage>}
            </FormControl>

            <FormControl isInvalid={!!errors.confirmPassword} isRequired>
                <FormLabel fontSize="sm" fontWeight="medium">Confirm Password</FormLabel>
                <InputGroup size="sm">
                    <Input
                        type={showConfirmPassword ? "text" : "password"}
                        placeholder="Confirm new password"
                        value={values.confirmPassword || ""}
                        onChange={handleConfirmChange}
                        borderRadius="md"
                    />
                    <InputRightElement h="full">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        >
                            {showConfirmPassword ? <ViewOffIcon /> : <ViewIcon />}
                        </Button>
                    </InputRightElement>
                </InputGroup>
                {errors.confirmPassword && (
                    <FormErrorMessage fontSize="xs">{errors.confirmPassword}</FormErrorMessage>
                )}
            </FormControl>
        </VStack>
    );
}
