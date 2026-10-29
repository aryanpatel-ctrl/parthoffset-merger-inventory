import React, { useEffect, useState } from "react";
import {
  Flex,
  Icon,
  Text,
  Box,
  VStack,
  HStack,
  Tooltip,
  Center,
  useBreakpointValue,
  FormLabel,
} from "@chakra-ui/react";
import { NavLink } from "react-router-dom";
import { BiSolidChevronDown, BiSolidChevronUp } from "react-icons/bi";

function Navitem({
  icon,
  name,
  link,
  subComponents,
  currentUrl,
  iconOnly,
  onClose,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const screenWidth = useBreakpointValue({ base: "base", md: "md" });
  const clickFunction = () => {
    if (screenWidth === "base") {
      onClose();
    }
  };

  const toggleDropdown = () => {
    if (subComponents?.length > 0) setIsOpen(!isOpen);
  };

  const iconOnlyStyle = {
    width: "100%",
    color: "#727272",
    borderRadius: "5px",
    backgroundColor: isOpen ? "white" : "",
    boxShadow: isOpen ? "0px 2px 5px rgba(0, 0, 0, 0.1)" : "", // Adding a subtle shadow effect when isOpen is true
  };

  const isSubLinkActive = (comp) => {
    if (!comp || !comp.link || !currentUrl) return false;
    const fullPath = `${link || ""}${comp.link}`.replace(/\/+/g, "/");
    const normCurrent = currentUrl.replace(/\/+/g, "/");
    if (normCurrent === fullPath || normCurrent.startsWith(`${fullPath}/`)) {
      return true;
    }
    const cleanSub = comp.link.replace(/^\/+/, "");
    return normCurrent.split("/").filter(Boolean).join("/").endsWith(cleanSub);
  };

  useEffect(() => {
    const isAnySubActive = subComponents?.some(comp => isSubLinkActive(comp));
    if (isAnySubActive || currentUrl.split("/").includes(link.slice(1))) setIsOpen(true);
  }, [currentUrl, link, subComponents]);

  return (
    <Box
      style={
        iconOnly && subComponents?.length > 0
          ? iconOnlyStyle
          : { color: "#727272", width: "100%", borderRadius: "5px" }
      }
      w={{ base: "", md: "100%" }}
      // bgColor={"red"}
    >
      <Flex
        justifyContent={iconOnly ? "center" : "flex"}
        cursor="pointer"
        pt={2}
        onClick={toggleDropdown}
        // w={"100%"}
        className={`${
          link && currentUrl?.split("/").includes(link.slice(1))
            ? "active-nav-link"
            : ""
        } nav-link`}
      >
        <NavLink
          to={subComponents?.length > 0 ? "#" : link}
          style={{ background: "transparent", border: "none" }}
          onClick={() => {
            if (!subComponents || subComponents.length <= 0) clickFunction();
          }}
        >
          <HStack w={"100%"} spacing={1}>
            {iconOnly ? (
              <Tooltip label={name} placement="auto">
                <span
                  style={
                    isOpen && subComponents?.length > 0
                      ? { backgroundColor: "#D2E8FD", borderRadius: "7px" }
                      : {}
                  }
                >
                  <Center p={1}>
                    <Icon as={icon} fontSize={"18px"} />
                  </Center>
                </span>
              </Tooltip>
            ) : (
              <Center p={1}>
                <Icon as={icon} fontSize={"18px"} />
              </Center>
            )}
            <Text
              className="nav-link"
              display={iconOnly ? "none" : "flex"}
              fontSize={"sm"}
              whiteSpace={"nowrap"}
            >
              {name}
            </Text>
          </HStack>
        </NavLink>
        {subComponents?.length > 0 && (
          <Center
            ml="auto"
            onClick={toggleDropdown}
            className="nav-icon"
            display={iconOnly ? "none" : "flex"}
          >
            <Icon as={isOpen ? BiSolidChevronUp : BiSolidChevronDown} />
          </Center>
        )}
      </Flex>
      {isOpen && subComponents && (
        <VStack alignItems={"center"} spacing={0} w={"100%"}>
          {subComponents.map((component, index) => (
            <NavLink
              key={index}
              to={`${link}${component.link}`}
              className={`${
                isSubLinkActive(component)
                  ? "active-sub-nav-link"
                  : ""
              } nav-link ${iconOnly ? "icon-only" : ""}`}
              style={{ width: "100%" }}
              onClick={clickFunction}
            >
              <HStack py={1} spacing={0} pl={iconOnly ? 0 : 5}>
                {iconOnly ? (
                  <Tooltip label={component.name} hasArrow placement="right">
                    <span
                      style={{
                        width: iconOnly ? "100%" : "",
                        textAlign: "center",
                      }}
                    >
                      <Center p={1}>
                        <Icon
                          as={component.icon}
                          fontSize={"18px"}
                          // mr={iconOnly ? 0 : 3}
                        />
                      </Center>
                    </span>
                  </Tooltip>
                ) : (
                  <Center p={1}>
                    <Icon
                      as={component.icon}
                      fontSize={"18px"}
                      // mr={iconOnly ? 0 : 3}
                    />
                  </Center>
                )}
                <Text
                  noOfLines={1}
                  className="nav-link"
                  display={iconOnly ? "none" : "flex"}
                  fontSize={"xs"}
                  whiteSpace={"nowrap"}
                >
                  {component.name}
                </Text>
              </HStack>
            </NavLink>
          ))}
        </VStack>
      )}
    </Box>
  );
}

export default Navitem;
