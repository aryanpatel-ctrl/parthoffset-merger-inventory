import React, { useEffect, useRef } from "react";
import { Textarea } from "@chakra-ui/react";

const AutoResizeTextarea = React.forwardRef(
  ({ value, onChange, rows = 2, ...props }, ref) => {
    const internalRef = useRef(null);
    const textareaRef = ref || internalRef;

    const adjustHeight = () => {
      const el = textareaRef.current;
      if (el) {
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
      }
    };

    useEffect(() => {
      adjustHeight();
    }, [value]);

    return (
      <Textarea
        ref={textareaRef}
        rows={rows}
        value={value || ""}
        onChange={(e) => {
          if (onChange) onChange(e);
          adjustHeight();
        }}
        overflow="hidden"
        resize="none"
        {...props}
      />
    );
  }
);

AutoResizeTextarea.displayName = "AutoResizeTextarea";

export default AutoResizeTextarea;
