import type { Type } from '@nestjs/common';
import { MASTER_CONTROLLERS } from './masters/compat-masters.controller';

/** Phase S3, masters: paper types, categories, order modes, clients, products, production options, machines, tools, the GST lookup */
export const COMPAT_MASTERS_CONTROLLERS: Type[] = MASTER_CONTROLLERS;
