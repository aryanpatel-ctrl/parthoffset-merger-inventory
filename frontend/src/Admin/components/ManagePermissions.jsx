import React, { useEffect, useState } from "react";
import {
  Center,
  Checkbox,
  HStack,
  Spinner,
  Table,
  TableContainer,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  VStack,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  Badge,
  Wrap,
  WrapItem,
}  from "@chakra-ui/react";
import {
  tableHeaderFontStyle,
  updateFormHelperText,
  updateFormcheckboxstyle,
} from "../utils/sizes";
import CustomFormLabel from "../../shared/components/forms/CustomFormLabel";
import { roleService } from "../../api/services";
import {
  extractModuleBase,
  getPermissionDisplayName,
  normalizePermissionModulesResponse,
  resolvePermissionCategory,
} from "../../utils/permissionUtils";

// manage permissions

export default function ManagePermissions({
  inheritedPermissions = [], // Permissions from user roles
  extraPermissions = [],     // Explicitly granted permissions
  revokedPermissions = [],   // Explicitly denied permissions
  updateExtraPermissions,
  updateRevokedPermissions,
  isReadOnly = false,
  title = "Manage Permissions",
}) {
  const normalizePermissionKey = (value) =>
    String(value || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .toLowerCase();

  const MODULES_WITHOUT_CREATE = new Set([
    "dashboard",
    "sales_order_booking",
    "art_work",
    "jobcardgenerate",
    "jobcardgenerate_stock", // Stock verification only needs read/update
    "foils",
    "emboss",
    "die_drawing",
    "printing_plate",
    "coating_plate",
    "deletelogs",
    "orderreceivedreport",
    "sales_order_booking_report",
    "art_work_report",
    "job_sheet_preparation_report",
    "foils_report",
    "emboss_report",
    "die_drawing_report",
    "printing_plate_report",
    "coating_plate_report",
    "pending_qty_report_updated",
    "pending_qty",
    // Inventory modules without create
    "inventory_dashboard",
    "inventory_stock",
    "inventory_report",
    "inventory_reports",
    "inventory_approvals",
    "vendor_management",
  ]);

  const READ_ONLY_MODULES = new Set([
    "dashboard",
    "art_work_report",
    "coating_plate_report",
    "diedrawing_report",
    "die_drawing_report",
    "job_sheet_preparation_report",
    "order_received_report",
    "pending_qty_report",
    "printing_plate_report",
    "sales_order_booking_report",
  ]);

  const canDisableCreate = (permissionValue) => {
    const base = extractModuleBase(permissionValue) || permissionValue;
    return MODULES_WITHOUT_CREATE.has(normalizePermissionKey(base));
  };

  const canDisableAction = (permissionValue, action) => {
    const normalizedBase = normalizePermissionKey(extractModuleBase(permissionValue) || permissionValue);
    if (READ_ONLY_MODULES.has(normalizedBase) && action !== "read") {
      return true;
    }
    return action === "create" && canDisableCreate(permissionValue);
  };

  const [permissions, setPermissions] = useState([]);
  const [permissionsLoading, setPermissionsLoading] = useState(true);
  const [permissionsError, setPermissionsError] = useState(null);

  /**
   * Helper to determine effective state of a permission string
   */
  const getPermissionState = (permId) => {
    const isInherited = Array.isArray(inheritedPermissions) && inheritedPermissions.includes(permId);
    const isExtra = Array.isArray(extraPermissions) && extraPermissions.includes(permId);
    const isRevoked = Array.isArray(revokedPermissions) && revokedPermissions.includes(permId);

    return {
      isInherited,
      isExtra,
      isRevoked,
      effective: (isInherited && !isRevoked) || (isExtra)
    };
  };

  useEffect(() => {
    let cancelled = false;

    const getAllPermissions = async () => {
      setPermissionsLoading(true);
      setPermissionsError(null);
      try {
        const response = await roleService.getAllPermissionsUnpaginated();
        if (cancelled) return;

        const modules = normalizePermissionModulesResponse(response);
        if (modules.length > 0) {
          setPermissions(modules);
        } else {
          setPermissions([]);
          setPermissionsError("No active permissions found.");
        }
      } catch (e) {
        if (!cancelled) {
          setPermissions([]);
          setPermissionsError(
            e?.data?.message || e?.message || "Failed to load permissions."
          );
        }
      } finally {
        if (!cancelled) {
          setPermissionsLoading(false);
        }
      }
    };

    getAllPermissions();
    return () => {
      cancelled = true;
    };
  }, []);

  const togglePermission = (base, action) => {
    if (isReadOnly) return;
    const permId = `${base}_${action}`;
    const { isInherited, isExtra, isRevoked } = getPermissionState(permId);

    if (isInherited) {
      // Toggle REVOKE
      let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];
      if (isRevoked) {
        newRevoked = newRevoked.filter(id => id !== permId);
      } else {
        newRevoked.push(permId);
      }
      updateRevokedPermissions && updateRevokedPermissions(newRevoked);
    } else {
      // Toggle EXTRA
      let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
      if (isExtra) {
        newExtra = newExtra.filter(id => id !== permId);
      } else {
        newExtra.push(permId);
        // Ensure "read" is also granted if we grant anything else
        if (action !== "read") {
          const readPerm = `${base}_read`;
          const readState = getPermissionState(readPerm);
          if (!readState.effective && !newExtra.includes(readPerm)) {
            newExtra.push(readPerm);
          }
        }
      }
      updateExtraPermissions && updateExtraPermissions(newExtra);
    }
  };

  const handleRowMasterToggle = (base) => {
    if (isReadOnly) return;
    const actions = ["read", "create", "update", "delete"]
      .filter(a => !canDisableAction(base, a));

    const states = actions.map(a => getPermissionState(`${base}_${a}`));
    const allOn = states.every(s => s.effective);

    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

    actions.forEach(a => {
      const permId = `${base}_${a}`;
      const state = getPermissionState(permId);

      if (allOn) {
        // TURN OFF
        if (state.isInherited) {
          if (!newRevoked.includes(permId)) newRevoked.push(permId);
        } else {
          newExtra = newExtra.filter(id => id !== permId);
        }
      } else {
        // TURN ON
        if (state.isInherited) {
          newRevoked = newRevoked.filter(id => id !== permId);
        } else {
          if (!newExtra.includes(permId)) newExtra.push(permId);
        }
      }
    });

    updateExtraPermissions && updateExtraPermissions(newExtra);
    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
  };

  const handleColumnMasterToggle = (action) => {
    if (isReadOnly) return;
    const targets = permissions
      .filter(p => !canDisableAction(p.value, action));

    const states = targets.map(p => getPermissionState(`${p.value}_${action}`));
    const allOn = states.every(s => s.effective);

    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

    targets.forEach(p => {
      const permId = `${p.value}_${action}`;
      const state = getPermissionState(permId);

      if (allOn) {
        if (state.isInherited) {
          if (!newRevoked.includes(permId)) newRevoked.push(permId);
        } else {
          newExtra = newExtra.filter(id => id !== permId);
        }
      } else {
        if (state.isInherited) {
          newRevoked = newRevoked.filter(id => id !== permId);
        } else {
          if (!newExtra.includes(permId)) newExtra.push(permId);
        }
        // Ensure read is on if we are turning on anything else
        if (action !== "read") {
          const readPerm = `${p.value}_read`;
          const rState = getPermissionState(readPerm);
          if (!rState.effective && !newExtra.includes(readPerm)) {
            newExtra.push(readPerm);
          }
        }
      }
    });

    updateExtraPermissions && updateExtraPermissions(newExtra);
    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
  };

  // Fallback rows from assigned permissions (read-only view before modules load)
  const assignedModuleRows = [...new Set(
    [
      ...(inheritedPermissions || []),
      ...(extraPermissions || []),
      ...(revokedPermissions || []),
    ]
      .map(extractModuleBase)
      .filter(Boolean)
  )]
    .sort()
    .map((value) => ({
      value,
      name: getPermissionDisplayName({ value }),
      permissionCategory: resolvePermissionCategory({ value }),
    }));

  const rowsToRender =
    permissions.length > 0
      ? permissions
      : isReadOnly && !permissionsLoading
        ? assignedModuleRows
        : [];

  // Actions beyond read/create/update/delete (approve, post, settle, adjust, ...) shown in the "Other" column.
  // Taken from the permission list when loaded; in read-only mode, from the permission strings themselves.
  const CRUD_ACTIONS = ["read", "create", "update", "delete"];
  const getExtraActions = (perm) => {
    if (Array.isArray(perm.actions)) {
      return perm.actions.filter((a) => !CRUD_ACTIONS.includes(a));
    }
    const prefix = `${perm.value}_`;
    const known = [
      ...(inheritedPermissions || []),
      ...(extraPermissions || []),
      ...(revokedPermissions || []),
    ];
    return [...new Set(
      known
        .filter((p) => typeof p === "string" && p.startsWith(prefix))
        .map((p) => p.slice(prefix.length))
        .filter((a) => a && !a.includes("_") && !CRUD_ACTIONS.includes(a))
    )].sort();
  };
  const formatActionLabel = (action) => action.charAt(0).toUpperCase() + action.slice(1);

  // Separate general and inventory permissions
  const generalPermissions = rowsToRender.filter(
    (p) => resolvePermissionCategory(p) === "general"
  );
  const inventoryPermissions = rowsToRender.filter(
    (p) => resolvePermissionCategory(p) === "inventory"
  );

  // Count selected permissions for badge display
  const countSelectedInCategory = (categoryPerms) => {
    let count = 0;
    categoryPerms.forEach(perm => {
      ["read", "create", "update", "delete"].forEach(action => {
        if (getPermissionState(`${perm.value}_${action}`).effective) {
          count++;
        }
      });
    });
    return count;
  };

  // Render permission table for a category
  const renderPermissionTable = (categoryPermissions, categoryName) => (
    <TableContainer w={"100%"}>
      <Table variant={"simple"} size={"sm"} borderRadius={"md"}>
        <Thead>
          <Tr>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              id
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              Permission
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              <HStack w={"100%"} justifyContent={"center"}>
                <Text>Read</Text>
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isDisabled={isReadOnly}
                  onChange={() => {
                    // Toggle all read permissions in this category
                    const allOn = categoryPermissions.every(p => getPermissionState(`${p.value}_read`).effective);
                    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
                    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

                    categoryPermissions.forEach(p => {
                      const permId = `${p.value}_read`;
                      const state = getPermissionState(permId);
                      if (allOn) {
                        if (state.isInherited) {
                          if (!newRevoked.includes(permId)) newRevoked.push(permId);
                        } else {
                          newExtra = newExtra.filter(id => id !== permId);
                        }
                      } else {
                        if (state.isInherited) {
                          newRevoked = newRevoked.filter(id => id !== permId);
                        } else {
                          if (!newExtra.includes(permId)) newExtra.push(permId);
                        }
                      }
                    });
                    updateExtraPermissions && updateExtraPermissions(newExtra);
                    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
                  }}
                  isChecked={
                    categoryPermissions.length > 0 &&
                    categoryPermissions.every(p => getPermissionState(`${p.value}_read`).effective)
                  }
                />
              </HStack>
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              <HStack w={"100%"} justifyContent={"center"}>
                <Text>Create</Text>
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isDisabled={isReadOnly}
                  onChange={() => {
                    const targets = categoryPermissions.filter(p => !canDisableCreate(p.value));
                    const allOn = targets.every(p => getPermissionState(`${p.value}_create`).effective);
                    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
                    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

                    targets.forEach(p => {
                      const permId = `${p.value}_create`;
                      const state = getPermissionState(permId);
                      if (allOn) {
                        if (state.isInherited) {
                          if (!newRevoked.includes(permId)) newRevoked.push(permId);
                        } else {
                          newExtra = newExtra.filter(id => id !== permId);
                        }
                      } else {
                        if (state.isInherited) {
                          newRevoked = newRevoked.filter(id => id !== permId);
                        } else {
                          if (!newExtra.includes(permId)) newExtra.push(permId);
                        }
                        // Ensure read is on
                        const readPerm = `${p.value}_read`;
                        const rState = getPermissionState(readPerm);
                        if (!rState.effective && !newExtra.includes(readPerm)) {
                          newExtra.push(readPerm);
                        }
                      }
                    });
                    updateExtraPermissions && updateExtraPermissions(newExtra);
                    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
                  }}
                  isChecked={
                    categoryPermissions.filter(p => !canDisableCreate(p.value)).length > 0 &&
                    categoryPermissions
                      .filter(p => !canDisableCreate(p.value))
                      .every(p => getPermissionState(`${p.value}_create`).effective)
                  }
                />
              </HStack>
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              <HStack w={"100%"} justifyContent={"center"}>
                <Text>Update</Text>
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isDisabled={isReadOnly}
                  onChange={() => {
                    const allOn = categoryPermissions.every(p => getPermissionState(`${p.value}_update`).effective);
                    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
                    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

                    categoryPermissions.forEach(p => {
                      const permId = `${p.value}_update`;
                      const state = getPermissionState(permId);
                      if (allOn) {
                        if (state.isInherited) {
                          if (!newRevoked.includes(permId)) newRevoked.push(permId);
                        } else {
                          newExtra = newExtra.filter(id => id !== permId);
                        }
                      } else {
                        if (state.isInherited) {
                          newRevoked = newRevoked.filter(id => id !== permId);
                        } else {
                          if (!newExtra.includes(permId)) newExtra.push(permId);
                        }
                        // Ensure read is on
                        const readPerm = `${p.value}_read`;
                        const rState = getPermissionState(readPerm);
                        if (!rState.effective && !newExtra.includes(readPerm)) {
                          newExtra.push(readPerm);
                        }
                      }
                    });
                    updateExtraPermissions && updateExtraPermissions(newExtra);
                    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
                  }}
                  isChecked={
                    categoryPermissions.length > 0 &&
                    categoryPermissions.every(p => getPermissionState(`${p.value}_update`).effective)
                  }
                />
              </HStack>
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              <HStack w={"100%"} justifyContent={"center"}>
                <Text>Delete</Text>
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isDisabled={isReadOnly}
                  onChange={() => {
                    const allOn = categoryPermissions.every(p => getPermissionState(`${p.value}_delete`).effective);
                    let newExtra = Array.isArray(extraPermissions) ? [...extraPermissions] : [];
                    let newRevoked = Array.isArray(revokedPermissions) ? [...revokedPermissions] : [];

                    categoryPermissions.forEach(p => {
                      const permId = `${p.value}_delete`;
                      const state = getPermissionState(permId);
                      if (allOn) {
                        if (state.isInherited) {
                          if (!newRevoked.includes(permId)) newRevoked.push(permId);
                        } else {
                          newExtra = newExtra.filter(id => id !== permId);
                        }
                      } else {
                        if (state.isInherited) {
                          newRevoked = newRevoked.filter(id => id !== permId);
                        } else {
                          if (!newExtra.includes(permId)) newExtra.push(permId);
                        }
                        // Ensure read is on
                        const readPerm = `${p.value}_read`;
                        const rState = getPermissionState(readPerm);
                        if (!rState.effective && !newExtra.includes(readPerm)) {
                          newExtra.push(readPerm);
                        }
                      }
                    });
                    updateExtraPermissions && updateExtraPermissions(newExtra);
                    updateRevokedPermissions && updateRevokedPermissions(newRevoked);
                  }}
                  isChecked={
                    categoryPermissions.length > 0 &&
                    categoryPermissions.every(p => getPermissionState(`${p.value}_delete`).effective)
                  }
                />
              </HStack>
            </Th>
            <Th
              {...tableHeaderFontStyle}
              textAlign={"center"}
              borderColor="#D0D0D0"
              borderWidth="1px"
            >
              Other
            </Th>
          </Tr>
        </Thead>

        <Tbody>
          {categoryPermissions?.map((perm, index) => (
            <Tr key={index}>
              <Td
                textAlign={"center"}
                borderColor="#D0D0D0"
                borderWidth="1px"
              >
                {index + 1}
              </Td>
              <Td borderColor="#D0D0D0" borderWidth="1px">
                <HStack w={"100%"} justifyContent={"space-between"}>
                  <Text {...updateFormHelperText}>
                    {getPermissionDisplayName(perm)}
                  </Text>
                  <Checkbox
                    {...updateFormcheckboxstyle}
                    borderColor={"#D1D1D1"}
                    colorScheme="blue"
                    isChecked={
                      ["read", "create", "update", "delete"]
                        .filter(a => !(a === "create" && canDisableCreate(perm.value)))
                        .filter(a => !canDisableAction(perm.value, a))
                        .every(a => getPermissionState(`${perm.value}_${a}`).effective)
                    }
                    onChange={() => handleRowMasterToggle(perm.value)}
                    isDisabled={isReadOnly}
                  />
                </HStack>
              </Td>
              {/* Read */}
              <Td textAlign={"center"} borderColor="#D0D0D0" borderWidth="1px">
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isChecked={getPermissionState(`${perm.value}_read`).effective}
                  onChange={() => togglePermission(perm.value, "read")}
                  isDisabled={isReadOnly}
                />
              </Td>
              {/* Create */}
              <Td textAlign={"center"} borderColor="#D0D0D0" borderWidth="1px">
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isChecked={getPermissionState(`${perm.value}_create`).effective}
                  onChange={() => togglePermission(perm.value, "create")}
                  isDisabled={isReadOnly || canDisableAction(perm.value, "create")}
                />
              </Td>
              {/* Update */}
              <Td textAlign={"center"} borderColor="#D0D0D0" borderWidth="1px">
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isChecked={getPermissionState(`${perm.value}_update`).effective}
                  onChange={() => togglePermission(perm.value, "update")}
                  isDisabled={isReadOnly || canDisableAction(perm.value, "update")}
                />
              </Td>
              {/* Delete */}
              <Td textAlign={"center"} borderColor="#D0D0D0" borderWidth="1px">
                <Checkbox
                  {...updateFormcheckboxstyle}
                  borderColor={"#D1D1D1"}
                  isChecked={getPermissionState(`${perm.value}_delete`).effective}
                  onChange={() => togglePermission(perm.value, "delete")}
                  isDisabled={isReadOnly || canDisableAction(perm.value, "delete")}
                />
              </Td>
              {/* Other actions (approve, post, settle, ...) - granted one by one, no bulk toggle */}
              <Td textAlign={"center"} borderColor="#D0D0D0" borderWidth="1px">
                {getExtraActions(perm).length === 0 ? (
                  <Text {...updateFormHelperText} color="gray.400">-</Text>
                ) : (
                  <Wrap justify="center" spacing={3}>
                    {getExtraActions(perm).map((action) => (
                      <WrapItem key={action}>
                        <Checkbox
                          {...updateFormcheckboxstyle}
                          borderColor={"#D1D1D1"}
                          isChecked={getPermissionState(`${perm.value}_${action}`).effective}
                          onChange={() => togglePermission(perm.value, action)}
                          isDisabled={isReadOnly}
                        >
                          <Text {...updateFormHelperText}>{formatActionLabel(action)}</Text>
                        </Checkbox>
                      </WrapItem>
                    ))}
                  </Wrap>
                )}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </TableContainer>
  );

  return (
    <Center w={"100%"} borderRadius={"md"} mt={1}>
      <VStack w={"100%"} alignItems={"flex-start"}>
        <CustomFormLabel fontSize={"sm"}>{title}</CustomFormLabel>
        {permissionsLoading ? (
          <HStack py={6} spacing={3}>
            <Spinner size="sm" />
            <Text fontSize="sm" color="gray.600">
              Loading permissions...
            </Text>
          </HStack>
        ) : permissionsError && rowsToRender.length === 0 ? (
          <Text color="red.500" fontSize="sm">
            {permissionsError}
          </Text>
        ) : (
        <Tabs variant="enclosed" colorScheme="blue" w="100%">
          <TabList>
            <Tab fontSize="sm" fontWeight="medium">
              General
              {/* {countSelectedInCategory(generalPermissions) > 0 && (
                <Badge ml={2} colorScheme="blue" fontSize="xs">
                  {countSelectedInCategory(generalPermissions)}
                </Badge>
              )} */}
            </Tab>
            <Tab fontSize="sm" fontWeight="medium">
              Inventory
              {/* {countSelectedInCategory(inventoryPermissions) > 0 && (
                <Badge ml={2} colorScheme="green" fontSize="xs">
                  {countSelectedInCategory(inventoryPermissions)}
                </Badge>
              )} */}
            </Tab>
          </TabList>
          <TabPanels>
            <TabPanel px={0} pt={4}>
              {generalPermissions.length > 0 ? (
                renderPermissionTable(generalPermissions, "General")
              ) : (
                <Text color="gray.500" fontSize="sm">No general permissions available.</Text>
              )}
            </TabPanel>
            <TabPanel px={0} pt={4}>
              {inventoryPermissions.length > 0 ? (
                renderPermissionTable(inventoryPermissions, "Inventory")
              ) : (
                <Text color="gray.500" fontSize="sm">
                  No inventory permissions found. Please run the inventory permissions seed:
                  <br />
                  <code style={{ background: "#f0f0f0", padding: "2px 6px", borderRadius: "4px" }}>
                    node seed_inventory_permissions.js
                  </code>
                </Text>
              )}
            </TabPanel>
          </TabPanels>
        </Tabs>
        )}
      </VStack>
    </Center>
  );
}
