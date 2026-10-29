const fs = require('fs');
const path = require('path');

function replaceInFile(filePath, searchStr, replaceStr, label) {
  let content = fs.readFileSync(filePath, 'utf8');
  const isCrlf = content.includes('\r\n');
  const normContent = content.replace(/\r\n/g, '\n');
  const normSearch = searchStr.replace(/\r\n/g, '\n');
  const normReplace = replaceStr.replace(/\r\n/g, '\n');

  if (!normContent.includes(normSearch)) {
    console.error(`[FAILED] ${label} - search pattern not found in ${path.basename(filePath)}`);
    return false;
  }

  const updatedNorm = normContent.replace(normSearch, normReplace);
  const finalContent = isCrlf ? updatedNorm.replace(/\n/g, '\r\n') : updatedNorm;
  fs.writeFileSync(filePath, finalContent, 'utf8');
  console.log(`[OK] ${label}`);
  return true;
}

function finishCustomClientModel() {
  const file = path.resolve(__dirname, '../frontend/src/shared/components/modals/CustomClientModel.jsx');

  // 1. Factory City
  const sFactoryCity = `                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryCity}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                            <CustomSelect
                              placeholder="Select City"
                              value={client.factoryCity?.id || ""}
                              isDisabled={isSameAddress || !client.factoryState || (isIndia(client.factoryCountry) && factoryCities.length === 0)}
                              isSearchable
                              autoComplete="one-time-code"
                              tabIndex={isSameAddress ? -1 : 0}
                              onChange={(e) => {
                                const selected = factoryCities.find(
                                  (c) => c.id == e.target.value
                                );
                                handleChange("factoryCity", selected);
                              }}
                              style={{ height: "1.5rem", fontSize: "0.75rem" }}
                            >
                              {factoryCities.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </CustomSelect>
                            {errors.factoryCity && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryCity}</FormErrorMessage>
                            )}
                          </FormControl>`;

  const rFactoryCity = `                          <FormControl isRequired={isIndia(client.factoryCountry)} isInvalid={errors.factoryCity}>
                            <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                            {isIndia(client.factoryCountry) && isManualFallback("factory") ? (
                              <CustomInput
                                placeholder="Enter City"
                                value={client.factoryCity?.name || (typeof client.factoryCity === "string" ? client.factoryCity : "")}
                                isDisabled={isSameAddress}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  handleChange("factoryCity", val ? { id: val, name: val } : null);
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              />
                            ) : (
                              <CustomSelect
                                placeholder="Select City"
                                value={client.factoryCity?.id || ""}
                                isDisabled={isSameAddress || !client.factoryState || (isIndia(client.factoryCountry) && factoryCities.length === 0)}
                                isSearchable
                                autoComplete="one-time-code"
                                tabIndex={isSameAddress ? -1 : 0}
                                onChange={(e) => {
                                  const selected = factoryCities.find(
                                    (c) => c.id == e.target.value
                                  );
                                  handleChange("factoryCity", selected);
                                }}
                                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                              >
                                {factoryCities.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </CustomSelect>
                            )}
                            {errors.factoryCity && (
                              <FormErrorMessage mt={0} fontSize="12px" lineHeight="short" color="red">{errors.factoryCity}</FormErrorMessage>
                            )}
                          </FormControl>`;
  replaceInFile(file, sFactoryCity, rFactoryCity, 'CustomClientModel: Factory City manual fallback');

  // 2. Unit handlePincodeChange
  const sUnitPin = `                                              onError: (msg) => {
                                                setErrors((prev) => ({ ...prev, [\`unit_\${index}_pincode\`]: msg }));
                                                setUnitLocationData((prev) => {
                                                  const copy = [...prev];
                                                  copy[index] = { ...copy[index], cities: [] };
                                                  return copy;
                                                });
                                              },`;

  const rUnitPin = `                                              onNotFound: ({ message, statesList }) => {
                                                setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: message }));
                                                if (statesList && statesList.length > 0) {
                                                  setUnitLocationData((prev) => {
                                                    const copy = [...prev];
                                                    copy[index] = { ...copy[index], states: statesList, cities: [] };
                                                    return copy;
                                                  });
                                                }
                                              },
                                              onError: (msg, { isManualFallback }) => {
                                                if (!isManualFallback) {
                                                  setErrors((prev) => ({ ...prev, [\`unit_\${index}_pincode\`]: msg }));
                                                } else {
                                                  setPincodeHelpMessages((prev) => ({ ...prev, [unitKey]: msg }));
                                                }
                                                setUnitLocationData((prev) => {
                                                  const copy = [...prev];
                                                  copy[index] = { ...copy[index], cities: [] };
                                                  return copy;
                                                });
                                              },`;
  replaceInFile(file, sUnitPin, rUnitPin, 'CustomClientModel: Unit handlePincodeChange onNotFound');

  // 3. Unit Pincode Helper
  const sUnitHelper = `                                      {isPincodeLoading(\`unit_\${index}\`) && (
                                        <InputRightElement h="100%" pr={2}>
                                          <Spinner size="xs" color="blue.500" />
                                        </InputRightElement>
                                      )}
                                    </InputGroup>
                                    {errors[\`unit_\${index}_pincode\`] && (`;

  const rUnitHelper = `                                      {isPincodeLoading(\`unit_\${index}\`) && (
                                        <InputRightElement h="100%" pr={2}>
                                          <Spinner size="xs" color="blue.500" />
                                        </InputRightElement>
                                      )}
                                    </InputGroup>
                                    {pincodeHelpMessages[unitKey] && (
                                      <Text fontSize="11px" color="orange.600" mt={1}>
                                        {pincodeHelpMessages[unitKey]}
                                      </Text>
                                    )}
                                    {errors[\`unit_\${index}_pincode\`] && (`;
  replaceInFile(file, sUnitHelper, rUnitHelper, 'CustomClientModel: Unit pincode helper');

  // 4. Unit City manual fallback
  const sUnitCity = `                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[\`unit_\${index}_city\`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                                    <CustomSelect
                                      placeholder="Select City"
                                      value={unit.city?.id || ""}
                                      isDisabled={!unit.state || (isIndia(unit.country) && (unitLocationData[index]?.cities || []).length === 0)}
                                      isSearchable
                                      autoComplete="one-time-code"
                                      onChange={(e) => {
                                        const cities = unitLocationData[index]?.cities || [];
                                        const selected = cities.find(c => c.id == e.target.value);
                                        handleUnitFieldChange(index, "city", selected || null);
                                      }}
                                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                    >
                                      {(unitLocationData[index]?.cities || []).map((c) => (
                                        <option key={c.id} value={c.id}>{c.name}</option>
                                      ))}
                                    </CustomSelect>
                                    {errors[\`unit_\${index}_city\`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[\`unit_\${index}_city\`]}</FormErrorMessage>
                                    )}
                                  </FormControl>`;

  const rUnitCity = `                                  <FormControl isRequired={isIndia(unit.country)} isInvalid={errors[\`unit_\${index}_city\`]}>
                                    <CustomFormLabel mb={0} fontSize="0.7rem" fontWeight="bold">City</CustomFormLabel>
                                    {isIndia(unit.country) && isManualFallback(unitKey) ? (
                                      <CustomInput
                                        placeholder="Enter City"
                                        value={unit.city?.name || (typeof unit.city === "string" ? unit.city : "")}
                                        isDisabled={!unit.state}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          handleUnitFieldChange(index, "city", val ? { id: val, name: val } : null);
                                        }}
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                      />
                                    ) : (
                                      <CustomSelect
                                        placeholder="Select City"
                                        value={unit.city?.id || ""}
                                        isDisabled={!unit.state || (isIndia(unit.country) && (unitLocationData[index]?.cities || []).length === 0)}
                                        isSearchable
                                        autoComplete="one-time-code"
                                        onChange={(e) => {
                                          const cities = unitLocationData[index]?.cities || [];
                                          const selected = cities.find(c => c.id == e.target.value);
                                          handleUnitFieldChange(index, "city", selected || null);
                                        }}
                                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                      >
                                        {(unitLocationData[index]?.cities || []).map((c) => (
                                          <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                      </CustomSelect>
                                    )}
                                    {errors[\`unit_\${index}_city\`] && (
                                      <FormErrorMessage mt={0} fontSize="12px">{errors[\`unit_\${index}_city\`]}</FormErrorMessage>
                                    )}
                                  </FormControl>`;
  replaceInFile(file, sUnitCity, rUnitCity, 'CustomClientModel: Unit City manual fallback');
}

finishCustomClientModel();
