/**
 * Phase S2: what the current browser-test seed has that the platform's test reset has not, added after every seed
 * (scripts/e2e-s2-control.mjs afterSeed):
 *   - a storage location "Quarantine" (kind quarantine) at the session's plant: the current app keeps rejected goods
 *     in its Quarantine bin and the specs read that name; the platform's QC moves rejected goods to the plant's
 *     quarantine location when it has one (GrnService.rejectLocation)
 *   - the supplier codes as Parth Offset keeps them (code_pattern.supplier PARS{####}): the supplier form refuses
 *     any other code
 *   - the departments the current MR form offers when there is no Department master (frontend
 *     config/inventoryConstants.js FALLBACK_DEPARTMENTS): the platform keeps an MR's requesting department only from
 *     its Department master, and the specs send those values ('production', 'store' …)
 */
const DEPARTMENTS = ['Pre-Press', 'Printing', 'Post-Press', 'Packing', 'Production', 'Store', 'Other'];
export const afterSeed = async (kit) => {
  const { requirePlatform, schema } = kit;
  const { OrgService } = requirePlatform('./dist/core/org/org.service.js');
  const { SettingsService } = requirePlatform('./dist/core/settings/settings.service.js');
  const { DepartmentsService } = requirePlatform('./dist/modules/users/people-masters.service.js');
  await kit.asAdmin(async (ctx) => {
    const plantId = await kit.platformId(ctx.tx, schema.plants, kit.session().org.plantId, 'No plant');
    await kit.get(OrgService).createStorageLocation(ctx, { plantId, code: 'QUARANTINE', name: 'Quarantine', kind: 'quarantine' });
    await kit.get(SettingsService).set(ctx, 'code_pattern.supplier', 'PARS{####}');
    for (const name of DEPARTMENTS) await kit.get(DepartmentsService).create(ctx, { name });
  });
};
