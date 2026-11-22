import { Tooltip } from "@chakra-ui/react";
import { MdCheckCircle } from "react-icons/md";
import CustomIconButton from "../../shared/components/forms/CustomIconButton";
import { useCustomToast } from "../../hooks/useCustomToast";

/**
 * The Activate icon in the row of a deactivated record (user, department, designation ...): one click makes it
 * active again. Shown by the page only for inactive rows and only to someone who may update the record.
 *
 * <ActivateRowButton row={row} noun="Department" activate={(id) => departmentService.updateStatus(id, 1)} onDone={reload} />
 */
export default function ActivateRowButton({ row, noun, activate, onDone }) {
  const { showSuccess, showError } = useCustomToast();

  const run = async (e) => {
    e.stopPropagation();
    try {
      const res = await activate(row._id);
      if (res?.status === true || res?.data) {
        showSuccess("Success", `${noun} activated`);
        onDone?.();
      } else {
        showError("Error", res?.message || `Could not activate the ${noun.toLowerCase()}.`);
      }
    } catch (err) {
      showError("Error", err?.message || `Could not activate the ${noun.toLowerCase()}.`);
    }
  };

  return (
    <Tooltip label="Activate" closeOnClick shouldWrapChildren isFocusable={false}>
      <CustomIconButton
        designType={3}
        aria-label="Activate"
        icon={<MdCheckCircle color="#38A169" fontSize="18px" />}
        size="xs"
        onClick={run}
      />
    </Tooltip>
  );
}
