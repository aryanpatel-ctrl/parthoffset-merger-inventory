import React, { useState } from "react";
import { Button, Checkbox, HStack, VStack, FormLabel} from "@chakra-ui/react";
import { BiChevronDown, BiChevronUp } from "react-icons/bi";

const NameDropdown = ({
  name,
  showName,
  allowedPermissions,
  updatePermission,
}) => {
  const [isOpen, setIsOpen] = useState(false);

  const handleCheckboxChange = (e) => {
    const permissionId = parseInt(e.target.name);
    let updatedPermissions = [];
  
    if (allowedPermissions?.length > 0) {
      updatedPermissions = allowedPermissions.includes(permissionId)
        ? allowedPermissions.filter((id) => id !== permissionId)
        : [...allowedPermissions, permissionId];
    } else {
      updatedPermissions = [permissionId];
    }
  
    updatePermission(name, updatedPermissions);
  };

  return (
    <VStack w={"100%"} alignItems={"flex-start"}>
      <Button
        onClick={() => setIsOpen(!isOpen)}
        variant={"ghost"}
        rightIcon={isOpen ? <BiChevronUp /> : <BiChevronDown />}
      >
        {showName}
      </Button>
      {isOpen && (
        <HStack w={"100%"} justifyContent={"space-between"}>
          <Checkbox
            name="0"
            isChecked={allowedPermissions?.includes(0)}
            onChange={handleCheckboxChange}
          >
            Read
          </Checkbox>
          <Checkbox
            name="1"
            isChecked={allowedPermissions?.includes(1)}
            onChange={handleCheckboxChange}
          >
            Create
          </Checkbox>
          <Checkbox
            name="2"
            isChecked={allowedPermissions?.includes(2)}
            onChange={handleCheckboxChange}
          >
            Update
          </Checkbox>
          <Checkbox
            name="3"
            isChecked={allowedPermissions?.includes(3)}
            onChange={handleCheckboxChange}
          >
            Delete
          </Checkbox>
        </HStack>
      )}
    </VStack>
  );
};

// export default NameDropdown;
