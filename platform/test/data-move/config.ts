import type { MoveConfig } from '../../src/data-move/context';

/** The platform side of the test moves: Parth Offset as tenant parth, one company and plant in Gujarat */
export const TEST_CONFIG: MoveConfig = {
  tenantCode: 'parth',
  tenantName: 'Parth Offset',
  company: { code: 'PARTH', name: 'Parth Offset', legalName: 'Parth Offset Pvt Ltd', gstin: '24AAACP7391R1ZQ', stateCode: '24' },
  plant: { code: 'MAIN', name: 'Main Plant', address: 'Ahmedabad' },
  // Go-live now: the opening stock is posted before anything the platform posts after it
  goLive: new Date(),
  timeZone: 'Asia/Kolkata',
};
