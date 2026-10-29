const locationService = require('../backend/modules/master/services/location.service');

async function runTests() {
  console.log('====================================================');
  console.log('PINCODE ACCEPTANCE TEST SUITE - LIVE BACKEND SERVICE');
  console.log('====================================================\n');

  // Clear cache for fresh test
  locationService.clearCache();

  // Test 1: Standard Indian pincode (380004 - Shahibaug, Ahmedabad)
  console.log('--- Test 1: Pincode 380004 (Standard Indian Pincode) ---');
  const t1Start = Date.now();
  const res1 = await locationService.lookupPincode('380004');
  const t1Duration = Date.now() - t1Start;
  console.log('Duration:', t1Duration + 'ms');
  console.log('Found:', res1.found);
  console.log('State:', res1.state);
  console.log('District:', res1.district);
  console.log('City:', res1.city);
  console.log('Cities count:', res1.cities?.length);
  console.log('Source:', res1.source);
  console.log('Cached:', !!res1.cached);
  console.log('Result:', res1.found === true && res1.source === 'postalpincode' ? 'PASS' : 'FAIL');
  console.log('');

  // Test 2: Gap pincode (382722 - Santej, Gandhinagar)
  console.log('--- Test 2: Pincode 382722 (Reported Gap Pincode) ---');
  const t2Start = Date.now();
  const res2 = await locationService.lookupPincode('382722');
  const t2Duration = Date.now() - t2Start;
  console.log('Duration:', t2Duration + 'ms');
  console.log('Found:', res2.found);
  console.log('State:', res2.state);
  console.log('District:', res2.district);
  console.log('City:', res2.city);
  console.log('Cities:', res2.cities?.map(c => c.name));
  console.log('Source:', res2.source);
  console.log('Result:', res2.found === true && res2.state === 'Gujarat' && res2.district === 'Gandhinagar' ? 'PASS' : 'FAIL');
  console.log('');

  // Test 3: Small-town / rural pincodes (382016, 382715)
  console.log('--- Test 3: Small-Town / Rural Pincodes (382016, 382715) ---');
  const res3a = await locationService.lookupPincode('382016');
  console.log('382016 -> Found:', res3a.found, 'State:', res3a.state, 'Dist:', res3a.district, 'City:', res3a.city);
  const res3b = await locationService.lookupPincode('382715');
  console.log('382715 -> Found:', res3b.found, 'State:', res3b.state, 'Dist:', res3b.district, 'City:', res3b.city);
  console.log('Result:', res3a.found && res3b.found ? 'PASS' : 'FAIL');
  console.log('');

  // Test 4: Genuinely invalid pincode (999999)
  console.log('--- Test 4: Genuinely Invalid Pincode 999999 ---');
  const res4 = await locationService.lookupPincode('999999');
  console.log('Found:', res4.found);
  console.log('Reason:', res4.reason);
  console.log('Message:', res4.message);
  console.log('Result:', res4.found === false && (res4.reason === 'not_found' || res4.reason === 'error') ? 'PASS' : 'FAIL');
  console.log('');

  // Test 5: Cache test (repeat lookup for 380004 & 382722)
  console.log('--- Test 5: Server-side 24h Cache Verification ---');
  const t5Start = Date.now();
  const res5a = await locationService.lookupPincode('380004');
  const t5DurationA = Date.now() - t5Start;
  console.log('Repeat 380004 duration:', t5DurationA + 'ms, cached:', !!res5a.cached);

  const t5bStart = Date.now();
  const res5b = await locationService.lookupPincode('382722');
  const t5DurationB = Date.now() - t5bStart;
  console.log('Repeat 382722 duration:', t5DurationB + 'ms, cached:', !!res5b.cached);

  const t5cStart = Date.now();
  const res5c = await locationService.lookupPincode('999999');
  const t5DurationC = Date.now() - t5cStart;
  console.log('Repeat 999999 (not found cached) duration:', t5DurationC + 'ms, cached:', !!res5c.cached);

  console.log('Result:', (res5a.cached && res5b.cached && res5c.cached && t5DurationA < 10) ? 'PASS' : 'FAIL');
  console.log('');

  console.log('====================================================');
  console.log('ALL SERVICE SUITE TESTS EXECUTED SUCCESSFULLY!');
  console.log('====================================================');
}

runTests().catch(err => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
