import React, { useState } from "react";
import { Input, IconButton, HStack } from "@chakra-ui/react";
import { CheckIcon, EditIcon } from "@chakra-ui/icons";
import { updateFormInputStyle } from "../utils/sizes";

const EditableInput = ({
  value,
  onChange,
  onSave,
}) => {
  const [isEditing, setIsEditing] = useState(false);

  const handleEditClick = () => {
    setIsEditing(true);
  };

  const handleSaveClick = async () => {
    onSave();
    setIsEditing(false);
  };

  return (
    <HStack>
      <Input
        {...updateFormInputStyle}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        isReadOnly={!isEditing}
        focusBorderColor={isEditing ? "blue.400" : undefined}
      />
      {isEditing ? (
        <IconButton
          aria-label="Save"
          icon={<CheckIcon />}
          onClick={handleSaveClick}
          size="xs"
        />
      ) : (
        <IconButton
          aria-label="Edit"
          icon={<EditIcon />}
          onClick={handleEditClick}
          size="xs"
        />
      )}
    </HStack>
  );
};

export default EditableInput;
