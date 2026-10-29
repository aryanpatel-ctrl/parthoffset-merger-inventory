import { FormControl, SimpleGrid, VStack } from "@chakra-ui/react";
import React from "react";
import SectionLayout from "../layouts/SectionLayout";
import CustomHeading from "../../shared/components/forms/CustomHeading";
import CustomFormLabel from "../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../shared/components/forms/CustomInput";

export default function AddressComponent({
	heading,
	formData,
	setFormData,
	errors,
	required = true,
}) {
	return (
		<SectionLayout>
			<VStack w={"100%"} alignItems={"flex-start"}>
				<CustomHeading>{heading}</CustomHeading>
				<SimpleGrid columns={{ base: 1, sm: 3, md: 4 }} gap={4} w={"100%"}>
					<FormControl isInvalid={errors.address1} isRequired={required}>
						<CustomFormLabel>Address Line 1</CustomFormLabel>
						<CustomInput
							placeholder="Enter Address Line 1"
							type="text"
							value={formData.address1 || ""}
							onChange={(e) => setFormData("address1", e.target.value)}
						/>
					</FormControl>
					<FormControl isInvalid={errors.address2}>
						<CustomFormLabel>Address Line 2</CustomFormLabel>
						<CustomInput
							placeholder="Enter Address Line 2"
							type="text"
							value={formData.address2 || ""}
							onChange={(e) => setFormData("address2", e.target.value)}
						/>
					</FormControl>
					<FormControl isInvalid={errors.city} isRequired={required}>
						<CustomFormLabel>City</CustomFormLabel>
						<CustomInput
							placeholder="Enter City"
							type="text"
							value={formData.city || ""}
							onChange={(e) => setFormData("city", e.target.value)}
						/>
					</FormControl>
					<FormControl isInvalid={errors.state} isRequired={required}>
						<CustomFormLabel>State</CustomFormLabel>
						<CustomInput
							placeholder="Enter State"
							type="text"
							value={formData.state || ""}
							onChange={(e) => setFormData("state", e.target.value)}
						/>
					</FormControl>
					<FormControl isInvalid={errors.country} isRequired={required}>
						<CustomFormLabel>Country</CustomFormLabel>
						<CustomInput
							placeholder="Enter Country"
							type="text"
							value={formData.country || ""}
							onChange={(e) => setFormData("country", e.target.value)}
						/>
					</FormControl>
					<FormControl isInvalid={errors.pinCode} isRequired={required}>
						<CustomFormLabel>Pin Code</CustomFormLabel>
						<CustomInput
							placeholder="Enter Pin Code"
							type="number"
							value={formData.pinCode || ""}
							onChange={(e) => setFormData("pinCode", e.target.value)}
						/>
					</FormControl>
				</SimpleGrid>
			</VStack>
		</SectionLayout>
	);
}
