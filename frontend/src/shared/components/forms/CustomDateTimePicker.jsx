import React, { useState, useEffect, useRef } from "react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  Box,
  SimpleGrid,
  Text,
  Button,
  HStack,
  VStack,
  IconButton,
  Input,
  InputGroup,
  InputRightElement,
  useDisclosure,
} from "@chakra-ui/react";
import { ChevronLeftIcon, ChevronRightIcon, CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";

const CustomDateTimePicker = ({
  value,
  onChange,
  isDisabled,
  isReadOnly,
  placeholder,
  minDate,
  maxDate,
  onBlur,
  onInvalid,
}) => {
  const isInteractive = !isDisabled && !isReadOnly;
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [viewDate, setViewDate] = useState(new Date());
  const [inputValue, setInputValue] = useState("");
  // A typed day that does not exist (31/02, 31/04, 29/02 in a common year): said under the box, never moved to another date
  const [notReal, setNotReal] = useState(false);
  const notRealRef = useRef(false);

  const minDateObj = (() => {
    if (!minDate) return null;
    const d = new Date(minDate);
    return Number.isNaN(d.getTime()) ? null : d;
  })();

  const maxDateObj = (() => {
    if (!maxDate) return null;
    if (maxDate === "now") return new Date();
    const d = new Date(maxDate);
    return Number.isNaN(d.getTime()) ? null : d;
  })();

  const isBeforeMinDate = (d) => {
    if (!minDateObj) return false;
    if (!d || Number.isNaN(d.getTime())) return false;
    return d.getTime() < minDateObj.getTime();
  };

  const isAfterMaxDate = (d) => {
    const currentMax = maxDate === "now" ? new Date() : maxDateObj;
    if (!currentMax) return false;
    if (!d || Number.isNaN(d.getTime())) return false;
    return d.getTime() > currentMax.getTime();
  };

  const isOutOfRange = (d) => isBeforeMinDate(d) || isAfterMaxDate(d);

  const hourScrollRef = useRef(null);
  const minScrollRef = useRef(null);

  const formatDisplay = (date) => {
    if (!date || isNaN(date.getTime())) return "";
    const d = String(date.getDate()).padStart(2, "0");
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const y = date.getFullYear();
    const h = String(date.getHours()).padStart(2, "0");
    const min = String(date.getMinutes()).padStart(2, "0");
    return `${d}/${m}/${y} ${h}:${min}`;
  };

  useEffect(() => {
    if (value) {
      const d = new Date(value);
      if (!isNaN(d.getTime())) {
        setSelectedDate(d);
        setViewDate(new Date(d));
        setInputValue(formatDisplay(d));
      }
    } else if (!notRealRef.current) {
      setInputValue("");
    }
  }, [value]);

  const scrollToActive = (ref) => {
    if (ref.current) {
      const activeItem = ref.current.querySelector("[data-active='true']");
      if (activeItem) {
        activeItem.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        scrollToActive(hourScrollRef);
        scrollToActive(minScrollRef);
      }, 100);
    }
  }, [isOpen]);

  const daysInMonth = (year, month) => new Date(year, month + 1, 0).getDate();
  const firstDayOfMonth = (year, month) => new Date(year, month, 1).getDay();

  const handleDateClick = (day) => {
    if (!isInteractive) return;
    notRealRef.current = false;
    setNotReal(false);
    const newDate = new Date(selectedDate);
    newDate.setFullYear(viewDate.getFullYear());
    newDate.setMonth(viewDate.getMonth());
    newDate.setDate(day);
    setSelectedDate(newDate);
    onChange(newDate.toISOString());
    if (isOutOfRange(newDate)) {
      onInvalid && onInvalid(newDate.toISOString());
    }
  };

  const handleTimeChange = (type, val) => {
    if (!isInteractive) return;
    const newDate = new Date(selectedDate);
    if (type === "hour") newDate.setHours(parseInt(val, 10));
    if (type === "minute") newDate.setMinutes(parseInt(val, 10));
    setSelectedDate(newDate);
    onChange(newDate.toISOString());
    if (isOutOfRange(newDate)) {
      onInvalid && onInvalid(newDate.toISOString());
    }

    // Auto scroll after state update
    setTimeout(() => {
      if (type === "hour") scrollToActive(hourScrollRef);
      if (type === "minute") scrollToActive(minScrollRef);
    }, 0);
  };

  const handleTimeKeyDown = (e, type) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();

    const currentVal = type === "hour" ? selectedDate.getHours() : selectedDate.getMinutes();
    const max = type === "hour" ? 23 : 59;
    let newVal;

    if (e.key === "ArrowUp") {
      newVal = currentVal <= 0 ? max : currentVal - 1;
    } else {
      newVal = currentVal >= max ? 0 : currentVal + 1;
    }

    handleTimeChange(type, String(newVal).padStart(2, "0"));
  };

  const handleInputChange = (e) => {
    if (!isInteractive) return;
    const val = e.target.value;
    setInputValue(val);
    notRealRef.current = false;
    setNotReal(false);

    if (!val.includes("_")) {
      const [datePart, timePart] = val.split(" ");
      if (!datePart || !timePart) return;
      const [d, m, y] = datePart.split("/").map(Number);
      const [h, min] = timePart.split(":").map(Number);

      if (d > 0 && d <= 31 && m > 0 && m <= 12 && y > 1900 && h >= 0 && h < 24 && min >= 0 && min < 60) {
        const newDate = new Date(y, m - 1, d, h, min);
        if (newDate.getDate() !== d || newDate.getMonth() !== m - 1 || newDate.getFullYear() !== y) {
          notRealRef.current = true;
          setNotReal(true);
          onChange("");
          onInvalid && onInvalid("", "not-a-date");
          return;
        }
        if (!isNaN(newDate.getTime())) {
          setSelectedDate(newDate);
          setViewDate(new Date(newDate));
          onChange(newDate.toISOString());
          if (isOutOfRange(newDate)) {
            onInvalid && onInvalid(newDate.toISOString());
          }
        }
      }
    }
  };

  const nextMonth = () => {
    setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 1));
  };

  const prevMonth = () => {
    setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() - 1, 1));
  };

  const handleDateKeyDown = (e, day) => {
    if (!isInteractive) return;
    const totalDays = daysInMonth(viewDate.getFullYear(), viewDate.getMonth());
    let newDay = day;

    if (e.key === "ArrowUp") newDay -= 7;
    else if (e.key === "ArrowDown") newDay += 7;
    else if (e.key === "ArrowLeft") newDay -= 1;
    else if (e.key === "ArrowRight") newDay += 1;
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleDateClick(day);
      return;
    } else return;

    e.preventDefault();
    if (newDay >= 1 && newDay <= totalDays) {
      const parent = e.currentTarget.closest(".calendar-grid");
      if (parent) {
        const nextBtn = parent.querySelector(`button[data-day="${newDay}"]`);
        if (nextBtn) nextBtn.focus();
      }
    }
  };

  const renderCalendar = () => {
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();
    const totalDays = daysInMonth(year, month);
    const startDay = firstDayOfMonth(year, month);
    const days = [];

    for (let i = 0; i < startDay; i++) {
      days.push(<Box key={`empty-${i}`} />);
    }

    for (let d = 1; d <= totalDays; d++) {
      const isSelected =
        selectedDate.getDate() === d &&
        selectedDate.getMonth() === month &&
        selectedDate.getFullYear() === year;

      const dayEnd = new Date(year, month, d, 23, 59, 59, 999);
      const isDateDisabled = !!minDateObj && dayEnd.getTime() < minDateObj.getTime();
      const dayStart = new Date(year, month, d, 0, 0, 0, 0);
      const isDateAfterMax = !!maxDateObj && dayStart.getTime() > maxDateObj.getTime();
      const isTabbable = isSelected || (!anyDaySelectedInView() && d === 1);

      days.push(
        <Button
          key={d}
          data-day={d}
          size="xs"
          variant={isSelected ? "solid" : "ghost"}
          colorScheme={isSelected ? "blue" : "gray"}
          tabIndex={isTabbable ? 0 : -1}
          isDisabled={isDateDisabled || isDateAfterMax}
          onClick={() => handleDateClick(d)}
          onKeyDown={(e) => handleDateKeyDown(e, d)}
        >
          {d}
        </Button>
      );
    }
    return days;
  };

  const anyDaySelectedInView = () => {
    return selectedDate.getMonth() === viewDate.getMonth() &&
           selectedDate.getFullYear() === viewDate.getFullYear();
  };

  const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
  const minutes = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

  return (
    <>
    <Popover
      isOpen={isInteractive ? isOpen : false}
      onOpen={isInteractive ? onOpen : undefined}
      onClose={onClose}
      placement="bottom-start"
      isLazy
      closeOnBlur={true}
    >
      <PopoverTrigger>
        <InputGroup size="xs">
          <Input
            as={InputMask}
            mask="99/99/9999 99:99"
            value={inputValue}
            onChange={handleInputChange}
            onBlur={onBlur}
            placeholder={placeholder || "DD/MM/YYYY HH:MM"}
            isDisabled={isDisabled}
            isReadOnly={isReadOnly}
            h="1.5rem"
            fontSize="0.75rem"
            bg={!isInteractive ? "#E8F0F7" : "white"}
            borderColor={!isInteractive ? "#CBD5E1" : "inherit"}
            color={!isInteractive ? "#181C32" : "inherit"}
            cursor={isDisabled ? "not-allowed" : (!isInteractive ? "default" : "text")}
            _disabled={{
              backgroundColor: "#E8F0F7",
              borderColor: "#CBD5E1",
              color: "#181C32",
              opacity: 1,
              cursor: "not-allowed",
            }}
            _readOnly={{
              backgroundColor: "#E8F0F7",
              borderColor: "#CBD5E1",
              color: "#181C32",
              cursor: "default",
            }}
            onClick={(e) => {
              if (!isInteractive) {
                e.stopPropagation();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && isInteractive) {
                e.preventDefault();
                onOpen();
              }
            }}
          />
          <InputRightElement
            h="1.5rem"
            cursor={isInteractive ? "pointer" : (isDisabled ? "not-allowed" : "default")}
            onClick={(e) => {
              if (isInteractive) {
                onOpen();
              } else {
                e.stopPropagation();
              }
            }}
          >
            <CalendarIcon color={isInteractive ? "gray.400" : "gray.500"} />
          </InputRightElement>
        </InputGroup>
      </PopoverTrigger>
      <PopoverContent w="auto" p={2} boxShadow="lg" borderRadius="md" zIndex={2000}>
        <PopoverBody>
          <HStack align="start" spacing={4}>
            {/* Date Section */}
            <VStack spacing={2} align="stretch">
              <HStack justify="space-between">
                <IconButton icon={<ChevronLeftIcon />} size="xs" onClick={prevMonth} variant="ghost" aria-label="Previous Month" />
                <Text fontSize="xs" fontWeight="bold" minW="100px" textAlign="center">
                  {viewDate.toLocaleString("default", { month: "long" })} {viewDate.getFullYear()}
                </Text>
                <IconButton icon={<ChevronRightIcon />} size="xs" onClick={nextMonth} variant="ghost" aria-label="Next Month" />
              </HStack>
              <SimpleGrid columns={7} spacing={1} textAlign="center" className="calendar-grid">
                {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((day) => (
                  <Text key={day} fontSize="2xs" fontWeight="bold" color="gray.500">{day}</Text>
                ))}
                {renderCalendar()}
              </SimpleGrid>
              <HStack justify="space-between" pt={2}>
                <Button size="xs" variant="link" onClick={() => {
                  const now = new Date();
                  notRealRef.current = false;
                  setNotReal(false);
                  onChange(now.toISOString());
                  if (isOutOfRange(now)) {
                    onInvalid && onInvalid(now.toISOString());
                  }
                }}>Today</Button>
                <Button size="xs" variant="link" colorScheme="red" onClick={() => { notRealRef.current = false; setNotReal(false); onChange(""); }}>Clear</Button>
              </HStack>
            </VStack>

            {/* Time Section */}
            <VStack spacing={2} align="center" borderLeft="1px solid" borderColor="gray.100" pl={4}>
               <Text fontSize="xs" fontWeight="bold">Time (24h)</Text>
               <HStack spacing={2} bg="gray.50" p={2} borderRadius="md">
                  <VStack spacing={1}>
                    <Text fontSize="2xs" color="gray.500">Hr</Text>
                    <Box
                      ref={hourScrollRef}
                      tabIndex={0}
                      h="160px"
                      w="45px"
                      overflowY="auto"
                      border="1px solid"
                      borderColor="gray.200"
                      borderRadius="md"
                      bg="white"
                      sx={{
                        "&:focus": { borderColor: "blue.400", boxShadow: "0 0 0 1px #4299E1" },
                        scrollSnapType: "y mandatory"
                      }}
                      onKeyDown={(e) => handleTimeKeyDown(e, "hour")}
                    >
                      {hours.map(h => (
                        (() => {
                          const candidate = new Date(selectedDate);
                          candidate.setHours(parseInt(h, 10));
                          const isTimeDisabled = isOutOfRange(candidate);
                          return (
                        <Box
                          key={h}
                          data-active={parseInt(h) === selectedDate.getHours()}
                          px={2}
                          py={2}
                          fontSize="xs"
                          cursor={isTimeDisabled ? "not-allowed" : "pointer"}
                          textAlign="center"
                          bg={parseInt(h) === selectedDate.getHours() ? "blue.500" : "transparent"}
                          color={parseInt(h) === selectedDate.getHours() ? "white" : "black"}
                          _hover={parseInt(h) === selectedDate.getHours() ? {} : {bg: "gray.100"}}
                          opacity={isTimeDisabled ? 0.4 : 1}
                          pointerEvents={isTimeDisabled ? "none" : "auto"}
                          onClick={() => handleTimeChange("hour", h)}
                          sx={{ scrollSnapAlign: "center" }}
                        >
                          {h}
                        </Box>
                          );
                        })()
                      ))}
                    </Box>
                  </VStack>
                  <VStack spacing={1}>
                    <Text fontSize="2xs" color="gray.500">Min</Text>
                    <Box
                      ref={minScrollRef}
                      tabIndex={0}
                      h="160px"
                      w="45px"
                      overflowY="auto"
                      border="1px solid"
                      borderColor="gray.200"
                      borderRadius="md"
                      bg="white"
                      sx={{
                        "&:focus": { borderColor: "blue.400", boxShadow: "0 0 0 1px #4299E1" },
                        scrollSnapType: "y mandatory"
                      }}
                      onKeyDown={(e) => handleTimeKeyDown(e, "minute")}
                    >
                      {minutes.map(m => (
                        (() => {
                          const candidate = new Date(selectedDate);
                          candidate.setMinutes(parseInt(m, 10));
                          const isTimeDisabled = isOutOfRange(candidate);
                          return (
                        <Box
                          key={m}
                          data-active={parseInt(m) === selectedDate.getMinutes()}
                          px={2}
                          py={2}
                          fontSize="xs"
                          cursor={isTimeDisabled ? "not-allowed" : "pointer"}
                          textAlign="center"
                          bg={parseInt(m) === selectedDate.getMinutes() ? "blue.500" : "transparent"}
                          color={parseInt(m) === selectedDate.getMinutes() ? "white" : "black"}
                          _hover={parseInt(m) === selectedDate.getMinutes() ? {} : {bg: "gray.100"}}
                          opacity={isTimeDisabled ? 0.4 : 1}
                          pointerEvents={isTimeDisabled ? "none" : "auto"}
                          onClick={() => handleTimeChange("minute", m)}
                          sx={{ scrollSnapAlign: "center" }}
                        >
                          {m}
                        </Box>
                          );
                        })()
                      ))}
                    </Box>
                  </VStack>
               </HStack>
            </VStack>
          </HStack>
        </PopoverBody>
      </PopoverContent>
    </Popover>
    {notReal && (
      <Text color="red.500" fontSize="12px" mt={1}>Enter a real date, for example 28/02/2026.</Text>
    )}
    </>
  );
};

export default CustomDateTimePicker;
